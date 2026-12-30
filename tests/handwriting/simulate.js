// 模拟真人写字：照标准笔画写，每一笔随机转一点、缩放一点、挪一点、加点抖动，起笔离上一笔收笔近时一定概率连成一笔。
// 给 eval_grading.js、eval_loose.js（量判分准不准）和 scripts/build_look_alikes.js、build_close_characters.js（算容易混的字的名单）用，自己不能单独跑
const fs = require('fs');
const path = require('path');
const ROOT = path.resolve(__dirname, '../..');
const { Worker } = require('worker_threads');

/** 同一个种子每次出来的都一样 */
const random = seed => {
  let state = seed % 2147483646 + 1;
  return () => (state = (state * 16807) % 2147483647) / 2147483647;
};

/** 工整、一般、潦草：旋转度数、缩放、平移、抖动（1024 见方）、连笔概率 */
const LEVELS = {
  neat: { rot: 4, scale: 0.08, shift: 20, noise: 4, join: 0.1 },
  normal: { rot: 8, scale: 0.15, shift: 40, noise: 8, join: 0.5 },
  sloppy: { rot: 12, scale: 0.25, shift: 70, noise: 12, join: 0.6 },
};

const vary = (strokes, { rot, scale, shift, noise, join }, rand) => {
  const gauss = () => Math.sqrt(-2 * Math.log(rand() + 1e-12)) * Math.cos(2 * Math.PI * rand());
  const out = strokes.map(s => {
    const cx = s.reduce((a, p) => a + p[0], 0) / s.length, cy = s.reduce((a, p) => a + p[1], 0) / s.length;
    const r = (rand() * 2 - 1) * rot * Math.PI / 180, k = 1 + (rand() * 2 - 1) * scale;
    const dx = (rand() * 2 - 1) * shift, dy = (rand() * 2 - 1) * shift;
    return s.map(([x, y]) => {
      const X = (x - cx) * k, Y = (y - cy) * k;
      return [cx + X * Math.cos(r) - Y * Math.sin(r) + dx + gauss() * noise, cy + X * Math.sin(r) + Y * Math.cos(r) + dy + gauss() * noise];
    });
  });
  const joined = [out[0]];
  for (let i = 1; i < out.length; i++) {
    const prev = joined[joined.length - 1], e = prev[prev.length - 1], st = out[i][0];
    if (Math.hypot(e[0] - st[0], e[1] - st[1]) < 300 && rand() < join) joined[joined.length - 1] = [...prev, ...out[i]];
    else joined.push(out[i]);
  }
  return joined;
};

/** 整个字的比例和各部分的位置也跟着变：斜一点、扁一点、哪一块挤一点。再用 vary 加每一笔的变化 */
const warp = (strokes, rand) => {
  const sx = 1 + (rand() * 2 - 1) * 0.18, sy = 1 + (rand() * 2 - 1) * 0.18, slant = (rand() * 2 - 1) * 0.12;
  const grid = Array.from({ length: 18 }, () => (rand() * 2 - 1) * 60);
  const bend = (x, y, from) => {
    const u = Math.min(1.999, Math.max(0, x / 512)), v = Math.min(1.999, Math.max(0, y / 512));
    const i = Math.floor(u), j = Math.floor(v), a = u - i, b = v - j, at = (m, n) => grid[from + n * 3 + m];
    return at(i, j) * (1 - a) * (1 - b) + at(i + 1, j) * a * (1 - b) + at(i, j + 1) * (1 - a) * b + at(i + 1, j + 1) * a * b;
  };
  return strokes.map(s => s.map(([x, y]) => [(x - 512) * sx + (y - 512) * slant + 512 + bend(x, y, 0), (y - 512) * sy + 512 + bend(x, y, 9)]));
};

const turn = (strokes, degrees, wide, tall) => {
  const cos = Math.cos(degrees * Math.PI / 180), sin = Math.sin(degrees * Math.PI / 180);
  return strokes.map(s => s.map(([x, y]) => {
    const X = (x - 512) * wide, Y = (y - 512) * tall;
    return [512 + X * cos - Y * sin, 512 + X * sin + Y * cos];
  }));
};

/** 第 i 笔写到 part（0 到 1）抬了一下，再接着写：接的地方往前跳了 along（负的是退回去重一段），偏了 aside */
const lift = (strokes, i, part, along = 0, aside = 0) => {
  const stroke = strokes[i];
  const steps = stroke.slice(1).map((p, k) => Math.hypot(p[0] - stroke[k][0], p[1] - stroke[k][1]));
  const total = steps.reduce((a, b) => a + b, 0);
  const upTo = far => {
    let k = 0, gone = 0;
    while (k < steps.length - 1 && gone + steps[k] < far) gone += steps[k++];
    const t = Math.min(1, Math.max(0, (far - gone) / (steps[k] || 1)));
    return { k, at: [stroke[k][0] + (stroke[k + 1][0] - stroke[k][0]) * t, stroke[k][1] + (stroke[k + 1][1] - stroke[k][1]) * t] };
  };
  const [off, on] = [upTo(total * part), upTo(Math.min(total * 0.98, Math.max(0, total * part + along)))];
  const [from, to] = [stroke[on.k], stroke[on.k + 1]];
  const step = Math.hypot(to[0] - from[0], to[1] - from[1]) || 1;
  const [dx, dy] = [-(to[1] - from[1]) / step * aside, (to[0] - from[0]) / step * aside];
  return [...strokes.slice(0, i), [...stroke.slice(0, off.k + 1), off.at], [on.at, ...stroke.slice(on.k + 1)].map(([x, y]) => [x + dx, y + dy]), ...strokes.slice(i + 1)];
};
/** 写的时候抬了一下笔：哪一笔、写到哪里、接得准不准都随机 */
const lifted = (strokes, rand) => lift(strokes, Math.floor(rand() * strokes.length), 0.1 + 0.8 * rand(), (rand() - 0.5) * 80, (rand() - 0.5) * 50);
/** 手写格里随便哪里误碰了一个点。格子的边长按描着写的字算，约合笔画数据的 1190 */
const tapped = (strokes, rand) => {
  const [xs, ys] = [0, 1].map(axis => strokes.flat().map(p => p[axis]));
  const [x, y] = [xs, ys].map(all => (Math.min(...all) + Math.max(...all)) / 2 + (rand() - 0.5) * 1190);
  return [...strokes, [[x, y]]];
};

/**
 * 字写对了，只是写的时候出了点状况：误碰一个点、滑了短短一下、一笔中途抬了一下（接得上的、错开一点的）、描了两遍、
 * 两三笔连着写、整个字转一点或者拉宽压扁，和这几样叠在工整、一般的笔迹上。加上三种模拟笔迹。返回 [{ kind, strokes }]
 */
const KINDS = ['误碰一个点', '滑了一小下', '一笔中途抬了一下', '抬了一下又没接准', '描了两遍', '相邻两笔连着写', '相邻三笔连着写', '整个字转、拉宽、压扁', '又转又连着写', '抬了笔、隔了再补完', '描偏了再补一遍', '倒着写', '倒着连、隔一笔连', '收笔带钩', '误碰两个点', '笔顺打乱', '写得很扁很窄', '一般', '潦草', '一般，整个字也歪'];
const awkward = (standard, rand, { resample }) => {
  const out = [];
  const add = (kind, strokes) => out.push({ kind, strokes });
  const dense = s => resample(s, Math.max(6, s.length * 3));
  const any = size => (rand() - 0.5) * size;
  for (const level of [null, LEVELS.neat, LEVELS.normal, LEVELS.normal]) {
    const base = level ? vary(standard, { ...level, join: 0 }, rand) : standard;
    const put = (i, count, ...items) => [...base.slice(0, i), ...items, ...base.slice(i + count)];
    const xs = base.flat().map(p => p[0]), ys = base.flat().map(p => p[1]);
    const [left, top, right, bottom] = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
    for (let i = 0; i < 36; i += 1) add('误碰一个点', [...base, [[left - 40 + (right - left + 80) * (i % 6) / 5 + any(40), top - 40 + (bottom - top + 80) * Math.floor(i / 6) / 5 + any(40)]]]);
    for (let i = 0; i < 10; i += 1) {
      const [x, y, angle, far] = [left + (right - left) * rand(), top + (bottom - top) * rand(), rand() * 2 * Math.PI, 30 + rand() * 50];
      add('滑了一小下', [...base, [[x, y], [x + Math.cos(angle) * far, y + Math.sin(angle) * far]]]);
    }
    base.forEach((stroke, i) => {
      const points = dense(stroke);
      [0.25, 0.4, 0.5, 0.6, 0.75].map(part => Math.round((points.length - 1) * part)).filter(at => at > 0 && at < points.length - 1).forEach(at => {
        const [dx, dy] = [any(50), any(50)];
        add('一笔中途抬了一下', put(i, 1, points.slice(0, at + 1), points.slice(at)));
        add('抬了一下又没接准', put(i, 1, points.slice(0, at + 1), points.slice(at).map(([x, y]) => [x + dx, y + dy])));
      });
      const [again] = vary([stroke], LEVELS.neat, rand);
      add('描了两遍', put(i, 1, stroke, again));
      add('描了两遍', [...base, again]);
      if (i > 0) add('相邻两笔连着写', put(i - 1, 2, [...base[i - 1], ...stroke]));
      if (i > 1) add('相邻三笔连着写', put(i - 2, 3, [...base[i - 2], ...base[i - 1], ...stroke]));
      const back = [...stroke].reverse();
      const half = Math.max(1, Math.round((points.length - 1) * (0.3 + rand() * 0.4)));
      const [first, second] = [points.slice(0, half + 1), points.slice(half)];
      for (const rest of [second, [...second].reverse()]) {
        add('抬了笔、隔了再补完', [...put(i, 1, first), rest]);
        if (i + 1 < base.length) add('抬了笔、隔了再补完', put(i, 2, first, base[i + 1], rest));
      }
      for (const [dx, dy] of [[0, 48], [0, -48], [48, 0], [-48, 0], [0, 85], [0, -85], [85, 0], [-85, 0]]) {
        const astray = stroke.map(([x, y]) => [x + dx, y + dy]);
        add('描偏了再补一遍', put(i, 1, astray, stroke));
        add('描偏了再补一遍', [...base, astray]);
      }
      add('倒着写', put(i, 1, back));
      if (i > 0) {
        const before = base[i - 1], beforeBack = [...before].reverse();
        for (const joined of [[...before, ...back], [...beforeBack, ...stroke], [...beforeBack, ...back], [...stroke, ...before], [...back, ...before]]) add('倒着连、隔一笔连', put(i - 1, 2, joined));
      }
      if (i > 1) for (const next of [stroke, back]) add('倒着连、隔一笔连', put(i - 2, 3, [...base[i - 2], ...next], base[i - 1]));
      const [endX, endY] = stroke[stroke.length - 1], angle = rand() * 2 * Math.PI;
      for (const far of [40, 80]) add('收笔带钩', put(i, 1, [...stroke, [endX + Math.cos(angle) * far, endY + Math.sin(angle) * far]]));
    });
    for (let i = 0; i < 10; i += 1) add('误碰两个点', [...base, ...[0, 1].map(() => [[left + (right - left) * rand(), top + (bottom - top) * rand()]])]);
    for (let i = 0; i < 4; i += 1) add('笔顺打乱', base.map(stroke => [rand(), stroke]).sort((a, b) => a[0] - b[0]).map(([, stroke]) => stroke));
    for (const [wide, tall] of [[1, 0.55], [0.55, 1], [0.15, 0.15]]) for (const degrees of [-6, 0, 6]) add('写得很扁很窄', turn(base, degrees, wide, tall));
    for (const degrees of [-12, -8, -4, 0, 4, 8, 12]) {
      for (const [wide, tall] of [[1, 1], [1.25, 1], [1, 1.25], [0.8, 1], [1, 0.8]]) {
        const turned = turn(base, degrees, wide, tall);
        add('整个字转、拉宽、压扁', turned);
        const i = 1 + Math.floor(rand() * (turned.length - 1));
        if (turned.length > 1) add('又转又连着写', [...turned.slice(0, i - 1), [...turned[i - 1], ...turned[i]], ...turned.slice(i + 1)]);
      }
    }
  }
  for (let i = 0; i < 100; i += 1) {
    add('一般', vary(standard, LEVELS.normal, rand));
    add('潦草', vary(standard, LEVELS.sloppy, rand));
    add('一般，整个字也歪', vary(warp(standard, rand), LEVELS.normal, rand));
  }
  return out;
};

/**
 * 初学者的写法：字写对了，比例和标准的不一样。每一笔自己长一点短一点、偏一点、斜一点，整个字高一点扁一点。
 * much：多不像标准，1 时一笔差不多长 1.6 倍或短到 0.6、整个字的高宽比差到 2.4 倍
 */
const uneven = (strokes, rand, much = 1) => {
  const any = size => (rand() * 2 - 1) * size * much;
  const tall = Math.exp(any(0.45));
  return strokes.map(s => {
    const cx = s.reduce((a, p) => a + p[0], 0) / s.length, cy = s.reduce((a, p) => a + p[1], 0) / s.length;
    const [longer, dx, dy, angle] = [Math.exp(any(0.5)), any(50), any(50), any(7) * Math.PI / 180];
    return s.map(([x, y]) => {
      const X = (x - cx) * longer, Y = (y - cy) * longer;
      return [(cx + X * Math.cos(angle) - Y * Math.sin(angle) + dx - 512) / tall + 512, (cy + X * Math.sin(angle) + Y * Math.cos(angle) + dy - 512) * tall + 512];
    });
  });
};

/** 短的笔画（点）只用手指点了一下：换成一个点 */
const dotted = strokes => strokes.map(s => {
  const long = s.slice(1).reduce((sum, p, i) => sum + Math.hypot(p[0] - s[i][0], p[1] - s[i][1]), 0);
  return long >= 260 ? s : [[s.reduce((a, p) => a + p[0], 0) / s.length, s.reduce((a, p) => a + p[1], 0) / s.length]];
});

/** 3755 个一级常用字（GB 2312 第一级）：学习者没学过、但可能写成的字 */
const commonCharacters = () => {
  const decoder = new TextDecoder('gbk');
  const all = [];
  for (let high = 0xb0; high <= 0xd7; high += 1) for (let low = 0xa1; low <= 0xfe; low += 1) all.push(decoder.decode(Uint8Array.of(high, low)));
  return all.filter(char => /^\p{Script=Han}$/u.test(char));
};

const DATA = path.join(ROOT, 'node_modules/hanzi-writer-data');
const cache = new Map();
/** 一个字的笔画数据，没有时为 null */
const strokeData = char => {
  if (!cache.has(char)) {
    const file = path.join(DATA, `${char}.json`);
    cache.set(char, fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null);
  }
  return cache.get(char);
};

/** 五、六级素材不进仓库，词频表收齐了本级词条里的字。 */
const tierCharacters = level => {
  const rows = fs.readFileSync(path.join(ROOT, `data/hsk${level}_frequency_tiers.csv`), 'utf8').trim().split('\n');
  return new Set(rows.slice(1).map(row => row.split(',')[1]).join(''));
};

/** 只补本级：一二级的字表、三四级的词表都在仓库里。按批次里的 characters 取全部新字，不限于当前填空题挖出的字。 */
const upperLevel = dir => {
  const files = fs.readdirSync(dir).filter(name => name.endsWith('.json')).sort();
  // 旧用法允许五级批次放在任意目录。六级用 hsk6 目录或「六级01.json」这样的批次名识别。
  const level = path.basename(dir) === 'hsk6' || files.some(name => name.startsWith('六级')) ? 6 : 5;
  const { gloss, noMeaning } = require('../../data/review_questions.json');
  const lower = new Set([...Object.keys(require('../../data/character_parts.json').characters), ...Object.keys(gloss).join(''), ...noMeaning.join('')]);
  // 五级教过的仍拿来比，不重算旧答案。
  if (level === 6) for (const char of tierCharacters(5)) lower.add(char);
  const chars = new Set(lower);
  const answers = new Map();
  for (const file of files) {
    const { words } = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
    for (const word of words) for (const { character } of word.characters) {
      if (!strokeData(character)) throw new Error(`${file}：缺少 ${character} 的笔画`);
      chars.add(character);
      if (!lower.has(character)) answers.set(character, new Set([level]));
    }
  }
  if (!answers.size) throw new Error(`${dir} 里没有本级新字`);
  return { answers, chars };
};

/** 词库里要写的字（手写题的答案，和另一种也对的写法）各在哪几级，和学到的全部汉字。dbFile：词库副本，只读 */
const vocabulary = dbFile => {
  if (fs.statSync(dbFile).isDirectory()) return upperLevel(dbFile);
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(dbFile, { readOnly: true });
  const answers = new Map();
  const add = (char, level) => answers.set(char, (answers.get(char) ?? new Set()).add(level));
  const written = new Set();
  for (const row of db.prepare("SELECT e.word_id id, w.hsk_level level, e.correct_answer char, e.options_json options FROM exercise_item e JOIN word w ON w.id = e.word_id WHERE e.question_type = 'fill_word'").all()) {
    written.add(row.id);
    [row.char, ...JSON.parse(row.options || '[]')].forEach(char => add(char, row.level));
  }
  const spelled = new Map();
  const chars = new Set();
  for (const row of db.prepare('SELECT c.word_id id, w.hsk_level level, c.character char FROM character c JOIN word w ON w.id = c.word_id ORDER BY c.id').all()) {
    spelled.set(row.id, row);
    chars.add(row.char);
  }
  // 没有人工题的词现出一道，空的是最后一个字（app_phase.py 的 blanked_fill_char）
  for (const [id, { char, level }] of spelled) if (!written.has(id)) add(char, level);
  db.close();
  return { answers, chars };
};

/** 分几个线程跑：file 里 parentPort 收到的 workerData 带着 part（第几份）和 parts（共几份），各自送回一个数组，这里接起来 */
const inThreads = async (file, data, parts = 4) => (await Promise.all(Array.from({ length: parts }, (_, part) => new Promise((resolve, reject) => {
  new Worker(file, { workerData: { ...data, part, parts } }).on('message', resolve).on('error', reject);
})))).flat();

module.exports = { ROOT, LEVELS, KINDS, random, vary, uneven, dotted, commonCharacters, warp, turn, lift, lifted, tapped, awkward, strokeData, tierCharacters, vocabulary, inThreads };
