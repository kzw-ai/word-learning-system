// 写对了、只是比例和标准的不一样：三横写得一样长、整个字写得高或扁、哪一笔长一点偏一点。照原样比（handwriting.ts）离标准差得多，
// 判成了错的。真人写的「女、心、小、八、必」有两成是这样（公开的手写样本 Tomoe，2026-12-29 量）。
// 笔画数对得上的才用这里：先把标准的字整个转一点、横竖各自伸缩，贴到写的字上，再一笔一笔看形状、位置、长短像不像。
// 比照原样比宽得多，写成别的字也可能像，所以还要和容易混的字（closeCharacters.json）比，答案最像才算对。
// 纯函数，不碰浏览器，App 原样移植。数字是量出来的，见 tests/handwriting/eval_loose.js
import { normalise, resample, targetStrokes, type CharacterData, type Point, type Stroke } from '@/src/lib/handwriting';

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

/** 放宽了比，像不像这个字 */
const looksLike = (drawn: Stroke[], data: CharacterData): boolean => compareLoosely(drawn, data)?.alike ?? false;

/** 写的是不是这个字：放宽了比也像，而且比 others（笔画数一样、容易和它混的字）都明显更像。离它多远，不是它时为 null */
export const gradeLoosely = (drawn: Stroke[], data: CharacterData, others: CharacterData[]): number | null => {
  const own = compareLoosely(drawn, data);
  if (!own?.alike) return null;
  return others.every(other => (compareLoosely(drawn, other)?.cost ?? Infinity) > own.cost + CLEARLY) ? own.cost : null;
};

// 「月」和「人」另外看：手写里有很常见、和标准字形差得远的写法，照标准的比会认成别的字。
// 月：两边写直、最下面开着口，离标准的「月」远，离「日」反而近；
// 人：捺从撇的上半截起（两种高度），标准的快到中间才起，起得高就离它远，离「卜」反而近。
// 都按笔画数据的坐标，y 朝上
const form = (...medians: Stroke[]): CharacterData => ({ strokes: [], medians });
const OPEN_MOON = form([[200, 900], [200, -100]], [[200, 900], [800, 900], [800, -100]], [[200, 570], [800, 570]], [[200, 250], [800, 250]]);
const LEFT_FALL: Stroke = [[450, 800], [390, 600], [310, 400], [200, 220], [80, 50]];
const HIGH_PEOPLE = [
  form(LEFT_FALL, [[410, 720], [520, 530], [640, 360], [790, 200], [950, 50]]),
  form(LEFT_FALL, [[380, 650], [490, 480], [630, 320], [780, 180], [950, 50]]),
];
/** 「人」的捺最多比撇高出这么多（整个字的长边 1，下同）：撇的上端得是最高的，捺高出来的是「入」 */
const ABOVE = 0.02;
/** 「人」的捺起笔离撇最多这么远：没挨上也行，再远就是分开写的「八」 */
const APART = 0.07;
/**
 * 「日」「月」最下面开的口（字高 1）。「日」两边的竖常常伸出来一两成，中间有一段说不准，写的是哪个都按写对算：
 * 到 OPEN 不再因为像「日」就说它不是「月」，到 WIDE_OPEN 才说它不是「日」
 */
const OPEN = 0.25;
const WIDE_OPEN = 0.28;
/** 底下开着口的「月」还要比「日」像这么多，才说写的不是「日」：说不准的按写对算 */
const DOUBT = 0.02;
/** 封了口的「月」：写出来和「日」分不开，底下开着口时不拿它们比 */
const CLOSED = ['日', '曰'];

/** 点到一笔最近有多远 */
const distanceTo = ([x, y]: Point, stroke: Stroke): number => Math.min(...stroke.slice(1).map(([bx, by], i) => {
  const [ax, ay] = stroke[i];
  const size = (bx - ax) ** 2 + (by - ay) ** 2;
  const t = size > 0 ? Math.min(1, Math.max(0, ((x - ax) * (bx - ax) + (y - ay) * (by - ay)) / size)) : 0;
  return dist([x, y], [ax + (bx - ax) * t, ay + (by - ay) * t]);
}));

/** 两笔像不像捺起得高的「人」：撇的上端最高，捺从撇边上起 */
const isHighPerson = (drawn: Stroke[]): boolean => {
  const written = normalise(drawn.filter(s => s.length > 1));
  if (written.length !== 2) return false;
  const ends = written.map(stroke => [...stroke].sort((a, b) => a[1] - b[1])).map(sorted => ({ top: sorted[0], foot: sorted[sorted.length - 1] }));
  const left = ends[0].foot[0] <= ends[1].foot[0] ? 0 : 1;
  const start = ends[1 - left].top;
  return ends[left].top[1] - start[1] <= ABOVE && distanceTo(start, written[left]) <= APART;
};

/** 「日」「月」最下面的口开了多大（字高 1，两边取小的），底下那一横有没有往两边都跨出去。不是两竖两横、看不出来的为 null */
const mouthOf = (drawn: Stroke[]): { open: number; across: boolean } | null => {
  const written = drawn.filter(s => s.length > 1);
  if (written.length !== 4) return null;
  const all = written.flat();
  const [xs, ys] = [all.map(p => p[0]), all.map(p => p[1])];
  const [wide, tall] = [Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)];
  const height = (stroke: Stroke) => Math.max(...stroke.map(p => p[1])) - Math.min(...stroke.map(p => p[1]));
  const flat = written.filter(stroke => height(stroke) <= 0.3 * tall && Math.abs(stroke[stroke.length - 1][0] - stroke[0][0]) >= 0.3 * wide);
  const upright = written.filter(stroke => height(stroke) >= 0.6 * tall);
  if (flat.length !== 2 || upright.length !== 2) return null;
  const low = [...flat].sort((a, b) => middleOf(b)[1] - middleOf(a)[1])[0];
  const [from, to] = low[0][0] <= low[low.length - 1][0] ? [low[0], low[low.length - 1]] : [low[low.length - 1], low[0]];
  const [left, right] = middleOf(upright[0])[0] <= middleOf(upright[1])[0] ? upright : [upright[1], upright[0]];
  /** 竖在横的那个高度上在哪里 */
  const at = (stroke: Stroke, y: number) => resample(stroke, 48).filter(p => p[1] >= (Math.min(...ys) + y) / 2).reduce((near, p) => (Math.abs(p[1] - y) < Math.abs(near[1] - y) ? p : near))[0];
  const foot = (stroke: Stroke) => Math.max(...stroke.map(p => p[1]));
  return {
    open: Math.min(foot(left) - from[1], foot(right) - to[1]) / tall,
    across: from[0] < at(left, from[1]) - 0.03 * tall && to[0] > at(right, to[1]) + 0.03 * tall,
  };
};

/** 字的最下面有没有一横：「日」有，「月」没有，两边的竖伸到横的下面 */
const closedBelow = (drawn: Stroke[]): boolean => {
  const all = drawn.flat();
  const [xs, ys] = [all.map(p => p[0]), all.map(p => p[1])];
  const [wide, top, bottom] = [Math.max(...xs) - Math.min(...xs), Math.min(...ys), Math.max(...ys)];
  return drawn.some(stroke => {
    const [[fromX, fromY], [toX, toY]] = [stroke[0], stroke[stroke.length - 1]];
    return Math.abs(toX - fromX) >= 0.5 * wide && Math.abs(toY - fromY) <= 0.35 * Math.abs(toX - fromX)
      && middleOf(stroke)[1] >= bottom - 0.18 * (bottom - top);
  });
};

/**
 * 答案是「日」、判对了的：其实写的是「月」。底下的口真的开得大、底横没有跨出两边的竖，又明显更像两边写直的「月」才算，
 * 光看像哪个不够：中横写得高一点、底横长一点，封了口的「日」也会离「月」更近
 */
export const isOpenMoon = (drawn: Stroke[], sun: CharacterData): boolean => {
  const mouth = mouthOf(drawn);
  if (!mouth || mouth.open < WIDE_OPEN || mouth.across) return false;
  const [moon, own] = [compareLoosely(drawn, OPEN_MOON), compareLoosely(drawn, sun)];
  return moon !== null && own !== null && moon.alike && moon.cost + DOUBT < own.cost;
};

/** 答案 char 的另外几种写法。没有、写的明显不是它时是空的 */
export const otherForms = (char: string, drawn: Stroke[]): CharacterData[] => {
  if (char === '月') return closedBelow(drawn) ? [] : [OPEN_MOON];
  return char === '人' && isHighPerson(drawn) ? HIGH_PEOPLE : [];
};

/** 放宽了比，像不像答案 char（data 是它的笔画）。不像的就不用再和别的字比了 */
export const looksLikeAnswer = (drawn: Stroke[], char: string, data: CharacterData): boolean =>
  [data, ...otherForms(char, drawn)].some(item => looksLike(drawn, item));

/** 要拿来和答案比的一个字 */
export interface Rival {
  char: string;
  data: CharacterData;
}
/** 写的是不是答案 char：像标准的，或者像它的另一种写法，而且比 rivals 都明显更像。离它多远，不是它时为 null */
export const gradeAnswer = (drawn: Stroke[], char: string, data: CharacterData, rivals: Rival[]): number | null => {
  const open = char === '月' && !closedBelow(drawn);
  const surely = open && (mouthOf(drawn)?.open ?? 0) >= OPEN;
  const others = (skip: boolean) => rivals.filter(rival => !skip || CLOSED.indexOf(rival.char) < 0).map(rival => rival.data);
  const cost = gradeLoosely(drawn, data, others(open));
  if (cost !== null) return cost;
  for (const item of otherForms(char, drawn)) {
    const found = gradeLoosely(drawn, item, others(surely));
    if (found !== null) return found;
  }
  return null;
};
