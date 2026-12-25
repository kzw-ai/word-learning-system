// 混合复习：这一轮放哪几个词、几个词怎么轮着来（src/lib/reviewRound/plan.ts、order.ts）。
// 用法：node --test tests/unit/review_round_order.test.js
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { loader } = require('./load_ts');
const { seeded } = require('./review_round_env');

const load = loader();
const { splitRounds, pickNow, studyDay, today, dueAgainAt, wantsExtras } = load('src/lib/reviewRound/plan');
const { nextStudyDay } = load('src/lib/reviewTime');
const { arrange } = load('src/lib/reviewRound/order');

test('匀着分：最多 4 个一轮，各轮最多差 1，不剩一个单独做', () => {
  assert.deepEqual(splitRounds(5), [3, 2]);
  assert.deepEqual(splitRounds(9), [3, 3, 3]);
  assert.deepEqual(splitRounds(13), [4, 3, 3, 3]);
  assert.deepEqual(splitRounds(1), [1]);
  assert.deepEqual(splitRounds(0), []);
  for (let n = 1; n <= 300; n += 1) {
    const rounds = splitRounds(n);
    assert.equal(rounds.reduce((a, b) => a + b, 0), n);
    assert.equal(rounds.length, Math.ceil(n / 4));
    assert.ok(Math.max(...rounds) <= 4 && Math.max(...rounds) - Math.min(...rounds) <= 1, `${n}`);
    assert.ok(n === 1 || Math.min(...rounds) >= 2, `${n} 剩了一个单独做`);
    // 每做完一轮按剩下的重新分，和一开始就分好的一样
    let left = n;
    const taken = [];
    while (left > 0) {
      taken.push(pickNow(Array(left).fill(0)).length);
      left -= taken[taken.length - 1];
    }
    assert.deepEqual(taken, rounds, `${n}`);
  }
});

test('当天复习完 12 个词以前出新题；清早 4 点换天', () => {
  const at = (day, hour) => new Date(2026, 11, day, hour).getTime();
  const done = n => ({ day: '2026-12-25', done: Array.from({ length: n }, (_, i) => i + 1) });
  assert.equal(wantsExtras(today(null, at(25, 9))), true);
  assert.equal(wantsExtras(today(done(11), at(25, 9))), true);
  assert.equal(wantsExtras(today(done(12), at(25, 9))), false);
  assert.equal(wantsExtras(today(done(12), at(26, 1))), false, '过了零点还是同一天');
  assert.equal(wantsExtras(today(done(12), at(26, 9))), true);
});

test('第二天清早 4 点又到期；零点到 4 点做的，过 20 小时', () => {
  const at = (day, hour) => new Date(2026, 11, day, hour).getTime();
  assert.equal(dueAgainAt(at(25, 22)), at(26, 4));
  assert.equal(dueAgainAt(at(25, 4)), at(26, 4));
  assert.equal(dueAgainAt(at(25, 1)), at(25, 21), '凌晨一点做的，当天夜里再来就到了');
});

test('改夏令时、冬令时的那一天，也是当地的钟走到 4 点才换天', () => {
  const zone = process.env.TZ;
  process.env.TZ = 'America/New_York';
  try {
    const day = (...at) => studyDay(new Date(2026, ...at).getTime());
    const next = (...at) => nextStudyDay(new Date(2026, ...at)).getTime();
    // 3 月 8 日两点直接跳到三点，11 月 1 日一点到两点走两遍
    assert.deepEqual([day(2, 8, 3, 59), day(2, 8, 4, 0), day(2, 8, 4, 30)], ['2026-03-07', '2026-03-08', '2026-03-08']);
    assert.deepEqual([day(10, 1, 3, 30), day(10, 1, 3, 59), day(10, 1, 4, 0)], ['2026-10-31', '2026-10-31', '2026-11-01']);
    assert.equal(next(2, 8, 4, 30), new Date(2026, 2, 9, 4).getTime());
    assert.equal(next(10, 1, 3, 30), new Date(2026, 10, 1, 4).getTime());
  } finally {
    if (zone === undefined) delete process.env.TZ;
    else process.env.TZ = zone;
  }
});

const adjacent = (words, last) => words.filter((word, i) => word === (i ? words[i - 1] : last)).length;

/** 一段的所有排法 */
const orders = section => (section.length === 0 ? [[]]
  : [...new Set(section)].flatMap(word => {
    const rest = [...section];
    rest.splice(rest.indexOf(word), 1);
    return orders(rest).map(order => [word, ...order]);
  }));

/** 穷举所有排法里，同一个词连着出现最少几次。逐段接：只记每种结尾的最少次数 */
const fewest = (sections, last) => {
  let ends = new Map([[last, 0]]);
  sections.filter(section => section.length > 0).forEach(section => {
    const next = new Map();
    orders(section).forEach(order => ends.forEach((cost, prev) => {
      const total = cost + adjacent(order, prev);
      const end = order[order.length - 1];
      next.set(end, Math.min(next.get(end) ?? Infinity, total));
    }));
    ends = next;
  });
  return Math.min(...ends.values());
};

test('随机排很多次：段的先后不变、一道不多一道不少、连着的次数最少、同一个词的题先后不变', () => {
  const random = seeded(7);
  const pick = n => Math.floor(random() * n);
  let checked = 0;
  for (let round = 0; round < 1500; round += 1) {
    const words = 1 + pick(4);
    const sections = Array.from({ length: 1 + pick(4) }, () =>
      Array.from({ length: words }, (_, w) => Array(pick(3)).fill(w)).flat());
    if (sections.some(section => section.length > 6)) continue; // 穷举太慢
    const last = pick(3) ? null : pick(words);
    const items = sections.map((section, s) => section.map((word, i) => ({ word, s, i })));
    const out = arrange(items, item => item.word, last);
    const label = JSON.stringify({ sections, last, out: out.map(item => item.word) });
    assert.equal(out.length, items.flat().length, label);
    assert.equal(new Set(out).size, out.length, label);
    assert.ok(out.every((item, i) => i === 0 || item.s >= out[i - 1].s), `段的先后乱了 ${label}`);
    out.forEach((item, i) => out.slice(i + 1).forEach(later =>
      assert.ok(later.word !== item.word || later.s > item.s || later.i > item.i, `同一个词的题先后乱了 ${label}`)));
    assert.equal(adjacent(out.map(item => item.word), last), fewest(sections, last), `连着的次数不是最少 ${label}`);
    checked += 1;
  }
  assert.ok(checked > 800, `${checked}`);
});

test('几个词轮着来：题数一样多时，每一圈每个词正好一次', () => {
  const random = seeded(11);
  for (let round = 0; round < 500; round += 1) {
    const words = 2 + Math.floor(random() * 3);
    const each = Array.from({ length: 4 }, () => 1 + Math.floor(random() * 2));
    const out = arrange(each.map(n => Array.from({ length: words * n }, (_, i) => i % words)), item => item);
    for (let i = 0; i < out.length; i += words) assert.equal(new Set(out.slice(i, i + words)).size, words, `${out}`);
    assert.equal(adjacent(out, null), 0, `${out}`);
  }
});

test('只有一个词时照常排，不会卡住', () => {
  assert.deepEqual(arrange([[1], [1, 1], [1]], item => item), [1, 1, 1, 1]);
  assert.deepEqual(arrange([], item => item), []);
  assert.deepEqual(arrange([[], []], item => item), []);
});

test('四个词的题全错、一起重考（24 道一段）也排得快', () => {
  const start = performance.now();
  const out = arrange([Array.from({ length: 24 }, (_, i) => i % 4)], item => item, 3);
  assert.equal(adjacent(out, 3), 0);
  assert.ok(performance.now() - start < 500);
});
