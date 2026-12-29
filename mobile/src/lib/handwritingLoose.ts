// 网页版 src/lib/handwritingLoose.ts 的移植，改动两边要一起改
// 写对了、只是比例和标准的不一样：三横写得一样长、整个字写得高或扁、哪一笔长一点偏一点。照原样比（handwriting.ts）离标准差得多，
// 判成了错的。真人写的「女、心、小、八、必」有两成是这样（公开的手写样本 Tomoe，2026-12-29 量）。
// 笔画数对得上的才用这里：先把标准的字整个转一点、横竖各自伸缩，贴到写的字上，再一笔一笔看形状、位置、长短像不像。
// 比照原样比宽得多，写成别的字也可能像，所以还要和容易混的字（closeCharacters.json）比，答案最像才算对。
// 数字是量出来的，见网页版 tests/handwriting/eval_loose.js
import { normalise, resample, targetStrokes, type CharacterData, type Point, type Stroke } from '@/lib/handwriting';

const POINTS = 16;
/** 整个字最多转几度，横竖最多各伸缩几倍 */
const TURN = 15;
const STRETCH = 1.8;
/** 一笔的形状（长短、位置拉齐以后再比）最多差多少，长的笔画、弯钩可以差得多一点。以外框边长为 1，下同 */
const shapeLimit = (length: number) => Math.min(0.15, 0.03 + 0.12 * length);
/** 所有笔画的形状、位置平均最多差多少。三画以内的放宽一点：「八」写成两条直线，两笔都差一点，没有别的笔画来摊平 */
const MEAN_SHAPE = 0.06;
const MEAN_PLACE = 0.09;
const FEW = 3;
const MEAN_SHAPE_FEW = 0.07;
const MEAN_PLACE_FEW = 0.1;
/** 一笔最多偏出去多远 */
const PLACE = 0.18;
/** 一笔最多长几倍、短几倍；比形状时最多把长短拉齐这么多倍 */
const LENGTH = 2.6;
const EVEN_OUT = 1.8;
/** 标准的点（比 DOT 短），写的时候只点了一下（不到 TAP）：只看位置，不比长短和形状 */
const DOT = 0.4;
const TAP = 0.06;
/** 别的字要比答案至少差这么多，才说写的是答案 */
const CLEARLY = 0.008;

const dist = (a: Point, b: Point) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const mean = (values: number[]) => values.reduce((sum, v) => sum + v, 0) / values.length;
const lengthOf = (stroke: Stroke) => stroke.slice(1).reduce((sum, p, i) => sum + dist(stroke[i], p), 0);
const middleOf = (stroke: Stroke): Point => [mean(stroke.map(p => p[0])), mean(stroke.map(p => p[1]))];

/** 写的一笔，正着、倒着各一份 */
interface Ink {
  along: Stroke;
  back: Stroke;
}
/** 离标准的一笔平均差多远，正着、倒着取近的 */
const gapOf = ({ along, back }: Ink, model: Stroke): { gap: number; stroke: Stroke } => {
  let [forward, backward] = [0, 0];
  for (let i = 0; i < POINTS; i += 1) {
    forward += dist(along[i], model[i]);
    backward += dist(back[i], model[i]);
  }
  return forward <= backward ? { gap: forward / POINTS, stroke: along } : { gap: backward / POINTS, stroke: back };
};

/** 标准的几笔（from）整个转一点、横竖各自伸缩、平移，贴到写的几笔（to）上，返回怎么放 */
const layOver = (from: Stroke, to: Stroke): ((p: Point) => Point) => {
  const count = from.length;
  const [middleX, middleY] = middleOf(from);
  let [spreadX, spreadY] = [0, 0];
  for (const [x, y] of from) {
    spreadX += (x - middleX) ** 2;
    spreadY += (y - middleY) ** 2;
  }
  // 都在一条线上时伸缩算不准：往 1 靠一点
  const stretch = (both: number, own: number) => Math.min(STRETCH, Math.max(1 / STRETCH, (both / count + 0.004) / (own / count + 0.004)));
  let best: { place: (p: Point) => Point; gap: number } | null = null;
  for (let degrees = -TURN; degrees <= TURN; degrees += 5) {
    const [cos, sin] = [Math.cos((degrees * Math.PI) / 180), Math.sin((degrees * Math.PI) / 180)];
    let [toX, toY, bothX, bothY] = [0, 0, 0, 0];
    for (let i = 0; i < count; i += 1) {
      const [x, y] = [to[i][0] * cos + to[i][1] * sin, to[i][1] * cos - to[i][0] * sin];
      toX += x / count;
      toY += y / count;
      bothX += (from[i][0] - middleX) * x;
      bothY += (from[i][1] - middleY) * y;
    }
    const [kx, ky] = [stretch(bothX, spreadX), stretch(bothY, spreadY)];
    const place = ([px, py]: Point): Point => {
      const [x, y] = [toX + kx * (px - middleX), toY + ky * (py - middleY)];
      return [x * cos - y * sin, x * sin + y * cos];
    };
    let gap = 0;
    for (let i = 0; i < count; i += 1) gap += dist(place(from[i]), to[i]);
    if (!best || gap < best.gap) best = { place, gap };
  }
  return best!.place;
};

/** 写的每一笔是标准的哪一笔：离得最近的先配 */
const pairUp = (inks: Ink[], models: Stroke[]): number[] => {
  const found: number[] = [];
  const used = new Set<number>();
  inks.flatMap((ink, u) => models.map((model, m) => ({ u, m, gap: gapOf(ink, model).gap })))
    .sort((a, b) => a.gap - b.gap)
    .forEach(({ u, m }) => {
      if (found[u] !== undefined || used.has(m)) return;
      found[u] = m;
      used.add(m);
    });
  return found;
};

/** 写的字离一个字多远（cost，越小越像），像不像它（alike）；笔画数不一样时为 null */
export const compareLoosely = (drawn: Stroke[], data: CharacterData): { cost: number; alike: boolean } | null => {
  const written = drawn.filter(s => s.length > 0);
  const count = data.medians.length;
  if (written.length === 0 || written.length !== count) return null;
  const inks = normalise(written).map((s): Ink => {
    const along = resample(s, POINTS);
    return { along, back: [...along].reverse() };
  });
  const standard = normalise(targetStrokes(data)).map(s => resample(s, POINTS));
  let models = standard;
  let pairs = pairUp(inks, models);
  // 贴好以后哪一笔配哪一笔可能更清楚了：再配一次、再贴一次
  for (let round = 0; round < 3; round += 1) {
    const place = layOver(pairs.flatMap(m => standard[m]), inks.flatMap((ink, u) => gapOf(ink, models[pairs[u]]).stroke));
    models = standard.map(stroke => stroke.map(place));
    const again = pairUp(inks, models);
    if (again.every((m, u) => m === pairs[u])) break;
    pairs = again;
  }
  const each = inks.map((ink, u) => {
    const model = models[pairs[u]];
    const { stroke } = gapOf(ink, model);
    const [own, length] = [lengthOf(stroke) || 0.001, lengthOf(model) || 0.01];
    const [[fromX, fromY], [toX, toY]] = [middleOf(stroke), middleOf(model)];
    const away = dist([fromX, fromY], [toX, toY]);
    if (length < DOT && own < TAP) return { shape: 0, limit: 0, away, longer: 0 };
    // 长短、位置拉齐以后再比形状
    const k = Math.min(EVEN_OUT, Math.max(1 / EVEN_OUT, length / own));
    const shape = mean(stroke.map(([x, y], i) => dist([toX + (x - fromX) * k, toY + (y - fromY) * k], model[i])));
    return { shape, limit: shapeLimit(length), away, longer: Math.abs(Math.log(own / length)) };
  });
  const [shape, away] = [mean(each.map(e => e.shape)), mean(each.map(e => e.away))];
  return {
    cost: shape + 0.7 * away + 0.04 * mean(each.map(e => e.longer)),
    alike: shape <= (count <= FEW ? MEAN_SHAPE_FEW : MEAN_SHAPE) && away <= (count <= FEW ? MEAN_PLACE_FEW : MEAN_PLACE)
      && each.every(e => e.shape <= e.limit && e.away <= PLACE && e.longer <= Math.log(LENGTH)),
  };
};

/** 放宽了比，像不像这个字。不像的就不用再和别的字比了 */
export const looksLike = (drawn: Stroke[], data: CharacterData): boolean => compareLoosely(drawn, data)?.alike ?? false;

/** 写的是不是这个字：放宽了比也像，而且比 others（笔画数一样、容易和它混的字）都明显更像。离它多远，不是它时为 null */
export const gradeLoosely = (drawn: Stroke[], data: CharacterData, others: CharacterData[]): number | null => {
  const own = compareLoosely(drawn, data);
  if (!own?.alike) return null;
  return others.every(other => (compareLoosely(drawn, other)?.cost ?? Infinity) > own.cost + CLEARLY) ? own.cost : null;
};

/** 字的最下面有没有一横：「日」有，「月」没有，两边的竖伸到横的下面 */
export const closedBelow = (drawn: Stroke[]): boolean => {
  const all = drawn.flat();
  const [xs, ys] = [all.map(p => p[0]), all.map(p => p[1])];
  const [wide, top, bottom] = [Math.max(...xs) - Math.min(...xs), Math.min(...ys), Math.max(...ys)];
  return drawn.some(stroke => {
    const [[fromX, fromY], [toX, toY]] = [stroke[0], stroke[stroke.length - 1]];
    return Math.abs(toX - fromX) >= 0.5 * wide && Math.abs(toY - fromY) <= 0.35 * Math.abs(toX - fromX)
      && middleOf(stroke)[1] >= bottom - 0.18 * (bottom - top);
  });
};
