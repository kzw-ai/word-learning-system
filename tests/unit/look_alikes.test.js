// 写字题：写成形近的另一个字（百写成白、午写成牛）要判错并说出写的是哪个；写对的、写得随意的、形近字的笔画取不到的都不受影响
// （src/lib/handwriting.ts 的 writtenAsOther、src/lib/exercise/lookAlikes.ts）。全部字的两个比例另见 tests/handwriting/eval_grading.js。
// 用法：node --test tests/unit/look_alikes.test.js
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { loader } = require('./load_ts');
const { LEVELS, random, strokeData, vary, warp } = require('../handwriting/simulate');
const { characters, pairs } = require('../../src/lib/exercise/lookAlikes.json');
const homophones = require('../../src/lib/exercise/homophones.json');

const { gradeHandwriting, resample, targetStrokes, writtenAsOther } = loader()('src/lib/handwriting');
/** 照标准笔画写一遍的笔迹；without 漏掉第几笔 */
const written = (char, without = -1) => targetStrokes(strokeData(char)).filter((_, i) => i !== without);

/** 判一次。missing：笔画取不到的字；stuck：过很久才回应的字 */
const grade = async (strokes, answer, { alsoCorrect = [], pinyin, missing = '', stuck = '' } = {}) => {
  const real = globalThis.fetch;
  globalThis.fetch = url => {
    const char = decodeURIComponent(/hanzi-data\/(.+)\.json/.exec(url)[1]);
    if (stuck.includes(char)) return new Promise(resolve => setTimeout(() => resolve(new Response(JSON.stringify(strokeData(char)))), 3000));
    return missing.includes(char) ? Promise.reject(new TypeError('Failed to fetch')) : Promise.resolve(new Response(JSON.stringify(strokeData(char))));
  };
  try {
    const answers = loader()('src/lib/exercise/answers');
    const graded = await answers.gradeWritten(strokes, answer, alsoCorrect, () => true, pinyin);
    return { ...graded, text: answers.writtenAnswerText(graded), correct: graded.result.correct, wrote: graded.instead?.wrote.char ?? null };
  } finally {
    globalThis.fetch = real;
  }
};

test('写成形近的另一个字：判错，说出写的是哪个。只看笔画会判对', async () => {
  for (const [wrote, answer] of ['白百', '牛午', '体休', '休体', '问间', '间问', '右有', '夫天', '几儿', '儿几', '旱早', '合会', '住往', '头买']) {
    assert.equal(gradeHandwriting(written(wrote), strokeData(answer)).correct, true, `${wrote} → ${answer} 只看笔画`);
    const graded = await grade(written(wrote), answer);
    assert.deepEqual([graded.correct, graded.wrote, graded.instead?.answer.char], [false, wrote, answer], `${wrote} → ${answer}`);
  }
  const { instead, text } = await grade(written('白'), '百', { pinyin: 'bǎi' });
  assert.deepEqual(instead, { wrote: { char: '白', pinyin: 'bái', meaning: 'white' }, answer: { char: '百', pinyin: 'bǎi', meaning: 'hundred' } });
  assert.equal(text, '[handwriting 5/6 strokes, 0 extra, like 白]');
});

test('漏写一笔、正好成了另一个字，也算；误碰的一个点不算', async () => {
  // 间照自己的样子写，漏了里面的一横，就是问
  assert.equal((await grade(written('间', 5), '间')).wrote, '问');
  assert.equal((await grade(written('间', 0), '间')).correct, true, '漏的是别的笔，不像哪个字，照旧算对');
  const tap = [[480, 700]];
  assert.equal((await grade([...written('休'), tap], '休')).correct, true, '休多碰了一个点，不是体');
});

test('写对的都不受影响：标准写法，和写得工整、一般、潦草、整个字歪的', () => {
  const varied = { neat: s => r => vary(s, LEVELS.neat, r), normal: s => r => vary(s, LEVELS.normal, r), sloppy: s => r => vary(s, LEVELS.sloppy, r), warp: s => r => vary(warp(s, r), LEVELS.normal, r) };
  const rejected = { neat: [], normal: [], sloppy: [], warp: [] };
  let right = 0;
  for (const [answer, alike] of Object.entries(pairs)) {
    const as = strokes => ({ own: gradeHandwriting(strokes, strokeData(answer)), other: () => [...alike].find(char => writtenAsOther(gradeHandwriting(strokes, strokeData(answer)), gradeHandwriting(strokes, strokeData(char)))) });
    assert.equal(as(written(answer)).other(), undefined, answer);
    const rand = random(answer.codePointAt(0) + 5);
    for (const [kind, make] of Object.entries(varied)) {
      for (let i = 0; i < 3; i += 1) {
        const { own, other } = as(make(written(answer))(rand));
        if (!own.correct) continue;
        right += 1;
        if (other()) rejected[kind].push(other() + answer);
      }
    }
  }
  assert.ok(right > 3000, String(right));
  assert.deepEqual(rejected.neat, []);
  const all = Object.values(rejected).flat();
  assert.ok(all.length / right < 0.003, `${all.length} / ${right}：${all}`);
});

test('只差长短、位置的不比；写得介于两个字中间的算对', async () => {
  for (const [a, b] of ['千干', '已己', '士土', '末未', '人入', '八入']) assert.ok(!(pairs[a] ?? '').includes(b) && !(pairs[b] ?? '').includes(a), a + b);
  for (const [wrote, answer] of ['干千', '己已', '土士', '入人']) assert.equal((await grade(written(wrote), answer)).wrote, null, `${wrote} → ${answer}`);
  // 午、牛的笔画一一对应，差在中间那一竖出不出头：竖只出一点头，写哪个字都算对
  const [wu, niu] = ['午', '牛'].map(char => written(char));
  const between = wu.map((stroke, i) => {
    const [a, b] = [resample(stroke), resample(niu[i])];
    return a.map(([x, y], k) => [(x + b[k][0]) / 2, (y + b[k][1]) / 2]);
  });
  assert.deepEqual([(await grade(between, '午')).correct, (await grade(between, '牛')).correct], [true, true]);
});

test('形近字的笔画取不到、来得太慢：按写对算，不多等', async () => {
  const missing = await grade(written('白'), '百', { missing: '白' });
  assert.deepEqual([missing.status, missing.correct, missing.wrote], ['graded', true, null]);
  const from = performance.now();
  const stuck = await grade(written('白'), '百', { stuck: '白' });
  assert.deepEqual([stuck.status, stuck.correct, stuck.wrote], ['graded', true, null]);
  assert.ok(performance.now() - from < 2000, '最多等一秒');
  // 有一个取不到，别的照样比
  assert.equal((await grade(written('夫'), '天', { missing: '无' })).wrote, '夫');
});

test('另一种也对的写法不算写错', async () => {
  assert.equal((await grade(written('白'), '百', { alsoCorrect: ['白'] })).correct, true);
  // 没对上答案、对上了另一种写法的：和那种写法的形近字比
  assert.equal((await grade(written('牛'), '一', { alsoCorrect: ['午'] })).wrote, '牛');
});

test('题目一出来就先取形近字的笔画，三、四级也取', async () => {
  const real = globalThis.fetch;
  const asked = [];
  globalThis.fetch = async url => {
    asked.push(decodeURIComponent(/hanzi-data\/(.+)\.json/.exec(url)[1]));
    return new Response('{}');
  };
  try {
    loader()('src/lib/exercise/answers').prefetchWriting({ id: 'sentence-1-1', type: 'fill_word', question: '时 (  )', options: [], correctAnswer: '间' });
  } finally {
    globalThis.fetch = real;
  }
  assert.deepEqual(asked, ['间', '问']);
});

test('名单：两边都有笔画数据，每个字都有拼音和短的意思，和同音字表里的一致', () => {
  const used = new Set(Object.entries(pairs).flatMap(([answer, alike]) => [answer, ...alike]));
  assert.deepEqual(Object.keys(characters).sort(), [...used].sort());
  const sounds = Object.values(homophones).flat();
  for (const char of used) {
    assert.ok(strokeData(char), char);
    const [pinyin, meaning] = characters[char];
    assert.match(pinyin, /^[a-zāáǎàēéěèīíǐìōóǒòūúǔùüǘǚǜ]+$/, char);
    assert.ok(meaning && meaning.length <= 26 && meaning === meaning.trim(), `${char} ${meaning}`);
    const same = sounds.filter(row => row[0] === char && row[1] === pinyin);
    // 几个读音、几个意思的字，题里用的是哪个不一定，这里多写了一个
    if (same.length > 0 && !'觉还兴乐'.includes(char)) assert.equal(meaning, same[0][2], char);
  }
  for (const [answer, alike] of Object.entries(pairs)) {
    assert.ok(!alike.includes(answer) && new Set(alike).size === alike.length, answer);
    assert.ok(alike.length < 10, answer);
  }
});
