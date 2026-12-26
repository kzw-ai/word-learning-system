// 模拟真人写字：照标准笔画写，每一笔随机转一点、缩放一点、挪一点、加点抖动，起笔离上一笔收笔近时一定概率连成一笔。
// 给 eval_grading.js（量判分准不准）和 scripts/build_look_alikes.js（算形近字名单）用，自己不能单独跑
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

/** 词库里要写的字（手写题的答案，和另一种也对的写法）各在哪几级，和学到的全部汉字。dbFile：词库副本，只读 */
const vocabulary = dbFile => {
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

module.exports = { ROOT, LEVELS, random, vary, warp, strokeData, vocabulary, inThreads };
