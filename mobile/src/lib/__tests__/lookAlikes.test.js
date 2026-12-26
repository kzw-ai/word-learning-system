// 网页版 tests/unit/look_alikes.test.js 的移植，改动两边要一起改。笔画用打包进 App 的；取不到、坏了、来得慢的几条走真的 strokeData.ts，只有网和本机存储是假的。
// 写字题：写成形近的另一个字（百写成白、午写成牛）要判错并说出写的是哪个；写对的一律不受影响，误碰、抬笔、连笔、写歪写扁都算写对的
// （handwritingLookAlike.ts、exercise/lookAlikes.ts）
/* global jest, test, beforeEach, __dirname */
const mockDisk = new Map();
jest.mock('@/lib/storage', () => ({
  getLocal: async key => mockDisk.get(key) ?? null,
  setLocal: async (key, value) => { mockDisk.set(key, value); },
}));
// 打包了哪些字：每次判的时候可以拿掉几个，当成没打包，要联网取
const mockBundle = { hanzi: {} };
jest.mock('@/lib/hanziIndex', () => ({ get bundledHanzi() { return mockBundle.hanzi; } }));

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const babel = require('@babel/core');
const { characters, pairs } = require('../exercise/lookAlikes.json');
const homophones = require('../exercise/homophones.json');
const { LEVELS, random, turn, vary } = require('../__fixtures__/simulate');
const { lookAlikes } = require('../exercise/lookAlikes');

/** 这两个文件要判几万份笔迹：照打包给手机时的办法转译，放在 jest 的沙盒外面跑。沙盒里每用一次 Math、Array 都要绕一圈，慢十倍 */
const shipped = (name, from = {}) => {
  const filename = path.resolve(__dirname, `../${name}.ts`);
  const caller = { name: 'metro', bundler: 'metro', platform: 'ios', engine: 'hermes' };
  const { code } = babel.transformSync(fs.readFileSync(filename, 'utf8'), { filename, babelrc: false, configFile: false, presets: ['babel-preset-expo'], caller });
  const lib = { exports: {} };
  vm.runInThisContext(`(function (module, exports, require) {${code}\n})`)(lib, lib.exports, id => from[id] ?? require(id));
  return lib.exports;
};
const handwriting = shipped('handwriting');
const { gradeHandwriting, resample, targetStrokes } = handwriting;
const { differenceOf, wroteOther } = shipped('handwritingLookAlike', { '@/lib/handwriting': handwriting });

const { bundledHanzi } = jest.requireActual('../hanziIndex');
const strokeData = char => bundledHanzi[char];
beforeEach(() => {
  mockDisk.clear();
  mockBundle.hanzi = bundledHanzi;
});

/** 照标准笔画写一遍的笔迹；without 漏掉第几笔 */
const written = (char, without = -1) => targetStrokes(strokeData(char)).filter((_, i) => i !== without);
/** 第 i 笔写到一半（第 from 个点）抬了一下，接着写完 */
const lifted = (strokes, i, from) => [...strokes.slice(0, i), strokes[i].slice(0, from + 1), strokes[i].slice(from), ...strokes.slice(i + 1)];
/** 第 i、i + 1 笔连着写 */
const joined = (strokes, i) => [...strokes.slice(0, i), [...strokes[i], ...strokes[i + 1]], ...strokes.slice(i + 2)];
/** 按名单，这份笔迹被说成写了哪个字 */
const called = (strokes, answer) => (gradeHandwriting(strokes, strokeData(answer)).correct
  ? lookAlikes(answer).find(({ char, difference }) => wroteOther(strokes, strokeData(answer), strokeData(char), difference))?.char : undefined);

/**
 * 判一次，用新的一份 strokeData.ts（没有上次取过的）。missing、broken、late 里的字当成没打包，笔画要联网取：missing 断网，
 * broken 内容不对（broken[字] 是回的内容），late 判完了才回；stored 本机存着的；asked 记下联网取了哪些；times 判几次
 */
const grade = async (strokes, answer, { alsoCorrect = [], pinyin, missing = '', broken = {}, late = '', stored = {}, asked = [], times = 1 } = {}) => {
  const real = globalThis.fetch;
  const waiting = [];
  const online = [...missing, ...late, ...Object.keys(broken), ...Object.keys(stored)];
  mockBundle.hanzi = Object.fromEntries(Object.entries(bundledHanzi).filter(([char]) => !online.includes(char)));
  Object.entries(stored).forEach(([char, data]) => mockDisk.set(`hanziData:${char}`, typeof data === 'string' ? data : JSON.stringify(data)));
  globalThis.fetch = url => {
    const char = decodeURIComponent(/hanzi-data\/(.+)\.json/.exec(url)[1]);
    asked.push(char);
    if (missing.includes(char)) return Promise.reject(new TypeError('Network request failed'));
    const reply = { ok: true, json: async () => (char in broken ? broken[char] : strokeData(char)) };
    return late.includes(char) ? new Promise(resolve => waiting.push(() => resolve(reply))) : Promise.resolve(reply);
  };
  try {
    jest.resetModules();
    const answers = require('../exercise/answers');
    let graded;
    for (let i = 0; i < times; i += 1) graded = await answers.gradeWritten(strokes, answer, alsoCorrect, () => true, pinyin);
    if (graded.status !== 'graded') return graded;
    return { ...graded, text: answers.writtenAnswerText(graded), correct: graded.result.correct, wrote: graded.instead?.wrote.char ?? null };
  } finally {
    globalThis.fetch = real;
    waiting.forEach(run => run());
  }
};

test('写成形近的另一个字：判错，说出写的是哪个。只看笔画会判对', async () => {
  for (const [wrote, answer] of ['白百', '牛午', '体休', '休体', '右有', '几儿', '儿几', '往住', '头买', '孝考', '杂条', '她地']) {
    assert.equal(gradeHandwriting(written(wrote), strokeData(answer)).correct, true, `${wrote} → ${answer} 只看笔画`);
    const graded = await grade(written(wrote), answer);
    assert.deepEqual([graded.correct, graded.wrote, graded.instead?.answer.char], [false, wrote, answer], `${wrote} → ${answer}`);
  }
  const { instead, text } = await grade(written('白'), '百', { pinyin: 'bǎi' });
  assert.deepEqual(instead, { wrote: { char: '白', pinyin: 'bái', meaning: 'white' }, answer: { char: '百', pinyin: 'bǎi', meaning: 'hundred' } });
  assert.equal(text, '[handwriting 5/6 strokes, 0 extra, like 白]');
});

test('名单里的每一对：标准写法认得出来，记的那一笔和现算的一样', () => {
  for (const answer of Object.keys(pairs)) {
    for (const { char, difference } of lookAlikes(answer)) {
      assert.equal(JSON.stringify(difference), JSON.stringify(differenceOf(strokeData(answer), strokeData(char))), char + answer);
      if (gradeHandwriting(written(char), strokeData(answer)).correct) assert.equal(wroteOther(written(char), strokeData(answer), strokeData(char), difference), true, `${char} → ${answer}`);
    }
  }
});

test('照答案的样子写，真的多写一笔、少写一笔，也认得出来', async () => {
  assert.equal((await grade([...written('休'), written('体')[6]], '休')).wrote, '体');
  assert.equal((await grade(written('体', 6), '体')).wrote, '休');
  // 体漏了最后那一横，才是休；漏的是别的笔画，不说写成了休
  assert.deepEqual([0, 1, 2, 3, 4, 5, 6].map(i => called(written('体', i), '体')), [undefined, undefined, undefined, undefined, undefined, undefined, '休']);
});

test('误碰一个点：早、思、看不会变成旱、息、着；名单里的每个字，碰在哪里都不会', () => {
  for (const [char, x, y] of [['早', 500, 20], ['思', 500, 5], ['看', 500, 5]]) {
    assert.equal(gradeHandwriting([...written(char), [[x, y]]], strokeData(char)).correct, true, char);
    assert.equal(called([...written(char), [[x, y]]], char), undefined, char);
  }
  for (const char of Object.keys(pairs)) {
    for (let i = 0; i < 25; i += 1) {
      const at = [100 + 200 * (i % 5), 100 + 200 * Math.floor(i / 5)];
      assert.equal(called([...written(char), [at]], char), undefined, `${char} ${at}`);
      assert.equal(called([...written(char), [at, [at[0] + 30, at[1] + 10]]], char), undefined, `${char} ${at} 滑了一下`);
    }
  }
});

test('一笔中途抬了一下：客、答、考不会变成容、签、孝；名单里的每个字，在哪个拐弯抬笔都不会', () => {
  for (const [char, seed, stroke] of [['客', 1041, 4], ['答', 1041, 10], ['考', 1072, 5]]) {
    const strokes = vary(written(char), { ...LEVELS.normal, join: 0 }, random(seed));
    strokes[stroke].slice(1, -1).forEach((_, i) => assert.equal(called(lifted(strokes, stroke, i + 1), char), undefined, `${char} ${i + 1}`));
  }
  // 早写得扁一点、中间那一横抬了一下，两截各顶一横，原来说成旱（公开的手写样本里碰到的）
  const zao = [[[293, 160], [336, 393]], [[360, 160], [736, 143], [693, 410]], [[373, 293], [710, 280]], [[403, 443], [673, 416]], [[210, 653], [843, 600]], [[550, 460], [523, 873]]];
  zao[2] = resample(zao[2], 32);
  for (let k = 1; k < 31; k += 1) assert.equal(called(lifted(zao, 2, k), '早'), undefined, `早 ${k}`);
  for (const char of Object.keys(pairs)) {
    written(char).forEach((stroke, i) => stroke.slice(1, -1).forEach((_, k) => assert.equal(called(lifted(written(char), i, k + 1), char), undefined, `${char} 第 ${i + 1} 笔`)));
  }
});

test('一笔描了两遍：不会当成多了一笔', () => {
  for (const char of Object.keys(pairs)) {
    written(char).forEach((stroke, i) => {
      const [again] = vary([stroke], LEVELS.neat, random(i + 1));
      assert.equal(called([...written(char), again], char), undefined, `${char} 第 ${i + 1} 笔`);
    });
  }
});

test('相邻两笔连着写：不会当成漏了一笔', () => {
  // 着转一点、第二三笔连着写，原来说成看；间潦草、最后两笔连着写，原来说成问
  assert.equal(called(joined(turn(written('着'), 10.3, 1, 1), 1), '着'), undefined);
  for (const char of ['间', ...Object.keys(pairs)]) {
    written(char).slice(1).forEach((_, i) => {
      for (const degrees of [-12, 0, 12]) assert.equal(called(joined(turn(written(char), degrees, 1, 1), i), char), undefined, `${char} 第 ${i + 1}、${i + 2} 笔，转 ${degrees} 度`);
    });
  }
  const rand = random(3);
  for (let i = 0; i < 200; i += 1) assert.equal(called(vary(written('间'), LEVELS.sloppy, rand), '间'), undefined, `间，潦草第 ${i + 1} 遍`);
});

test('写法怪一点、字没有变：不会说成别的字', () => {
  const change = (char, edit) => { const strokes = written(char); edit(strokes); return called(strokes, char); };
  const moved = (stroke, dx, dy) => stroke.map(([x, y]) => [x + dx, y + dy]);
  // 答的横折写到转角抬了笔，写完底横再补完
  assert.equal(change('答', s => { const t = s[10]; s.splice(10, 1, t.slice(0, 3)); s.push(t.slice(2)); }), undefined);
  // 一横先描偏了，再在该在的地方补一遍
  for (const [char, at, dx, dy] of [['使', 5, 0, -48], ['许', 4, 0, 85], ['责', 2, -85, 0], ['问', 5, 0, -85]]) assert.equal(change(char, s => s.splice(at, 1, moved(s[at], dx, dy), s[at])), undefined, char);
  // 便：横折倒着写，接着写中横；傲：第三、五笔连着写，第四笔另写
  assert.equal(change('便', s => s.splice(4, 2, [...[...s[4]].reverse(), [438, 447], ...s[5]])), undefined);
  assert.equal(change('傲', s => s.splice(2, 3, [...s[2], ...s[4]], s[3])), undefined);
});

test('整个字写歪、拉宽、压扁：不会变成别的字', () => {
  // 成横着拉宽、转一点，原来说成戏
  const wide = written('成').map(stroke => stroke.map(([x, y]) => [x * 1.25 * Math.cos(0.2) - y * Math.sin(0.2), x * 1.25 * Math.sin(0.2) + y * Math.cos(0.2)]));
  assert.equal(gradeHandwriting(wide, strokeData('成')).correct, true);
  assert.equal(called(wide, '成'), undefined);
  for (const char of Object.keys(pairs)) {
    for (const degrees of [-12, -6, 0, 6, 12]) {
      for (const [w, t] of [[1, 1], [1.25, 1], [1, 1.25], [0.8, 1], [1, 0.8]]) assert.equal(called(turn(written(char), degrees, w, t), char), undefined, `${char} 转 ${degrees} 度，宽 ${w} 高 ${t}`);
    }
  }
});

test('写对的，一般、潦草的笔迹：不会变成别的字', () => {
  let right = 0;
  for (const char of Object.keys(pairs)) {
    const rand = random(char.codePointAt(0) + 5);
    for (const level of [LEVELS.neat, LEVELS.normal, LEVELS.sloppy]) {
      for (let i = 0; i < 3; i += 1) {
        const strokes = vary(written(char), level, rand);
        right += gradeHandwriting(strokes, strokeData(char)).correct;
        assert.equal(called(strokes, char), undefined, char);
      }
    }
  }
  assert.ok(right > 1300, String(right));
});

test('只差长短、位置的不比；写得介于两个字中间的算对', async () => {
  for (const [a, b] of ['千干', '已己', '士土', '末未', '人入', '八入']) assert.ok(!(pairs[a] ?? '').includes(b) && !(pairs[b] ?? '').includes(a), a + b);
  for (const [wrote, answer] of ['干千', '己已', '入人']) assert.equal((await grade(written(wrote), answer)).wrote, null, `${wrote} → ${answer}`);
  // 午、牛的笔画一一对应，差在中间那一竖出不出头：竖只出一点头，算午
  const [wu, niu] = ['午', '牛'].map(char => written(char).map(stroke => resample(stroke)));
  assert.equal(called(wu.map((stroke, i) => stroke.map(([x, y], k) => [(x + niu[i][k][0]) / 2, (y + niu[i][k][1]) / 2])), '午'), undefined);
});

test('形近字的笔画取不到、来得太慢：按写对算，不多等，也不说成第三个字', async () => {
  const missing = await grade(written('白'), '百', { missing: '白' });
  assert.deepEqual([missing.status, missing.correct, missing.wrote], ['graded', true, null]);
  const from = performance.now();
  const slow = await grade(written('白'), '百', { late: '白' });
  assert.deepEqual([slow.status, slow.correct, slow.wrote], ['graded', true, null]);
  assert.ok(performance.now() - from < 2000, '最多等一秒');
  // 份：写的是扮，扮到了、价没到
  assert.deepEqual(lookAlikes('份').map(({ char }) => char), ['扮', '价']);
  assert.equal((await grade(written('扮'), '份')).wrote, '扮');
  assert.equal((await grade(written('扮'), '份', { missing: '价' })).wrote, null);
});

test('笔画数据不完整：当没取到，下次重新取，不出错', async () => {
  for (const broken of [{}, null, { strokes: [], medians: [] }, { strokes: ['M'], medians: null }, { strokes: ['M'], medians: [[]] }, { strokes: ['M'], medians: [[['x', 1]]] }, { strokes: ['M'], medians: [[[1, 1]]] }, { strokes: [null], medians: [[[1, 1], [2, 2]]] }]) {
    const asked = [];
    const graded = await grade(written('百'), '百', { broken: { 白: broken }, asked, times: 2 });
    assert.deepEqual([graded.status, graded.correct, graded.wrote], ['graded', true, null], JSON.stringify(broken));
    assert.equal(asked.filter(char => char === '白').length, 2, '坏的不留着');
    assert.equal((await grade(written('百'), '百', { broken: { 百: broken } })).status, 'unavailable', '答案字的坏了就改打字');
  }
});

test('另一种也对的写法不算写错，更像它的也不算', async () => {
  assert.equal((await grade(written('白'), '百', { alsoCorrect: ['白'] })).correct, true);
  assert.equal((await grade(written('检'), '格', { alsoCorrect: ['检'] })).correct, true);
  assert.equal((await grade(written('牛'), '一', { alsoCorrect: ['午'] })).wrote, '牛', '没对上答案、对上了另一种写法的：和那种写法的形近字比');
});

test('要写的字：三、四级的只写字，意思写错了就是教错（「其次」的次不是「几次」）；题目给了读音的才写意思', async () => {
  const wrote = async (char, answer, pinyin) => (await grade(written(char), answer, { pinyin })).instead;
  assert.deepEqual((await wrote('她', '地')).answer, { char: '地' }, '不说 ground');
  assert.deepEqual((await wrote('白', '百')).answer, { char: '百' });
  assert.deepEqual((await wrote('白', '百')).wrote, { char: '白', pinyin: 'bái', meaning: 'white' });
  assert.deepEqual((await wrote('她', '地', 'de')).answer, { char: '地', pinyin: 'de', meaning: '(like -ly)' });
  assert.deepEqual((await wrote('她', '地', 'dì')).answer.meaning, 'ground');
  assert.equal((await wrote('她', '地', 'de')).wrote.meaning, 'she');
  for (const char of '地得行假着还觉乐长干几便应') assert.ok(!characters[char], char);
});

test('没打包的字：题目一出来就先取形近字的笔画，三、四级也取；取到的存在本机，以后断网也判得出来', async () => {
  const real = globalThis.fetch;
  const asked = [];
  mockBundle.hanzi = {};
  globalThis.fetch = async url => {
    const char = decodeURIComponent(/hanzi-data\/(.+)\.json/.exec(url)[1]);
    asked.push(char);
    return { ok: true, json: async () => strokeData(char) };
  };
  try {
    jest.resetModules();
    const { prefetchWriting } = require('../exercise/answers');
    prefetchWriting({ id: 'sentence-1-1', type: 'fill_word', question: '(  ) 息', options: [], correctAnswer: '休' });
    prefetchWriting({ id: 'sentence-1-2', type: 'fill_word', question: '师 (  )', options: ['父'], correctAnswer: '傅' });
    await new Promise(resolve => setTimeout(resolve, 20));
  } finally {
    globalThis.fetch = real;
  }
  assert.deepEqual(asked.slice(0, 2), ['休', '体']);
  assert.ok(asked.includes('父'), '另一种也对的写法也先取');
  assert.ok(mockDisk.has('hanziData:体'));
  const later = [];
  assert.equal((await grade(written('体'), '休', { stored: { 体: strokeData('体') }, asked: later })).wrote, '体');
  assert.deepEqual(later, []);
});

test('本机存着坏的笔画（旧版存下的）：重新取好的存上，不一直用坏的', async () => {
  for (const bad of ['{}', '{"strokes":["M"],"medians":[[]]}', '不是 JSON']) {
    const asked = [];
    assert.equal((await grade(written('白'), '百', { stored: { 白: bad }, asked })).wrote, '白', bad);
    assert.deepEqual(asked, ['白']);
    assert.deepEqual(JSON.parse(mockDisk.get('hanziData:白')), strokeData('白'));
  }
  // 取回来的也是坏的：不存
  mockDisk.clear();
  assert.equal((await grade(written('白'), '百', { broken: { 白: {} } })).wrote, null);
  assert.equal(mockDisk.size, 0);
});

test('名单：笔画都打包了（断网也判得出来），拼音和意思对得上同音字表', () => {
  const used = new Set(Object.keys(pairs).flatMap(answer => [answer, ...lookAlikes(answer).map(({ char }) => char)]));
  const sounds = Object.values(homophones).flat();
  for (const char of used) assert.ok(strokeData(char), char);
  for (const [char, [pinyin, meaning]] of Object.entries(characters)) {
    assert.ok(used.has(char), char);
    assert.match(pinyin, /^[a-zāáǎàēéěèīíǐìōóǒòūúǔùüǘǚǜ]+$/, char);
    assert.ok(meaning && meaning.length <= 26 && meaning === meaning.trim(), `${char} ${meaning}`);
    const same = sounds.filter(row => row[0] === char && row[1] === pinyin);
    if (same.length > 0) assert.equal(meaning, same[0][2], char);
  }
  for (const answer of Object.keys(pairs)) {
    const alike = lookAlikes(answer).map(({ char }) => char);
    assert.ok(!alike.includes(answer) && new Set(alike).size === alike.length && alike.length < 10, answer);
  }
});
