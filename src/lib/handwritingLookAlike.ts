// 判对的笔迹，其实是不是写成了形近的另一个字（百写成白、午写成牛）。只看两个字真正不一样的那一笔（几笔）：
// 纸上得有那一笔（或者确实没有）才算，别的笔画都要和答案对得上。拿不准的一律算写对。
// 误碰一个点、折笔中途抬了一下、两笔连着写、整个字写歪写扁，都不能算成另一个字（tests/unit/look_alikes.test.js、
// tests/handwriting/eval_grading.js）。纯函数，不碰浏览器，App 原样移植
import { gradeHandwriting, judgeMatches, matchStrokes, normalise, resample, strokeFit, targetStrokes, type CharacterData, type Point, type Stroke, type StrokeMatch } from '@/src/lib/handwriting';

/**
 * 另一个字和答案差在哪，由 scripts/build_look_alikes.js 算好（笔画从 0 数）：
 * more 它多一笔，是它的第几笔；fewer 它少一笔，是答案的第几笔；changed 笔画一样多，不一样的是它的哪几笔
 */
export type Difference = { kind: 'more' | 'fewer'; at: number } | { kind: 'changed'; at: number[] };

const POINTS = 16;
/** 判据的松紧，以外框边长为 1。取值用压力测试和模拟笔迹量出来的，见 scripts/build_look_alikes.js、tests/handwriting/eval_grading.js */
export interface Limits {
  /** 多出来的一笔离它该在的地方最多这么远 */
  place: number;
  /** 缺的一笔：没有着落的笔迹不到它的这么长 */
  loose: number;
  /** 缺的一笔：两笔连着写，要比只写了一笔差这么多才算没有连写 */
  join: number;
  /** 多一笔的：当成多了别的一笔，最多贴合这么多还算数 */
  tie: number;
  /** 笔画一样多：不一样的几笔，离另一个字至少近这么多，并且不到离答案的几成 */
  closer: number;
  ratio: number;
}
const LIMITS: Limits = { place: 0.08, loose: 0.5, join: 0.015, tie: 0.008, closer: 0.05, ratio: 0.5 };
/** 接着上一笔的末尾起笔，中间断开不到这么远：同一笔中途抬了一下 */
const TOUCHING = 0.12;
/** 比这还短的，分不清是写的一笔还是滑了一下 */
const SHORT = 0.13;
/** 两个字的标准写法叠在一起，同一笔最多差这么远 */
const SAME = 0.12;
/** 笔迹和另一个字平均差这么远以内，才说是写了它：再远可能是第三个字 */
const FITS = 0.07;
/** 离标准的笔画这么近，算是它的笔迹 */
const NEAR = 0.08;

/** 和别的一笔平行、离得这么近，算同一笔描了两遍（描偏了再补一遍的也是） */
const RETRACED = 0.11;

/** 两笔方向差在 30 度以内算同一个方向 */
const PARALLEL = Math.cos(Math.PI / 6);

const dist = (a: Point, b: Point) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const mean = (values: number[]) => values.reduce((sum, v) => sum + v, 0) / values.length;
const lengthOf = (stroke: Stroke) => stroke.slice(1).reduce((sum, p, i) => sum + dist(stroke[i], p), 0);
const gapOf = (a: Stroke, b: Stroke) => mean(a.map((p, i) => dist(p, b[i])));
const without = <T>(items: T[], at: number) => items.filter((_, i) => i !== at);
/** 从 a 到 b、从 c 到 d 是不是同一个方向，倒着也算 */
const parallel = (a: Point, b: Point, c: Point, d: Point) =>
  Math.abs((b[0] - a[0]) * (d[0] - c[0]) + (b[1] - a[1]) * (d[1] - c[1])) >= PARALLEL * dist(a, b) * dist(c, d);

/** 标准的一笔（model）和写的一笔（ink），取一样多的点；倒着写的转成同一个方向 */
interface Pair {
  model: Stroke;
  ink: Stroke;
}
const pairOf = (standard: Stroke, drawn: Stroke): Pair => {
  const model = resample(standard, POINTS);
  const ink = resample(drawn, POINTS);
  const back = [...ink].reverse();
  return { model, ink: gapOf(ink, model) <= gapOf(back, model) ? ink : back };
};

type Place = (p: Point) => Point;
/** 标准的几笔放到写的笔迹上：小幅转动、横竖各自伸缩、平移，取最贴合的。返回怎么放，和放好以后平均差多少 */
const layOver = (pairs: Pair[]): { place: Place; gap: number } => {
  const from = pairs.flatMap(({ model }) => model);
  const to = pairs.flatMap(({ ink }) => ink);
  // 都在一条线上时伸缩算不准：往 1 靠一点
  const stretch = (a: number[], b: number[]) => {
    const [ma, mb] = [mean(a), mean(b)];
    const slope = (mean(a.map((v, i) => (v - ma) * (b[i] - mb))) + 0.004) / (mean(a.map(v => (v - ma) ** 2)) + 0.004);
    const k = Math.min(1.6, Math.max(0.6, slope));
    return (v: number) => mb + k * (v - ma);
  };
  let best: { place: Place; gap: number } | null = null;
  for (let degrees = -18; degrees <= 18; degrees += 3) {
    const cos = Math.cos((degrees * Math.PI) / 180);
    const sin = Math.sin((degrees * Math.PI) / 180);
    const x = stretch(from.map(p => p[0]), to.map(p => p[0] * cos + p[1] * sin));
    const y = stretch(from.map(p => p[1]), to.map(p => p[1] * cos - p[0] * sin));
    const place: Place = p => [x(p[0]) * cos - y(p[1]) * sin, x(p[0]) * sin + y(p[1]) * cos];
    const gap = mean(from.map((p, i) => dist(place(p), to[i])));
    if (!best || gap < best.gap) best = { place, gap };
  }
  return best!;
};

/** strokes 的每一笔是 standard 的哪一笔：离得最近的先配，两边都配完为止 */
const pairUp = (strokes: Stroke[], standard: Stroke[]): number[] => {
  const found: number[] = [];
  const used = new Set<number>();
  strokes.flatMap((stroke, s) => standard.map((model, m) => ({ s, m, cost: strokeFit(resample(stroke, POINTS), resample(model, POINTS)).mean })))
    .sort((a, b) => a.cost - b.cost)
    .forEach(({ s, m }) => {
      if (found[s] !== undefined || used.has(m)) return;
      found[s] = m;
      used.add(m);
    });
  return found;
};

/** 把两截接成一笔的几种接法（哪一头接哪一头，倒着写的也算），断开得太远的不算 */
const joinings = (a: Stroke, b: Stroke): Stroke[] => {
  const [ra, rb] = [[...a].reverse(), [...b].reverse()];
  return [[a, b], [a, rb], [ra, b], [ra, rb]].filter(([x, y]) => dist(x[x.length - 1], y[0]) <= TOUCHING).map(([x, y]) => [...x, ...y]);
};

/** 每一笔都配上了，也没有多的 */
const complete = (matches: StrokeMatch[], drawn: number, standard: number) => {
  const { correct, matched, extra } = judgeMatches(matches, standard, drawn);
  return correct && matched === standard && extra === 0;
};

/** 多出来的第 u 笔是认真写的一笔：长短、方向、位置都是 standard，不是误碰的点、上一笔没写完接着写的、同一笔描了两遍的 */
const realStroke = (drawn: Stroke[], u: number, standard: Stroke, limits: Limits): boolean => {
  const stroke = drawn[u];
  const ratio = lengthOf(stroke) / (lengthOf(standard) || 1);
  if (ratio < 0.6 || ratio > 1.7 || lengthOf(stroke) < SHORT) return false;
  const [before, after] = [drawn[u - 1], drawn[u + 1]];
  if (before && dist(before[before.length - 1], stroke[0]) <= TOUCHING) return false;
  if (after && dist(stroke[stroke.length - 1], after[0]) <= TOUCHING) return false;
  const { model, ink } = pairOf(standard, stroke);
  if (gapOf(model, ink) > limits.place || !parallel(ink[0], ink[POINTS - 1], model[0], model[POINTS - 1])) return false;
  const others = without(drawn, u).map(other => resample(other, 48));
  const again = ink.slice(1).filter((p, i) => others.some(other => other.slice(1).some((q, j) => dist(p, q) <= RETRACED && parallel(ink[i], p, other[j], q))));
  return again.length < 0.6 * (POINTS - 1);
};

/** strokes：判对了的笔迹；difference：other 和 answer 差在哪；limits：生成名单时用松一点的，留出余地 */
export const wroteOther = (strokes: Stroke[], answer: CharacterData, other: CharacterData, difference: Difference, limits: Limits = LIMITS): boolean => {
  // 接上抬过的笔、去掉误碰的点才判对的：补过的样子和原来的样子都比。牛的一竖抬了一下，补过才看得出是牛；去掉的那个点要是真写的，原来的样子才看得出
  const { mended } = gradeHandwriting(strokes, answer);
  if (mended && wroteOther(mended, answer, other, difference, limits)) return true;
  const drawn = normalise(strokes.filter(s => s.length > 0));
  const [mine, theirs] = [answer, other].map(data => normalise(targetStrokes(data)));
  const matches = matchStrokes(drawn, theirs);
  if (!complete(matches, drawn.length, theirs.length)) return false;

  // 写的笔迹按另一个字的笔画分开，连着写的几笔平分。一样的笔画（same）再各自找到答案里的那一笔
  const inks: Stroke[] = [];
  const single: number[] = [];
  matches.forEach(({ u, ids }) => {
    const whole = resample(ids.flatMap(i => theirs[i]), POINTS * ids.length);
    const points = resample(drawn[u], whole.length);
    const back = [...points].reverse();
    const ink = gapOf(points, whole) <= gapOf(back, whole) ? points : back;
    ids.forEach((i, k) => { inks[i] = ink.slice(k * POINTS, (k + 1) * POINTS); });
    if (ids.length === 1) single[ids[0]] = u;
  });
  const extra = difference.kind === 'more' ? difference.at : -1;
  const missing = difference.kind === 'fewer' ? difference.at : -1;
  const changed = difference.kind === 'changed' ? difference.at : [];
  if ([extra, ...changed].some(i => i >= 0 && single[i] === undefined)) return false;
  const same = theirs.map((_, i) => i).filter(i => i !== extra);
  const left = without(mine, missing);
  const asTheirs = same.map(i => pairOf(theirs[i], inks[i]));
  const counterpart = pairUp(same.map(i => theirs[i]), left);
  const asMine = counterpart.map((m, i) => pairOf(left[m], inks[same[i]]));
  // 有一笔短得不像它配上的那一笔（误碰的点顶了一横）：说不准
  if (asMine.some(({ model, ink }, i) => lengthOf(ink) < 0.4 * Math.min(lengthOf(model), lengthOf(asTheirs[i].model)))) return false;
  const onMine = layOver(asMine);
  const onTheirs = layOver(asTheirs);

  if (extra >= 0) {
    /** 这几笔正好就是答案时，平均差多少；不是答案为 Infinity */
    const asAnswer = (rest: Stroke[]): number => {
      const found = matchStrokes(normalise(rest), mine);
      return complete(found, rest.length, mine.length) ? judgeMatches(found, mine.length, rest.length).meanCost : Infinity;
    };
    const u = single[extra];
    const cost = asAnswer(without(drawn, u));
    if (cost === Infinity || !realStroke(drawn, u, theirs[extra].map(onTheirs.place), limits)) return false;
    // 多的得正好是这一笔：当成多了别的一笔更贴合（误碰的、描了两遍的），或者哪两截接成一笔就是答案（中途抬了笔，隔了一笔再补完的也是），都不算
    return !drawn.some((stroke, i) => (i !== u && asAnswer(without(drawn, i)) < cost - limits.tie)
      || drawn.slice(i + 1).some((next, k) => joinings(stroke, next).some(whole => asAnswer([...without(without(drawn, i + 1 + k), i), whole]) < Infinity)));
  }
  if (missing >= 0) {
    // 和答案配：一笔不缺、一笔不多，或者那一笔配上了、整个也比另一个字更贴合，都是没有漏
    const own = matchStrokes(drawn, mine);
    const cost = (found: StrokeMatch[], standard: Stroke[]) => judgeMatches(found, standard.length, drawn.length).meanCost;
    if (complete(own, drawn.length, mine.length) || (own.some(({ ids }) => ids.includes(missing)) && cost(own, mine) <= cost(matches, theirs))) return false;
    // 有一段笔迹没有着落：缺的那一笔可能和别的连着写了
    const loose = mean(asMine.map(({ model, ink }, i) => mean(ink.map(p => (
      [model.map(onMine.place), asTheirs[i].model.map(onTheirs.place)].every(laid => laid.every(q => dist(p, q) > NEAR)) ? 1 : 0))) * lengthOf(ink))) * asMine.length;
    // 哪一笔当成「它和缺的那一笔连着写」也说得通：没有缺
    const joined = matches.some(({ u, ids }) => {
      const order = ids.map(i => counterpart[i]).map(m => (m >= missing ? m + 1 : m)).sort((a, b) => a - b);
      const laid = (list: number[]) => list.flatMap(m => mine[m].map(onMine.place));
      const ink = resample(drawn[u], POINTS * 3);
      const fit = (whole: Stroke) => strokeFit(ink, resample(whole, POINTS * 3)).mean;
      const alone = laid(order);
      const only = fit(alone);
      const both = [...order, missing].sort((a, b) => a - b);
      if (both.every((m, i) => i === 0 || m === both[i - 1] + 1) && fit(laid(both)) <= only + limits.join) return true;
      // 连写不一定按笔顺：先写哪个、正着写还是倒着写都试。试得多，碰巧像的也多，要比只写了一笔明显更贴合才算
      const lost = laid([missing]);
      return [alone, [...alone].reverse()].some(a => [lost, [...lost].reverse()].some(b => [[...a, ...b], [...b, ...a]].some(whole => fit(whole) < only * 0.6)));
    });
    if (joined) return false;
    if (loose >= limits.loose * lengthOf(mine[missing].map(onMine.place))) return false;
    // 缺的得正好是这一笔：当成缺别的笔画，都没有当成缺它贴合
    return mine.every((_, i) => {
      if (i === missing) return true;
      const rest = without(mine, i);
      return layOver(pairUp(inks, rest).map((m, t) => pairOf(rest[m], inks[t]))).gap > onMine.gap;
    });
  }
  // 笔画一样多：两个字的标准写法各自尽量贴到笔迹上，不一样的那几笔还是明显更像另一个字
  const off = (pairs: Pair[], place: Place) => mean(changed.map(i => gapOf(pairs[i].model.map(place), pairs[i].ink)));
  const [toMine, toTheirs] = [off(asMine, onMine.place), off(asTheirs, onTheirs.place)];
  return onTheirs.gap < Math.min(onMine.gap, FITS) && toMine - toTheirs > limits.closer && toTheirs < toMine * limits.ratio;
};

/** 两个字的标准写法差在哪一笔（几笔），给生成名单用。差得不止这些（两笔以上、别的笔画也对不上）时为 null */
export const differenceOf = (answer: CharacterData, other: CharacterData): Difference | null => {
  const [mine, theirs] = [answer, other].map(data => normalise(targetStrokes(data)));
  const more = theirs.length - mine.length;
  if (more === 0) {
    const pairs = pairUp(theirs, mine).map((m, i) => pairOf(mine[m], theirs[i]));
    const { place } = layOver(pairs);
    const at = pairs.map(({ model, ink }, i) => ({ i, gap: gapOf(model.map(place), ink) })).filter(({ gap }) => gap > 0.05).map(({ i }) => i);
    return at.length > 0 ? { kind: 'changed', at } : null;
  }
  if (Math.abs(more) > 1) return null;
  const [long, short] = more === 1 ? [theirs, mine] : [mine, theirs];
  let best: { at: number; gap: number; worst: number } | null = null;
  for (let at = 0; at < long.length; at += 1) {
    const rest = without(long, at);
    if (!complete(matchStrokes(normalise(rest), short), rest.length, short.length)) continue;
    const pairs = pairUp(rest, short).map((m, i) => pairOf(short[m], rest[i]));
    const { place, gap } = layOver(pairs);
    if (!best || gap < best.gap) best = { at, gap, worst: Math.max(...pairs.map(({ model, ink }) => gapOf(model.map(place), ink))) };
  }
  // 别的笔画也得一笔一笔对得上，不然只是笔画多少差不多，不是形近
  if (!best || best.worst > SAME || lengthOf(long[best.at]) < SHORT) return null;
  return { kind: more === 1 ? 'more' : 'fewer', at: best.at };
};
