// 写字题：字写对了，只是一笔中途抬了一下，或者在字外面误碰了一个点，不算写错；写成别的字、多一笔少一笔、折笔拆成两笔的照旧判错
// （src/lib/handwriting.ts 的 mendings）。全部字、模拟笔迹的数字另见 tests/handwriting/eval_grading.js。
// 用法：node --test tests/unit/handwriting_mend.test.js
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { loader } = require('./load_ts');
const { LEVELS, lift, random, strokeData, vary } = require('../handwriting/simulate');

const { gradeHandwriting, resample, targetStrokes } = loader()('src/lib/handwriting');
const { wroteOther } = loader()('src/lib/handwritingLookAlike');
const { lookAlikes } = loader()('src/lib/exercise/lookAlikes');

/** 照标准笔画写一遍的笔迹，每一笔的点和手指写的一样密 */
const written = char => targetStrokes(strokeData(char)).map(stroke => resample(stroke, 40));
const grade = (strokes, answer) => gradeHandwriting(strokes, strokeData(answer));
const right = (strokes, answer) => grade(strokes, answer).correct;
/** 判对以后被说成写了哪个形近字 */
const called = (strokes, answer) => lookAlikes(answer).find(({ char, difference }) => wroteOther(strokes, strokeData(answer), strokeData(char), difference))?.char;
/** 字框 */
const boxOf = strokes => {
  const [xs, ys] = [0, 1].map(axis => strokes.flat().map(p => p[axis]));
  return { left: Math.min(...xs), top: Math.min(...ys), right: Math.max(...xs), bottom: Math.max(...ys) };
};
/** 短的那一笔（点）只用手指点了一下 */
const tapped = (char, i) => written(char).map((stroke, k) => (k === i ? [stroke[20]] : stroke));

test('一笔中途抬了一下：算对', () => {
  let [all, wrong] = [0, 0];
  for (const char of '一十人大木午百休杂候') {
    const strokes = written(char);
    strokes.forEach((_, i) => {
      assert.equal(right(lift(strokes, i, 0.5), char), true, `${char} 第 ${i + 1} 笔，写到一半`);
      for (let k = 0; k < 34; k += 1) {
        all += 1;
        wrong += right(lift(strokes, i, 0.1 + 0.8 * k / 33), char) ? 0 : 1;
      }
    });
  }
  // 紧挨着拐角、在标准笔画开头顿笔那一小段里抬的，方向接不上，仍判错；断开的一截短得只有一个点的也是
  assert.ok(wrong <= all * 0.02, `${all} 处里错了 ${wrong} 处`);
});

test('抬笔以后没有正好接上（隔开一点、退回一点、偏一点），抬了两处，也算对', () => {
  for (const char of '一十人大木') {
    const strokes = written(char);
    strokes.forEach((_, i) => {
      for (const [along, aside] of [[50, 0], [-50, 0], [0, 40], [0, -40], [40, 30]]) assert.equal(right(lift(strokes, i, 0.5, along, aside), char), true, `${char} 第 ${i + 1} 笔 ${along},${aside}`);
      assert.equal(right(lift(lift(strokes, i, 0.7), i, 0.4), char), true, `${char} 第 ${i + 1} 笔抬了两下`);
      if (i > 0) assert.equal(right(lift(lift(strokes, i, 0.5), i - 1, 0.5), char), true, `${char} 第 ${i}、${i + 1} 笔各抬了一下`);
    });
  }
  // 断开得太远、往旁边错开了，不是接着写的
  for (const [along, aside] of [[150, 0], [0, 70]]) assert.equal(right(lift(written('一'), 0, 0.4, along, aside), '一'), false);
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

test('形近字：写的是牛，抬了笔、误碰了，照样说得出是牛；写对的不会被说成别的字', () => {
  const niu = written('牛');
  const { right: far, bottom } = boxOf(niu);
  for (const strokes of [lift(niu, 3, 0.5), lift(niu, 0, 0.5), [...niu, [[far + 300, bottom + 80]]], [...lift(niu, 3, 0.4), [[far + 300, bottom + 80]]]]) {
    assert.equal(right(strokes, '午'), true, '只看笔画');
    assert.equal(called(strokes, '午'), '牛');
  }
  // 白比百少一横：去掉误碰的点以后还是少一笔，判错
  const bai = written('白');
  const edge = boxOf(bai);
  assert.equal(right([...bai, [[edge.right + 250, edge.bottom + 100]]], '百'), false);
});

test('照原样就判对的：结果和不补的时候一样', () => {
  for (const char of '一十大午口百休杂候谢') {
    const rand = random(char.codePointAt(0));
    for (let i = 0; i < 20; i += 1) {
      const strokes = vary(written(char).map(stroke => resample(stroke, 6)), LEVELS.normal, rand);
      const result = grade(strokes, char);
      if (result.correct && !result.mended) assert.deepEqual(Object.keys(result), ['correct', 'expected', 'matched', 'extra', 'meanCost']);
      if (result.mended) assert.ok(result.matched === result.expected && result.extra === 0, char);
    }
  }
  assert.equal(right([], '一'), false);
  assert.equal(right([[], [[3, 3]]], '一'), false, '只点了一下');
});
