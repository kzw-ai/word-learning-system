// 写字题：字写对了，只是比例和标准的不一样（三横一样长、写得高或扁、哪一笔长一点偏一点），不算写错；写成别的字、写错一笔、多一笔少一笔的照旧判错
// （src/lib/handwritingLoose.ts、src/lib/exercise/closeCharacters.ts）。全部字、模拟笔迹的数字另见 tests/handwriting/eval_loose.js。
// 用法：node --test tests/unit/handwriting_loose.test.js
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { loader } = require('./load_ts');
const { LEVELS, random, strokeData, tierCharacters, uneven, vary } = require('../handwriting/simulate');
const { withClose } = require('../../scripts/copy_hanzi_data');
const close = require('../../src/lib/exercise/closeCharacters.json');

const { gradeHandwriting, targetStrokes } = loader()('src/lib/handwriting');
const { compareLoosely, gradeAnswer, gradeLoosely, isOpenMoon, looksLikeAnswer } = loader()('src/lib/handwritingLoose');
const { dotted } = require('../handwriting/simulate');
const standard = char => targetStrokes(strokeData(char));
const rivals = answer => Array.from(close[answer] ?? '').map(char => ({ char, data: strokeData(char) }));
const loosely = (strokes, answer) => gradeAnswer(strokes, answer, strokeData(answer), rivals(answer)) !== null;
const strictly = (strokes, answer) => gradeHandwriting(strokes, strokeData(answer)).correct;

/** 构建时放好的文件（带着要比的字），和以前的（只有它自己） */
const fileOf = char => withClose(char) ?? JSON.stringify(strokeData(char));
const oldFileOf = char => JSON.stringify(strokeData(char));
/** 整个判一次（答题页、复习页用的）。missing：哪些字的笔画取不到；only：只取得到哪些字；asked：取过哪些字；file：取回来的是什么 */
const judge = async (strokes, answer, { missing = '', only, asked = [], alsoCorrect = [], stay = () => true, file = fileOf } = {}) => {
  const real = globalThis.fetch;
  globalThis.fetch = url => {
    const char = decodeURIComponent(/hanzi-data\/(.+)\.json/.exec(url)[1]);
    asked.push(char);
    return missing.includes(char) || (only && !only.includes(char)) ? Promise.reject(new TypeError('Failed to fetch')) : Promise.resolve(new Response(file(char)));
  };
  try {
    const { gradeWritten, writtenAnswerText } = loader()('src/lib/exercise/answers');
    const graded = await gradeWritten(strokes, answer, alsoCorrect, stay);
    const { status, result, writtenAs, instead } = graded;
    if (instead) assert.ok(writtenAnswerText(graded).endsWith(`, like ${instead.wrote.char}]`));
    return { status, correct: result?.correct, matched: result?.matched, writtenAs, wrote: instead?.wrote.char ?? null, ...(instead && { instead }) };
  } finally {
    globalThis.fetch = real;
  }
};

/** 同上，都取得到时。一份份判很多份用：取过的字留着，快得多 */
const shared = loader()('src/lib/exercise/answers');
const quick = async (strokes, answer) => {
  const real = globalThis.fetch;
  globalThis.fetch = async url => new Response(fileOf(decodeURIComponent(/hanzi-data\/(.+)\.json/.exec(url)[1])));
  try {
    const { status, result, instead } = await shared.gradeWritten(strokes, answer, [], () => true);
    assert.equal(status, 'graded', answer);
    return { correct: result.correct, wrote: instead?.wrote.char ?? null };
  } finally {
    globalThis.fetch = real;
  }
};

/** 从 x 到 x + long 的一横 */
const across = (y, long, x = (1 - long) / 2) => [[x, y], [x + long / 2, y], [x + long, y]];

test('三横写得一样长、二写得高：真实学习者碰到的，原来都判错', async () => {
  for (const tall of [0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1]) {
    const same = [across(0, 1), across(tall / 2, 1), across(tall, 1)];
    assert.equal(strictly(same, '三'), false, `照原样判，${tall}`);
    assert.equal((await judge(same, '三')).correct, true, `三横一样长，高 ${tall}`);
    assert.equal((await judge([across(0, 0.7), across(tall / 2, 0.6), across(tall, 1)], '三')).correct, true, `三，高 ${tall}`);
    assert.equal((await judge([across(0, 1), across(tall / 2, 0.7), across(tall, 0.8)], '三')).correct, true, `上面最长，高 ${tall}`);
  }
  for (const tall of [0.3, 0.5, 0.7, 0.8]) {
    for (const top of [0.5, 0.7, 1]) assert.equal((await judge([across(0, top), across(tall, 1)], '二')).correct, true, `二，上面 ${top}，高 ${tall}`);
  }
  assert.equal(strictly([across(0, 1), across(0.8, 1)], '二'), false);
});

test('手写的几个字，比例随意，看得出是什么字：算对', async () => {
  const drawn = {
    女: [[[30, 0], [16, 44], [68, 100]], [[66, 20], [56, 62], [22, 96]], [[0, 26], [100, 24]]],
    八: [[[26, 10], [0, 90]], [[62, 14], [100, 94]]],
    人: [[[40, 0], [0, 100]], [[36, 34], [70, 100]]],
    口: [[[6, 0], [8, 60]], [[6, 2], [100, 0], [94, 58]], [[8, 58], [96, 56]]],
    // 两边写直的月（比起来更像日，但底下开着口）；弯钩写得深的心；点只点了一下的小、火
    月: [[[0, 0], [0, 100]], [[0, 0], [60, 0], [60, 100]], [[0, 33], [60, 33]], [[0, 62], [60, 62]]],
    心: [[[8, 50], [0, 80]], [[28, 20], [36, 75], [60, 92], [80, 90], [84, 70]], [[50, 25], [58, 45]], [[85, 30], [98, 50]]],
    小: [[[50, 0], [50, 100]], [[22, 50]], [[78, 50]]],
    火: [[[15, 25]], [[85, 25]], [[50, 0], [48, 30], [0, 68]], [[50, 28], [100, 68]]],
  };
  for (const [char, strokes] of Object.entries(drawn)) assert.deepEqual(await judge(strokes, char), { status: 'graded', correct: true, matched: strokes.length, writtenAs: char, wrote: null }, char);
});

test('每个要写的字：标准写法放宽了比也是它自己；容易混的字的标准写法都不会当成它', () => {
  let pairs = 0;
  for (const [answer, chars] of Object.entries(close)) {
    assert.equal(loosely(standard(answer), answer), true, answer);
    for (const char of chars) {
      pairs += 1;
      assert.equal(strokeData(char).medians.length, strokeData(answer).medians.length, `${char} 和 ${answer} 笔画数一样`);
      assert.equal(loosely(standard(char), answer), false, `写 ${char} 不算 ${answer}`);
    }
  }
  assert.ok(pairs > 2000);
});

test('比例不对的笔迹：常写的简单字几乎都判对', () => {
  let [right, before, all] = [0, 0, 0];
  for (const char of '一二三人女我你好大小口日月上下不了个中水火山土王天') {
    const rand = random(char.codePointAt(0));
    for (let i = 0; i < 40; i += 1) {
      const strokes = uneven(standard(char), rand, 0.8);
      all += 1;
      before += strictly(strokes, char) ? 1 : 0;
      right += strictly(strokes, char) || loosely(strokes, char) ? 1 : 0;
    }
  }
  assert.ok(right / all > 0.97, `${right} / ${all}`);
  assert.ok(right > before * 1.1, `原来 ${before}，现在 ${right}`);
});

test('点只点了一下，别的比例又不对：算对；该写成一笔的只点一下，不算', () => {
  let [right, all] = [0, 0];
  for (const char of '小六火心头文下不家字宝安') {
    const rand = random(char.codePointAt(0) + 1);
    for (let i = 0; i < 30; i += 1) {
      const strokes = dotted(uneven(standard(char), rand, 0.7));
      all += 1;
      right += strictly(strokes, char) || loosely(strokes, char) ? 1 : 0;
    }
  }
  assert.ok(right / all > 0.97, `${right} / ${all}`);
  assert.equal(loosely([standard('大')[0], standard('大')[1], [[500, 500]]], '大'), false);
  assert.equal(loosely([[[0, 50]], [[50, 50]], [[100, 50]]], '三'), false);
});

test('写成容易混的字：整条流程走下来判错。不和它们比的话有的会算对', async () => {
  let alone = 0;
  for (const [wrote, answer] of ['丁厂', '币历', '井开', '钉针', '抽拍', '升开', '牢住']) {
    assert.equal(strictly(standard(wrote), answer), false, `照原样判，${wrote} → ${answer}`);
    assert.ok(close[answer].includes(wrote), `${answer} 的名单里有 ${wrote}`);
    alone += gradeLoosely(standard(wrote), strokeData(answer), []) !== null ? 1 : 0;
    assert.equal((await judge(standard(wrote), answer)).correct, false, `${wrote} → ${answer}`);
  }
  assert.ok(alone >= 3, `不比的话算对的有 ${alone} 对`);
});

test('一笔挪得太远、转得太多：不算', () => {
  const moved = (char, i, dx, dy) => standard(char).map((s, k) => (k === i ? s.map(([x, y]) => [x + dx, y + dy]) : s));
  const turned = (char, i, degrees) => standard(char).map((s, k) => {
    if (k !== i) return s;
    const [cx, cy] = [0, 1].map(axis => s.reduce((sum, p) => sum + p[axis], 0) / s.length);
    const [cos, sin] = [Math.cos(degrees * Math.PI / 180), Math.sin(degrees * Math.PI / 180)];
    return s.map(([x, y]) => [cx + (x - cx) * cos - (y - cy) * sin, cy + (x - cx) * sin + (y - cy) * cos]);
  });
  for (const [char, i, dx, dy] of [['大', 0, 0, 500], ['木', 0, 0, 520], ['五', 3, 0, -700], ['田', 4, 0, -800], ['生', 0, 700, 0], ['我', 6, -700, 300]]) assert.equal(loosely(moved(char, i, dx, dy), char), false, `${char} 第 ${i + 1} 笔挪开`);
  for (const [char, i, degrees] of [['大', 0, 70], ['王', 1, 80], ['木', 1, 60], ['中', 3, 60], ['田', 2, 70], ['土', 0, 60]]) assert.equal(loosely(turned(char, i, degrees), char), false, `${char} 第 ${i + 1} 笔转 ${degrees} 度`);
});

test('松到哪里为止：一笔偏得多、每一笔都偏一点、每一笔都弯，稍微过一点算像，再多不算', () => {
  const like = (strokes, char) => looksLikeAnswer(strokes, char, strokeData(char));
  const shifted = (s, dx, dy) => s.map(([x, y]) => [x + dx, y + dy]);
  for (const [char, i] of [['谢', 1], ['谢', 4], ['筷', 2], ['常', 4]]) {
    const down = by => standard(char).map((s, k) => (k === i ? shifted(s, 0, by) : s));
    assert.deepEqual([like(down(150), char), like(down(250), char)], [true, false], `${char} 第 ${i + 1} 笔往下挪`);
  }
  for (const char of '我生国们东') {
    const apart = by => standard(char).map((s, k) => shifted(s, [by, -by, 0, 0][k % 4], [0, 0, by, -by][k % 4]));
    assert.deepEqual([like(apart(70), char), like(apart(120), char)], [true, false], `${char} 每一笔都挪开`);
  }
  // 每一笔中间往一边拱出去 by（1024 见方）
  const bent = (s, by) => {
    const [from, to] = [s[0], s[s.length - 1]];
    const long = Math.hypot(to[0] - from[0], to[1] - from[1]) || 1;
    return Array.from({ length: 9 }, (_, i) => {
      const at = i / 8 * (s.length - 1);
      const [j, out] = [Math.min(s.length - 2, Math.floor(at)), Math.sin(Math.PI * i / 8) * by / long];
      return [s[j][0] + (s[j + 1][0] - s[j][0]) * (at - j) - (to[1] - from[1]) * out, s[j][1] + (s[j + 1][1] - s[j][1]) * (at - j) + (to[0] - from[0]) * out];
    });
  };
  for (const char of '王木天五') {
    const all = by => standard(char).map(s => bent(s, by));
    assert.deepEqual([like(all(100), char), like(all(200), char)], [true, false], `${char} 每一笔都弯`);
  }
});

test('多一笔、少一笔、写错一笔：不算', () => {
  for (const [wrote, answer] of ['大太', '太大', '一二', '二三', '十土', '日目', '口日', '王玉', '木本']) assert.equal(loosely(standard(wrote), answer), false, `${wrote} → ${answer}`);
  const down = [[50, 0], [50, 50], [50, 100]];
  assert.equal(loosely([across(0, 100), across(40, 100), down], '三'), false, '三的一横写成一竖');
  assert.equal(loosely([across(0, 100), down], '二'), false, '二写成丁');
  assert.equal(loosely([[[0, 0], [100, 100]], [[100, 0], [0, 100]]], '十'), false, '十写成叉');
  assert.equal(loosely([down], '一'), false, '一写成竖');
  assert.equal(loosely([[[50, 50]]], '一'), false, '只点了一下');
  assert.equal(loosely([], '一'), false);
  assert.equal(compareLoosely([across(0, 1)], strokeData('二')), null);
});

test('只差长短、出不出头的字：照原样判本来就常常放过，放宽了不会放过更多', () => {
  for (const [wrote, answer] of ['士土', '土士', '干千', '夫天', '天夫', '入人', '工土', '己已', '力刀']) {
    assert.ok(close[answer].includes(wrote), `${answer} 的名单里有 ${wrote}`);
    assert.equal(loosely(standard(wrote), answer), false, `${wrote} → ${answer}`);
  }
});

test('判得对不对不看网络：要比的字跟着答案一起取来，别的字一个都取不到时，判得和都取得到时一样', async () => {
  // 写成容易混的字（以前别的字取不到就算对），写成形近的字
  for (const [wrote, answer] of ['十七', '井开', '石右', '爪水', '丁厂', '白百', '牛午', '体休']) {
    const asked = [];
    const [online, offline] = [await judge(standard(wrote), answer), await judge(standard(wrote), answer, { only: [answer], asked })];
    assert.equal(online.correct, false, `${wrote} → ${answer}`);
    assert.deepEqual(offline, online, `断网：${wrote} → ${answer}`);
    assert.deepEqual(asked, [answer], `${answer}：不另外取，也不用等`);
  }
  // 写对了、比例不一样的：照样算对
  const three = [across(0, 1), across(0.4, 1), across(0.8, 1)];
  assert.equal((await judge(three, '三', { only: ['三'] })).correct, true);
  // 名单里每个答案的文件都带着要比的字，一个不少
  for (const [answer, chars] of Object.entries(close)) {
    const beside = JSON.parse(fileOf(answer)).close;
    for (const char of chars) assert.deepEqual(beside[char], strokeData(char).medians, `${answer} 带着 ${char}`);
  }
});

test('带来的要比的字是坏的：当没有，另外取；取不到就不判，不把「井」当成「开」', async () => {
  const good = JSON.parse(fileOf('开'));
  for (const bad of [null, [], [[]], [[], [], [], []], [[[1, 1]]], [[['x', 1], [2, 2]]], 'M']) {
    const file = char => (char === '开' ? JSON.stringify({ ...good, close: { ...good.close, 井: bad } }) : fileOf(char));
    assert.equal((await judge(standard('井'), '开', { file })).correct, false, JSON.stringify(bad));
    assert.equal((await judge(standard('井'), '开', { file, only: ['开'] })).status, 'unavailable', JSON.stringify(bad));
  }
});

test('旧文件：题目一出来就补取要比的字，点 Check 时已经到了；没到的不判，到了以后判得一样', async () => {
  const [three, high] = [[across(0, 1), across(0.4, 1), across(0.8, 1)], [[[50, 0], [0, 100]], [[42.5, 15], [100, 100]]]];
  const real = globalThis.fetch;
  const grade = async (strokes, answer, waitFor) => {
    // 答案的马上到，别的要 900 毫秒
    globalThis.fetch = url => {
      const char = decodeURIComponent(/hanzi-data\/(.+)\.json/.exec(url)[1]);
      return new Promise(resolve => setTimeout(() => resolve(new Response(oldFileOf(char))), char === answer ? 0 : 900));
    };
    const { gradeWritten, prefetchWriting } = loader()('src/lib/exercise/answers');
    prefetchWriting({ id: 'q', type: 'fill_word', question: '( )', options: [], correctAnswer: answer });
    const say = async () => {
      const { status, result } = await gradeWritten(strokes, answer, [], () => true);
      return status === 'graded' ? result.correct : status;
    };
    await new Promise(resolve => setTimeout(resolve, waitFor));
    const first = await say();
    if (first === 'unavailable') await new Promise(resolve => setTimeout(resolve, 300));
    return [first, await say()];
  };
  try {
    for (const [strokes, answer, right] of [[standard('白'), '百', false], [standard('牛'), '午', false], [standard('井'), '开', false], [three, '三', true], [high, '人', true]]) {
      assert.deepEqual(await grade(strokes, answer, 1000), [right, right], `${answer}：来得及`);
      assert.deepEqual(await grade(strokes, answer, 10), ['unavailable', right], `${answer}：来不及`);
    }
  } finally {
    globalThis.fetch = real;
  }
});

test('浏览器里存着的旧文件没有带要比的字：另外取；取不全就不判（改用打字），不算对也不算错。答案自己的取不到也判不了', async () => {
  const three = [across(0, 1), across(0.4, 1), across(0.8, 1)];
  const asked = [];
  assert.equal((await judge(three, '三', { file: oldFileOf, asked })).correct, true);
  assert.deepEqual(asked.sort(), ['三', ...close['三']].sort());
  assert.equal((await judge(standard('井'), '开', { file: oldFileOf })).correct, false);
  assert.equal((await judge(three, '三', { file: oldFileOf, missing: close['三'][0] })).status, 'unavailable');
  assert.equal((await judge(standard('井'), '开', { file: oldFileOf, only: ['开'] })).status, 'unavailable');
  assert.equal((await judge(three, '三', { missing: '三' })).status, 'unavailable');
  for (const [wrote, answer] of ['白百', '牛午', '体休']) assert.equal((await judge(standard(wrote), answer, { file: oldFileOf, only: [answer] })).status, 'unavailable', `${wrote} → ${answer}`);
  // 旧文件：照原样就判对，或者没有能报字的候选（口），不补取。六级的「亡」能反查到「三」，
  // 写错「三」时也要和「亡」比，现行文件带齐了这些笔画，仍只请求一次。
  for (const [answer, wrote, file] of [['三', '三', oldFileOf], ['口', '川', oldFileOf], ['三', '川', fileOf]]) {
    const once = [];
    const grade = await judge(standard(wrote), answer, { file, asked: once });
    assert.deepEqual([grade.correct, grade.wrote, once], [answer === wrote, null, [answer]]);
  }
});

/** 两边写直的「月」：宽 wide，最下面一横离底 gap（高 1） */
const openMoon = (wide, gap) => {
  const low = 1 - gap;
  return [[[0, 0], [0, 1]], [[0, 0], [wide, 0], [wide, 1]], [[0, low / 2], [wide, low / 2]], [[0, low], [wide, low]]];
};

test('两边写直、底下开着口的是「月」，封了口的是「日」：两个方向都判得出来', async () => {
  for (const wide of [0.4, 0.5, 0.6, 0.7]) {
    for (const gap of [0.3, 0.33, 0.38, 0.45]) {
      const strokes = openMoon(wide, gap);
      assert.equal((await quick(strokes, '月')).correct, true, `月，宽 ${wide}，开口 ${gap}`);
      const sun = await quick(strokes, '日');
      assert.equal(sun.correct, false, `写的是月，不是日，宽 ${wide}，开口 ${gap}`);
      // 照笔画比本来会算对的，说得出写的是哪个字
      if (gap <= 0.33) assert.equal(sun.wrote, '月', `宽 ${wide}，开口 ${gap}`);
    }
    // 两边的竖伸出来一点的「日」：还是日
    for (const gap of [0, 0.05, 0.1, 0.15]) {
      const strokes = openMoon(wide, gap);
      assert.deepEqual(await quick(strokes, '日'), { correct: true, wrote: null }, `日，宽 ${wide}，伸出来 ${gap}`);
      assert.equal((await quick(strokes, '月')).correct, false, `写的是日，不是月，宽 ${wide}，伸出来 ${gap}`);
    }
  }
  assert.equal((await judge(openMoon(0.6, 0.38), '日', { alsoCorrect: ['月'] })).correct, true, '月也算对时不拦');
});

/**
 * 「日」「月」的各种写法，开口从 0 到 0.4：宽窄、中横高低、中横长短、底横长短和跨不跨出去、左右斜、有没有钩、抖不抖。
 * 边长 100，y 朝下
 */
const sunsAndMoons = function* (gaps) {
  const rand = random(77);
  for (const gap of gaps) for (const wide of [0.3, 0.4, 0.55, 0.7, 0.85]) for (const middle of [0.3, 0.4, 0.5, 0.6]) {
    for (const inner of [[0, 1], [0, 0.6], [0.12, 0.75], [-0.06, 1.06]]) for (const low of [[0, 1], [-0.08, 1.08], [0.08, 0.9], [0, 1.1]]) {
      for (const slant of [-0.1, 0, 0.1]) for (const hook of [false, true]) for (const shake of [0, 0.015]) {
        const y = 1 - gap;
        const at = (px, py) => [px * wide + slant * (1 - py), py].map(v => (v + (rand() * 2 - 1) * shake) * 100);
        const strokes = [
          [at(0, 0), at(0, 0.5), at(0, 1)],
          [at(0, 0), at(1, 0), at(1, 0.5), at(1, 1), ...(hook ? [at(0.7, 0.93)] : [])],
          inner.map(x => at(x, y * middle)),
          low.map(x => at(x, y)),
        ];
        yield { gap, strokes, how: JSON.stringify({ gap, wide, middle, inner, low, slant, hook, shake }) };
      }
    }
  }
};

test('各种写法的「日」，两边的竖伸出来不到四分之一：都不说成「月」', () => {
  for (const { strokes, how } of sunsAndMoons([0, 0.05, 0.1, 0.15, 0.2, 0.25])) assert.equal(isOpenMoon(strokes, strokeData('日')), false, how);
});

test('各种写法的「月」：不看两边写直的那一种、不和「日」比就判得对的，加了它们也都判对；开口大的几乎都对，也不再当成「日」', () => {
  const [moon, few] = ['月', '丹井'].map((chars, i) => (i ? Array.from(chars).map(strokeData) : strokeData(chars)));
  let [all, right, taken] = [0, 0, 0];
  for (const { gap, strokes, how } of sunsAndMoons([0.2, 0.3, 0.35])) {
    const now = strictly(strokes, '月') || loosely(strokes, '月');
    if (gradeLoosely(strokes, moon, few) !== null) assert.equal(now, true, how);
    if (gap < 0.35) continue;
    all += 1;
    right += now ? 1 : 0;
    taken += (strictly(strokes, '日') || loosely(strokes, '日')) && !isOpenMoon(strokes, strokeData('日')) ? 1 : 0;
  }
  assert.ok(right / all > 0.99, `月判对 ${right} / ${all}`);
  assert.ok(taken / all < 0.2, `当成日 ${taken} / ${all}`);
});

test('外部审查报的两份：瘦长带钩的「月」、竖伸出一成半的「日」，照样算对，手抖一点也是', async () => {
  const drawn = {
    月: [[[0, 0], [3, 100]], [[0, 0], [34, -1], [34, 100], [21, 92]], [[5, 40], [25, 37]], [[4, 74], [33, 71]]],
    日: [[[0, 0], [-1, 100]], [[0, 2], [70, 4], [64, 100]], [[3, 27], [73, 27]], [[-7, 85], [74, 85]]],
  };
  for (const [char, strokes] of Object.entries(drawn)) {
    assert.deepEqual(await quick(strokes, char), { correct: true, wrote: null }, char);
    const rand = random(937);
    for (let i = 0; i < 100; i += 1) {
      const shaken = strokes.map(stroke => stroke.map(([x, y]) => [x + rand() * 2 - 1, y + rand() * 2 - 1]));
      assert.equal((await quick(shaken, char)).correct, true, `${char} 第 ${i} 份`);
    }
  }
});

test('随手写的「日」不会被说成「月」', async () => {
  const rand = random(20);
  for (let i = 0; i < 300; i += 1) {
    const strokes = i % 2 ? uneven(standard('日'), rand, 0.6) : vary(standard('日'), { ...LEVELS.normal, join: 0 }, rand);
    assert.deepEqual(await quick(strokes, '日'), { correct: true, wrote: null }, `第 ${i} 份`);
  }
});

/** 从 a 到 b 的一笔，中间往一边拱出去 bend（长 1） */
const arc = (a, b, bend) => Array.from({ length: 7 }, (_, i) => {
  const [t, out] = [i / 6, Math.sin(Math.PI * i / 6) * bend];
  return [a[0] + (b[0] - a[0]) * t - (b[1] - a[1]) * out, a[1] + (b[1] - a[1]) * t + (b[0] - a[0]) * out];
});

test('「人」的第二笔从第一笔的哪里起都行：起得高的也算对，写成「入、八、卜」的照旧判错', async () => {
  for (const top of [0.4, 0.5, 0.6]) {
    for (const end of [0.85, 1]) {
      for (const bend of [0, 0.08]) {
        for (const at of [0.1, 0.15, 0.2, 0.3, 0.4, 0.5]) {
          const person = [arc([top, 0], [0, 1], -bend), arc([top * (1 - at), at], [1, end], bend)];
          assert.equal((await quick(person, '人')).correct, true, `人，上端 ${top}，捺从 ${at} 起，捺脚 ${end}，弯 ${bend}`);
        }
        for (const at of [0.12, 0.2, 0.3, 0.5]) {
          const enter = [arc([top - 0.1 + (1.1 - top) * at, at], [0, end], -bend), arc([top - 0.1, 0], [1, 1], bend)];
          assert.equal((await quick(enter, '人')).correct, false, `入，上端 ${top}，撇从 ${at} 起，撇脚 ${end}，弯 ${bend}`);
        }
      }
    }
  }
  for (const gap of [0.1, 0.2, 0.4]) {
    // 分开写的「八」：右边起得高、一样高、低一点
    for (const [left, right] of [[0.05, 0], [0, 0], [0, 0.15]]) assert.equal((await quick([arc([0.5 - gap / 2, left], [0, 1], -0.05), arc([0.5 + gap / 2, right], [1, 0.95], 0.05)], '人')).correct, false, `八，中间空 ${gap}，右边从 ${right} 起`);
  }
  // 捺没挨上撇，离得很近：还是人
  for (const gap of [0.02, 0.04]) for (const at of [0.15, 0.25]) assert.equal((await quick([[[0.5, 0], [0, 1]], [[0.5 * (1 - at) + gap, at], [1, 1]]], '人')).correct, true, `人，离开 ${gap}`);
  for (const at of [0.2, 0.3, 0.4]) assert.equal((await quick([[[0.3, 0], [0.3, 1]], [[0.32, at], [0.6, at + 0.15]]], '人')).correct, false, `卜，点从 ${at} 起`);
  // 外部审查报的那一份
  assert.equal((await quick([[[50, 0], [0, 100]], [[42.5, 15], [100, 100]]], '人')).correct, true);
});

test('等别的字的笔画时离开了页面：结果作废；也算对的写法照样放宽了比', async () => {
  const strokes = [across(0, 1), across(0.4, 1), across(0.8, 1)];
  let asked = 0;
  assert.equal((await judge(strokes, '三', { stay: () => (asked += 1) < 2 })).status, 'stale');
  assert.ok(asked >= 2);
  const father = uneven(standard('父'), random(12), 1);
  assert.equal(strictly(father, '父'), false);
  assert.deepEqual(await judge(father, '傅', { alsoCorrect: ['父'] }), { status: 'graded', correct: true, matched: 4, writtenAs: '父', wrote: null });
});

test('笔画最多、容易混的最多的字，也判得快', () => {
  for (const answer of ['天', '赢', '警', '嘴']) {
    if (!strokeData(answer)) continue;
    const strokes = uneven(standard(answer), random(3), 0.8);
    const from = process.cpuUsage();
    for (let i = 0; i < 5; i += 1) loosely(strokes, answer);
    const ms = process.cpuUsage(from).user / 5000;
    assert.ok(ms < 150, `${answer} ${ms.toFixed(0)} 毫秒`);
  }
});

test('判错后认得出「日」写成了「月」，断网也只用答案文件；缺比较笔画时不猜', async () => {
  const asked = [];
  const moon = await judge(standard('月'), '日', { only: ['日'], asked });
  assert.deepEqual([moon.correct, moon.wrote, asked], [false, '月', ['日']]);
  assert.equal((await judge(standard('月'), '日', { file: oldFileOf })).wrote, '月', '旧文件缺的笔画可以补取');
  assert.deepEqual(moon.instead, { wrote: { char: '月', pinyin: 'yuè', meaning: 'moon' }, answer: { char: '日' } });
  assert.equal((await judge(standard('月'), '日', { alsoCorrect: ['月'] })).correct, true);
  const file = char => {
    const data = JSON.parse(fileOf(char));
    delete data.close['井'];
    return JSON.stringify(data);
  };
  const missing = await judge(standard('月'), '日', { only: ['日'], file });
  assert.deepEqual([missing.status, missing.correct, missing.wrote], ['graded', false, null]);
});

test('笔画没写完、多写、乱画和自己的字写潦草了，判错也不乱报别的字', async () => {
  for (const ink of [standard('日').slice(0, 2), [...standard('月'), [[0, 0], [900, 900]]], standard('学'),
    [[[100, 100], [900, 900]], [[900, 100], [100, 900]], [[500, 0], [500, 900]], [[0, 500], [900, 480]]]]) {
    assert.equal((await quick(ink, '日')).wrote, null);
  }
  const rand = random(11);
  let wrong = 0;
  for (const answer of '日月人天牛三今开百午作厂上住聪跳激赛编照请谢路静常商读健懂餐警') {
    for (let i = 0; i < 8; i += 1) {
      const result = await quick(vary(standard(answer), LEVELS.sloppy, rand), answer);
      if (!result.correct) wrong += 1;
      assert.equal(result.wrote, null, answer);
    }
  }
  assert.ok(wrong > 5);
});

test('五级「石」写成「右」：放宽比例时要和右比，否则会算对', async () => {
  const ink = standard('右');
  assert.notEqual(gradeAnswer(ink, '石', strokeData('石'), []), null);
  const grade = await judge(ink, '石', { only: ['石'] });
  assert.deepEqual([grade.correct, grade.wrote], [false, '右']);
});

test('五级「兔」漏了最后一点写成「免」：笔画初判会放过，形近字复核要判错', async () => {
  const ink = standard('免');
  assert.equal(strictly(ink, '兔'), true);
  const grade = await judge(ink, '兔', { only: ['兔'] });
  // 免没有对照字，能判错但不点名。
  assert.deepEqual([grade.correct, grade.wrote], [false, null]);
});

// 连低级学过的也跑，新增的对照字会影响判错后的复核。
const six = tierCharacters(6);

test('六级全部字的标准笔迹都判对', async () => {
  assert.equal(six.size, 1341);
  for (const char of six) assert.deepEqual(await quick(standard(char), char), { correct: true, wrote: null }, char);
});

test('六级全部字写潦草，判错也不能报成另一个字', async () => {
  let rejected = 0;
  for (const char of six) {
    const rand = random(char.codePointAt(0) + 601);
    for (let i = 0; i < 3; i += 1) {
      const grade = await quick(vary(standard(char), LEVELS.sloppy, rand), char);
      if (!grade.correct) rejected += 1;
      assert.equal(grade.wrote, null, char);
    }
  }
  assert.ok(rejected > 0);
});

test('六级写成形近字：初判放过的，复核判错并指出写成了哪个字', async () => {
  for (const [answer, wrote] of ['吉古', '归旧', '胞抱']) {
    const ink = standard(wrote);
    assert.equal(strictly(ink, answer), true, answer);
    const grade = await judge(ink, answer, { only: [answer] });
    assert.deepEqual([grade.correct, grade.wrote], [false, wrote], answer);
  }
});

test('六级形近字放宽比例时也要比，不能把「由」算成「田」', async () => {
  for (const [answer, wrote] of ['田由', '击去', '娃挂']) {
    const ink = standard(wrote);
    assert.notEqual(gradeAnswer(ink, answer, strokeData(answer), []), null, answer);
    const grade = await judge(ink, answer, { only: [answer] });
    assert.deepEqual([grade.correct, grade.wrote], [false, wrote], answer);
  }
});

test('「犹」「状」写成「拔」不能误报「拨」，只用随答案带来的笔画也能分清', async () => {
  for (const answer of '犹状') {
    for (const wrote of '拔拨') {
      const grade = await judge(standard(wrote), answer, { only: [answer] });
      assert.deepEqual([grade.correct, grade.wrote], [false, wrote === '拨' ? '拨' : null], answer + wrote);
    }
  }
});
