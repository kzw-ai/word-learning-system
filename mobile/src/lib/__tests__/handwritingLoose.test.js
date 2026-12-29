// 写字题：字写对了，只是比例和标准的不一样（三横一样长、写得高或扁、点只点了一下），不算写错；写成别的字、写错一笔的照旧判错
// （handwritingLoose.ts、exercise/closeCharacters.ts）。和网页版 tests/unit/handwriting_loose.test.js 量的是同一套规则，这里挑主要的，走 App 自己的 gradeWritten
/* global jest, test, expect, beforeAll */
jest.mock('@/lib/storage', () => ({ getLocal: async () => null, setLocal: async () => undefined }));
const { bundledHanzi } = require('../hanziIndex');
const { gradeHandwriting, targetStrokes } = require('../handwriting');
const { gradeWritten } = require('../exercise/answers');
const { closeCharacters } = require('../exercise/closeCharacters');
const { gradeLoosely } = require('../handwritingLoose');
const close = require('../exercise/closeCharacters.json');

const judge = async (strokes, answer, stay = () => true) => {
  const { status, result } = await gradeWritten(strokes, answer, [], stay);
  return status === 'graded' ? result.correct : status;
};
const across = (y, long, x = (1 - long) / 2) => [[x, y], [x + long / 2, y], [x + long, y]];
const down = [[0.5, 0], [0.5, 0.5], [0.5, 1]];
// 没打包的字要联网取：这里当成断网
beforeAll(() => { global.fetch = jest.fn(() => Promise.reject(new TypeError('Network request failed'))); });

test('三横写得一样长、二写得高：以前判错，现在算对', async () => {
  for (const tall of [0.4, 0.6, 0.8, 1]) {
    const three = [across(0, 1), across(tall / 2, 1), across(tall, 1)];
    expect(gradeHandwriting(three, bundledHanzi['三']).correct).toBe(false);
    expect(await judge(three, '三')).toBe(true);
  }
  for (const tall of [0.3, 0.5, 0.7, 0.8]) expect(await judge([across(0, 1), across(tall, 1)], '二')).toBe(true);
});

test('比例随意、看得出是什么字的：算对', async () => {
  const drawn = {
    女: [[[30, 0], [16, 44], [68, 100]], [[66, 20], [56, 62], [22, 96]], [[0, 26], [100, 24]]],
    八: [[[26, 10], [0, 90]], [[62, 14], [100, 94]]],
    月: [[[0, 0], [0, 100]], [[0, 0], [60, 0], [60, 100]], [[0, 33], [60, 33]], [[0, 62], [60, 62]]],
    心: [[[8, 50], [0, 80]], [[28, 20], [36, 75], [60, 92], [80, 90], [84, 70]], [[50, 25], [58, 45]], [[85, 30], [98, 50]]],
    小: [[[50, 0], [50, 100]], [[22, 50]], [[78, 50]]],
    火: [[[15, 25]], [[85, 25]], [[50, 0], [48, 30], [0, 68]], [[50, 28], [100, 68]]],
  };
  for (const [char, strokes] of Object.entries(drawn)) expect([char, await judge(strokes, char)]).toEqual([char, true]);
});

test('写错一笔、写成容易混的字：判错', async () => {
  expect(await judge([across(0, 1), across(0.4, 1), down], '三')).toBe(false);
  expect(await judge([across(0.5, 1), down], '二')).toBe(false);
  let pairs = 0;
  for (const [answer, chars] of Object.entries(close)) {
    if (!bundledHanzi[answer]) continue;
    for (const char of Array.from(chars).filter(item => bundledHanzi[item])) {
      pairs += 1;
      expect([char, answer, gradeLoosely(targetStrokes(bundledHanzi[char]), bundledHanzi[answer], [bundledHanzi[char]])]).toEqual([char, answer, null]);
    }
  }
  expect(pairs).toBeGreaterThan(500);
});

test('写错了、不像的：不去取别的字，不多等；等的时候离开了，结果作废', async () => {
  global.fetch.mockClear();
  expect(await judge([down, down, down], '三')).toBe(false);
  expect(global.fetch).not.toHaveBeenCalled();
  let asked = 0;
  expect(await judge([across(0, 1), across(0.4, 1), across(0.8, 1)], '三', () => (asked += 1) < 2)).toBe('stale');
  expect((await closeCharacters('三', [], [])).length).toBeGreaterThan(0);
});
