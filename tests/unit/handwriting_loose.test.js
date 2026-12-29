// 写字题：字写对了，只是比例和标准的不一样（三横一样长、写得高或扁、哪一笔长一点偏一点），不算写错；写成别的字、写错一笔、多一笔少一笔的照旧判错
// （src/lib/handwritingLoose.ts、src/lib/exercise/closeCharacters.ts）。全部字、模拟笔迹的数字另见 tests/handwriting/eval_loose.js。
// 用法：node --test tests/unit/handwriting_loose.test.js
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { loader } = require('./load_ts');
const { random, strokeData, uneven } = require('../handwriting/simulate');
const close = require('../../src/lib/exercise/closeCharacters.json');

const { gradeHandwriting, targetStrokes } = loader()('src/lib/handwriting');
const { compareLoosely, gradeLoosely, looksLike } = loader()('src/lib/handwritingLoose');
const { dotted } = require('../handwriting/simulate');
const standard = char => targetStrokes(strokeData(char));
const others = answer => Array.from(close[answer] ?? '').map(strokeData);
const loosely = (strokes, answer) => gradeLoosely(strokes, strokeData(answer), others(answer)) !== null;
const strictly = (strokes, answer) => gradeHandwriting(strokes, strokeData(answer)).correct;

/** 整个判一次（答题页、复习页用的）。missing：哪些字的笔画取不到；asked：取过哪些字 */
const judge = async (strokes, answer, { missing = '', asked = [], alsoCorrect = [], stay = () => true } = {}) => {
  const real = globalThis.fetch;
  globalThis.fetch = url => {
    const char = decodeURIComponent(/hanzi-data\/(.+)\.json/.exec(url)[1]);
    asked.push(char);
    return missing.includes(char) ? Promise.reject(new TypeError('Failed to fetch')) : Promise.resolve(new Response(JSON.stringify(strokeData(char))));
  };
  try {
    const { gradeWritten } = loader()('src/lib/exercise/answers');
    const { status, result, writtenAs, instead } = await gradeWritten(strokes, answer, alsoCorrect, stay);
    return { status, correct: result?.correct, matched: result?.matched, writtenAs, wrote: instead?.wrote.char ?? null };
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
  const like = (strokes, char) => looksLike(strokes, strokeData(char));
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

test('容易混的字取不到时不比，写对的照样算对；答案自己的取不到才判不了', async () => {
  const strokes = [across(0, 1), across(0.4, 1), across(0.8, 1)];
  assert.equal((await judge(strokes, '三', { missing: close['三'] })).correct, true);
  assert.equal((await judge(strokes, '三', { missing: '三' })).status, 'unavailable');
  // 照原样就判对的、写错了不像的，不去取别的字，不多等
  for (const drawn of [standard('三'), standard('川')]) {
    const asked = [];
    await judge(drawn, '三', { asked });
    assert.deepEqual(asked, ['三']);
  }
  const asked = [];
  await judge(strokes, '三', { asked });
  assert.deepEqual(asked.sort(), ['三', ...close['三']].sort());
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
