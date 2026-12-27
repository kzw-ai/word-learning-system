// 写字题：字写对了，只是一笔中途抬了一下，或者在字外面误碰了一个点，不算写错；写成别的字、多一笔少一笔、折笔拆成两笔的照旧判错
// （src/lib/handwriting.ts 的 gradeMended）。全部字、模拟笔迹的数字另见 tests/handwriting/eval_grading.js。
// 网页版 tests/unit/handwriting_mend.test.js 的移植，改动两边要一起改。没打包进 App 的几个字，笔画在 __fixtures__/mendStrokes.json
/* global jest, test */
const assert = require('node:assert/strict');
jest.mock('../strokeData', () => {
  const extra = require('../__fixtures__/mendStrokes.json');
  const { bundledHanzi } = require('../hanziIndex');
  return { loadCharacterData: async char => bundledHanzi[char] ?? extra[char] };
});
const extra = require('../__fixtures__/mendStrokes.json');
const { LEVELS, lift, random, vary } = require('../__fixtures__/simulate');
const { gradeWritten } = require('../exercise/answers');
const { gradeAsWritten, gradeHandwriting, resample, targetStrokes } = require('../handwriting');
const { bundledHanzi } = require('../hanziIndex');

const strokeData = char => bundledHanzi[char] ?? extra[char];

/** 照标准笔画写一遍的笔迹，每一笔的点和手指写的一样密 */
const written = char => targetStrokes(strokeData(char)).map(stroke => resample(stroke, 40));
const grade = (strokes, answer) => gradeHandwriting(strokes, strokeData(answer));
const right = (strokes, answer) => grade(strokes, answer).correct;
/** 整个判一次（答题页、复习页用的）：对不对、当成写了哪个字、说成写了哪个别的字、用了多少毫秒 */
const judged = async (strokes, answer, alsoCorrect = []) => {
  await gradeWritten(strokes, answer, alsoCorrect, () => true);
  const from = process.cpuUsage();
  const { result, writtenAs, instead } = await gradeWritten(strokes, answer, alsoCorrect, () => true);
  return { correct: result.correct, writtenAs, wrote: instead?.wrote.char ?? null, ms: process.cpuUsage(from).user / 1000 };
};
/** 照原来的点，和每一笔重新取成 40 个点（手指写的一样密）：两种都要一样 */
const both = strokes => [strokes, strokes.map(stroke => resample(stroke, 40))];
/** 字框 */
const boxOf = strokes => {
  const [xs, ys] = [0, 1].map(axis => strokes.flat().map(p => p[axis]));
  return { left: Math.min(...xs), top: Math.min(...ys), right: Math.max(...xs), bottom: Math.max(...ys) };
};
/** 短的那一笔（点）只用手指点了一下 */
const tapped = (char, i) => written(char).map((stroke, k) => (k === i ? [stroke[20]] : stroke));

test('一笔中途抬了一下：算对', () => {
  let [all, wrong] = [0, 0];
  for (const char of '一十人大木午休候') {
    const strokes = written(char);
    strokes.forEach((_, i) => {
      assert.equal(right(lift(strokes, i, 0.5), char), true, `${char} 第 ${i + 1} 笔，写到一半`);
      for (let k = 0; k < 34; k += 1) {
        all += 1;
        wrong += right(lift(strokes, i, 0.15 + 0.7 * k / 33), char) ? 0 : 1;
      }
    });
  }
  // 离拐角近、在标准笔画开头顿笔那一小段旁边抬的，方向接不上，仍判错
  assert.ok(wrong <= all * 0.03, `${all} 处里错了 ${wrong} 处`);
});

test('抬笔以后没有正好接上（隔开一点、退回一点、偏一点），抬了两处，也算对', () => {
  for (const char of '一十人大木') {
    const strokes = written(char);
    strokes.forEach((_, i) => {
      for (const [along, aside] of [[50, 0], [-50, 0], [0, 40], [0, -40], [40, 30]]) assert.equal(right(lift(strokes, i, 0.5, along, aside), char), true, `${char} 第 ${i + 1} 笔 ${along},${aside}`);
      if (i > 0) assert.equal(right(lift(lift(strokes, i, 0.5), i - 1, 0.5), char), true, `${char} 第 ${i}、${i + 1} 笔各抬了一下`);
    });
  }
  for (const [char, i] of [['一', 0], ['十', 0], ['十', 1], ['木', 0], ['木', 1]]) assert.equal(right(lift(lift(written(char), i, 0.7), i, 0.4), char), true, `${char} 第 ${i + 1} 笔抬了两下`);
  // 断开得太远，不是接着写的
  for (const [along, aside] of [[150, 0], [0, 90]]) assert.equal(right(lift(written('一'), 0, 0.4, along, aside), '一'), false);
});

test('抬了两下，中间那截很短、有点歪：接上后面的才看得出方向。正着写、倒着写结果一样', () => {
  const pieces = [[[0, 0], [45, 0]], [[45, 0], [49.5, 2.6]], [[49.5, 2.6], [100, 10]]];
  for (const strokes of [...both(pieces), ...both([...pieces].reverse().map(piece => [...piece].reverse()))]) assert.equal(right(strokes, '一'), true);
});

test('判得一不一样，不看点记得疏还是密', () => {
  const [sparse, dense] = [[[50, 0], [50, 7], [100, 7]], [[50, 0], [50, 7], [54, 7], [100, 7]]].map(second => right([[[0, 0], [50, 0]], second], '一'));
  assert.equal(sparse, dense);
  const rand = random(9);
  for (const char of '一十大口午') {
    for (let i = 0; i < 40; i += 1) {
      const strokes = lift(vary(targetStrokes(strokeData(char)), { ...LEVELS.normal, join: 0 }, rand), 0, 0.3 + 0.4 * rand(), 30 * rand(), 30 * rand());
      const more = strokes.map(stroke => stroke.flatMap((p, k) => (k === 0 ? [p] : [0.25, 0.5, 0.75, 1].map(t => [stroke[k - 1][0] + (p[0] - stroke[k - 1][0]) * t, stroke[k - 1][1] + (p[1] - stroke[k - 1][1]) * t]))));
      assert.equal(right(more, char), right(strokes, char), `${char} ${i}`);
    }
  }
});

test('多写的一撇正好接在竖的头上（白写成日、自写成目）：不能接成一竖', async () => {
  const bai = [[[30, 0], [15, 20]], [[10, 20], [10, 100]], [[10, 20], [65, 20], [65, 100]], [[10, 60], [55, 60]], [[10, 100], [65, 100]]];
  for (const strokes of both(bai)) {
    assert.equal((await judged(strokes, '日')).correct, false);
    assert.equal((await judged(strokes, '白')).correct, true, '写的就是白');
  }
  // 撇斜 32 到 60 度、长一点短一点都一样
  for (const [answer, bars] of [['日', [55]], ['目', [45, 72]]]) {
    for (const degrees of [32, 37, 45, 60]) {
      for (const long of [15, 25, 35]) {
        const [sin, cos] = [Math.sin(degrees * Math.PI / 180), Math.cos(degrees * Math.PI / 180)];
        const strokes = [[[12 + long * sin, 20 - long * cos], [12, 20]], [[10, 22], [10, 100]], [[10, 20], [60, 20], [60, 100]], ...bars.map(y => [[10, y], [60, y]]), [[10, 100], [60, 100]]];
        for (const each of both(strokes)) assert.equal(right(each, answer), false, `${answer} 上面多一撇，斜 ${degrees} 度，长 ${long}`);
      }
    }
  }
});

test('折笔拆成两笔写（口写成四笔）：不接，照旧判错', () => {
  /** 第 i 笔在拐得最厉害的地方断成两笔 */
  const split = (char, i) => {
    const strokes = written(char);
    const stroke = strokes[i];
    const turn = stroke.map((p, k) => {
      if (k < 5 || k > 34) return 2;
      const [a, b] = [[p[0] - stroke[k - 4][0], p[1] - stroke[k - 4][1]], [stroke[k + 4][0] - p[0], stroke[k + 4][1] - p[1]]];
      return (a[0] * b[0] + a[1] * b[1]) / (Math.hypot(...a) * Math.hypot(...b));
    });
    const corner = turn.indexOf(Math.min(...turn));
    return [...strokes.slice(0, i), stroke.slice(0, corner + 1), stroke.slice(corner), ...strokes.slice(i + 1)];
  };
  for (const [char, i] of [['口', 1], ['日', 1], ['中', 1], ['五', 2], ['山', 1], ['又', 0], ['巴', 0], ['力', 0]]) {
    const strokes = split(char, i);
    assert.equal(strokes.length, written(char).length + 1);
    assert.equal(right(strokes, char), false, char);
  }
  // 第二截起笔先往右下带一点（顿笔），再往下写。几乎平着、又比较长的不算：和横写到拐弯前抬了一下是一个样子
  for (const strokes of both([[[0, 0], [15, 75]], [[10, 0], [100, 0]], [[100, 0], [107, 6], [88, 70]], [[15, 75], [90, 70]]])) assert.equal(right(strokes, '口'), false);
  for (const [char, i] of [['口', 1], ['日', 1], ['中', 1], ['五', 2], ['巴', 0]]) {
    for (const long of [15, 30, 50]) {
      for (const degrees of [30, 45, 60]) {
        const strokes = split(char, i);
        const press = [long * Math.cos(degrees * Math.PI / 180), long * Math.sin(degrees * Math.PI / 180)];
        const [x, y] = strokes[i + 1][0];
        const starts = [...strokes.slice(0, i), strokes[i].map(([a, b]) => [a - press[0], b - press[1]]), [[x - press[0], y - press[1]], ...strokes[i + 1]], ...strokes.slice(i + 2)];
        assert.equal(right(starts, char), false, `${char} 顿笔长 ${long}、${degrees} 度`);
      }
    }
  }
});

test('字外面误碰了一个点（左边、右边、下面）：算对，抬了笔又误碰也算对', () => {
  for (const char of '午一十大木百候') {
    const strokes = written(char);
    const { left, top, right: far, bottom } = boxOf(strokes);
    const size = Math.max(far - left, bottom - top);
    for (const at of [[far + 0.3 * size, bottom + 0.1 * size], [far + 0.3 * size, top], [(left + far) / 2, bottom + 0.3 * size], [left - 0.3 * size, bottom - 0.2 * size]]) {
      for (const tap of [[at], [at, [at[0] + 0.02 * size, at[1] + 0.015 * size]]]) {
        assert.equal(right([...strokes, tap], char), true, `${char} ${at}`);
        assert.equal(right([tap, ...strokes], char), true, `${char} ${at}，先碰的`);
        assert.equal(right([...lift(strokes, 0, 0.5), tap], char), true, `${char} ${at}，又抬了笔`);
      }
    }
  }
});

test('误碰最多去掉一个点：几个点在一起是写的（杰下面的四点），短短一横也不是点', async () => {
  const mu = [[[5, 40], [95, 40]], [[50, 0], [50, 100]], [[50, 40], [0, 90]], [[50, 40], [100, 90]]];
  const jie = [...mu, [[10, 130]], [[40, 130]], [[65, 130]], [[95, 130]]];
  assert.equal((await judged(jie, '木')).correct, false);
  assert.equal((await judged(jie, '杰')).correct, true, '写的就是杰');
  assert.equal(right([...mu, [[40, 130]]], '木'), true, '误碰一个');
  for (const two of [[[40, 130], [65, 130]], [[-40, 50], [140, 50]]]) assert.equal(right([...mu, ...two.map(at => [at])], '木'), false, `两个 ${two}`);
  // 点有多大，和去掉它以后的字比：离得再远，一横的一成多长也不是点
  for (const y of [60, 200, 400]) assert.equal(right([[[20, 30], [70, 30]], [[20, y], [26, y]]], '一'), false, `${y}`);
});

test('真的点画，只用手指点了一下写出来的：不当成误碰', () => {
  for (const [wrote, i, answer] of [['太', 3, '大'], ['犬', 3, '大'], ['术', 4, '木'], ['玉', 4, '王'], ['主', 0, '王'], ['方', 0, '万'], ['叉', 2, '又'], ['凡', 2, '几'], ['寸', 2, '十'], ['丸', 2, '九'], ['刃', 2, '刀'], ['令', 4, '今'], ['永', 0, '水'], ['下', 2, '丁'], ['白', 0, '日'], ['户', 0, '尸'], ['广', 0, '厂']]) {
    // 点偏了也不行：四面各挪 100（字框的一成多）
    for (const [dx, dy] of [[0, 0], [100, 0], [-100, 0], [0, 100], [0, -100], [0, -60]]) {
      const strokes = tapped(wrote, i);
      strokes[i] = strokes[i].map(([x, y]) => [x + dx, y + dy]);
      assert.equal(right(strokes, answer), false, `${wrote} → ${answer} ${dx},${dy}`);
    }
    if ('太犬术玉主方叉凡寸令永'.includes(wrote)) assert.equal(right(tapped(wrote, i), wrote), true, `要写的就是${wrote}`);
  }
  // 点在字里面、上面，分不清是不是写的：照旧算多写一笔
  for (const at of [[512, 500], [512, -60]]) assert.equal(right([...written('大'), [at]], '大'), false);
});

test('写成别的字、多一笔、少一笔：照旧判错，抬了笔、误碰了也一样', () => {
  for (const [wrote, answer] of ['十一', '太大', '白日', '术木', '千十', '二一', '三二', '干十', '土十', '木大', '大人', '王土', '本木', '天大', '人一', '日口', '目日', '口日', '午干', '一二', '十土', '了子', '子了']) {
    const strokes = written(wrote);
    const { right: far, bottom } = boxOf(strokes);
    const tap = [[far + 300, bottom + 100]];
    assert.equal(right(strokes, answer), false, `${wrote} → ${answer}`);
    assert.equal(right([...strokes, tap], answer), false, `${wrote} → ${answer}，误碰`);
    strokes.forEach((_, i) => {
      for (const part of [0.2, 0.35, 0.5, 0.65, 0.8]) {
        assert.equal(right(lift(strokes, i, part), answer), false, `${wrote} → ${answer}，第 ${i + 1} 笔抬了一下`);
        assert.equal(right([...lift(strokes, i, part), tap], answer), false, `${wrote} → ${answer}，抬了笔又误碰`);
      }
    });
  }
  // 义的点和撇离得近，方向也差不多，写得一般时偶尔接得上；往旁边错开的不接（不管错开的话，300 遍里有 30 遍上下当成认）
  for (const [wrote, answer] of ['议认', '仪仅']) {
    const rand = random(5);
    let through = 0;
    for (let i = 0; i < 300; i += 1) through += right(vary(targetStrokes(strokeData(wrote)), { ...LEVELS.normal, join: 0 }, rand), answer) ? 1 : 0;
    assert.ok(through <= 15, `${wrote} → ${answer} ${through}`);
  }
  for (const char of '一十人大口日木水午') {
    const strokes = written(char);
    const { left, top, right: far, bottom } = boxOf(strokes);
    strokes.forEach((_, i) => { if (strokes.length > 1) assert.equal(right(strokes.filter((__, k) => k !== i), char), false, `${char} 少第 ${i + 1} 笔`); });
    // 在字的下面、右边多写一笔短的（字框的 15%），不是一个点
    const size = Math.max(far - left, bottom - top);
    for (const [x, y] of [[(left + far) / 2, bottom + 0.3 * size], [far + 0.3 * size, top + 0.5 * size]]) assert.equal(right([...strokes, [[x, y], [x + 0.1 * size, y + 0.11 * size]]], char), false, `${char} 多一笔`);
  }
});

test('形近字：写的是牛，抬了笔、误碰了，照样说得出是牛', async () => {
  const niu = written('牛');
  const { right: far, bottom } = boxOf(niu);
  for (const strokes of [lift(niu, 3, 0.5), lift(niu, 0, 0.6), [...niu, [[far + 300, bottom + 80]]], [...lift(niu, 3, 0.4), [[far + 300, bottom + 80]]]]) {
    assert.equal(right(strokes, '午'), true, '只看笔画');
    const { correct, wrote } = await judged(strokes, '午');
    assert.deepEqual([correct, wrote], [false, '牛']);
  }
  // 白比百少一横：去掉误碰的点以后还是少一笔，判错
  const bai = written('白');
  const edge = boxOf(bai);
  assert.equal(right([...bai, [[edge.right + 250, edge.bottom + 100]]], '百'), false);
});

test('有另一种也对的写法：几种写法都照原样比过，才轮到补；照原样就对的不能变成别的字', async () => {
  // 照原样是「年」（少一笔，六画容一处）；竖抬了一下，接起来像「午」，再看又像「牛」
  const strokes = [[[32, 20], [34, 27], [21, 45]], [[34, 34], [74, 29]], [[12, 59], [92, 52]], [[52, 7], [52, 35]], [[52, 35], [52, 96]]];
  for (const each of both(strokes)) {
    for (const [answer, also] of [['午', '年'], ['年', '午']]) {
      const { correct, writtenAs } = await judged(each, answer, [also]);
      assert.deepEqual([correct, writtenAs], [true, '年'], answer);
    }
  }
  const { correct, writtenAs } = await judged(lift(written('父'), 3, 0.5), '傅', ['父']);
  assert.deepEqual([correct, writtenAs], [true, '父'], '抬了笔的另一种写法也算对');
});

test('很多短线首尾相接：不一处一处试下去，马上有结果', async () => {
  for (const [answer, n] of [['谢', 12], ['器', 16], ['警', 19], ['鑫', 24], ['鑫', 60]]) {
    const strokes = Array.from({ length: n }, (_, i) => [[5 * i, 0], [5 * i + 5, 0]]);
    const runs = [await judged(strokes, answer), await judged(strokes, answer), await judged(strokes, answer)];
    assert.equal(runs[0].correct, false);
    const ms = Math.min(...runs.map(run => run.ms));
    assert.ok(ms < 50, `${answer} ${n} 笔用了 ${ms} 毫秒`);
  }
});

test('照原样就判对的：结果和不补的时候一样', () => {
  for (const char of '一十大午口百休杂候谢') {
    const rand = random(char.codePointAt(0));
    for (let i = 0; i < 20; i += 1) {
      const strokes = vary(written(char).map(stroke => resample(stroke, 6)), LEVELS.normal, rand);
      const result = grade(strokes, char);
      const plain = gradeAsWritten(strokes, strokeData(char));
      if (plain.correct || !result.mended) assert.deepEqual(result, plain);
      if (result.mended) assert.ok(result.matched === result.expected && result.extra === 0, char);
    }
  }
  assert.equal(right([], '一'), false);
  assert.equal(right([[], [[3, 3]]], '一'), false, '只点了一下');
});
