// 源文件：src/lib/handwriting.ts（网页版）。纯逻辑，改动需与网页版同步。
// 填字题的手写判分。学习者写下的每一笔和答案字的标准笔画（hanzi-writer-data 的 medians）
// 逐一配对，不看先后、不看正反，大小位置按外框归一。
// 笔画数据加载（打包子集 / 本地缓存 / 网站下载）见 strokeData.ts 的 loadCharacterData。

export type Point = [number, number];
export type Stroke = Point[];

export interface CharacterData {
  strokes: string[];
  medians: Point[][];
}

export interface HandwritingResult {
  correct: boolean;
  /** 标准笔画数、配上的笔画数、多写（没配上）的笔画数 */
  expected: number;
  matched: number;
  extra: number;
  /** 配上的笔画的平均偏差（以外框边长为 1） */
  meanCost: number;
}

const SAMPLES = 16;
// 一笔算「对上」的最大偏差；整字平均偏差上限。以外框边长为 1，经验值
const MATCH_COST = 0.2;
const MEAN_COST = 0.13;
// 一笔里离标准最远的那个点也不能偏太多：只看平均偏差时，局部明显不同的笔也能对上
// （「天」「夫」只差撇出不出头，「十」的竖能吞下「子」的乛和亅两笔）。
// 一笔对标准的几笔连写时更严，连写最容易把形状差别吞掉。
// 2026-12 用题库 617 个手写答案字测过：不同字的标准笔画互判为对从 1634 对降到 413 对，
// 加了手写抖动、偏移、连笔的正确写法通过率工整 98.5%→98.4%、潦草 84.8%→80.7%。
// 只差一个小部件的字（天/夫）仍分不开，收紧到能分开会误判大量写得歪一点的正确字
const MAX_POINT_COST = 0.3;
const JOIN_MAX_POINT_COST = 0.24;

const dist = (a: Point, b: Point) => Math.hypot(a[0] - b[0], a[1] - b[1]);

/** 沿笔画按长度等距取 n 个点；一个点的笔画（点击）重复这个点 */
export const resample = (stroke: Stroke, n = SAMPLES): Stroke => {
  if (stroke.length === 0) return [];
  if (stroke.length === 1) return Array.from({ length: n }, () => stroke[0]);
  const lengths = [0];
  for (let i = 1; i < stroke.length; i += 1) lengths.push(lengths[i - 1] + dist(stroke[i - 1], stroke[i]));
  const total = lengths[lengths.length - 1];
  if (total === 0) return Array.from({ length: n }, () => stroke[0]);
  const out: Stroke = [];
  let j = 1;
  for (let k = 0; k < n; k += 1) {
    const target = (total * k) / (n - 1);
    while (j < stroke.length - 1 && lengths[j] < target) j += 1;
    const span = lengths[j] - lengths[j - 1] || 1;
    const t = Math.min(1, Math.max(0, (target - lengths[j - 1]) / span));
    out.push([
      stroke[j - 1][0] + (stroke[j][0] - stroke[j - 1][0]) * t,
      stroke[j - 1][1] + (stroke[j][1] - stroke[j - 1][1]) * t,
    ]);
  }
  return out;
};

/** 所有笔画一起按外框归一到 0–1（保持长宽比，居中），写大写小、偏一点都不影响 */
export const normalise = (strokes: Stroke[]): Stroke[] => {
  const all = strokes.flat();
  if (all.length === 0) return strokes;
  const xs = all.map(p => p[0]);
  const ys = all.map(p => p[1]);
  const minX = Math.min(...xs);
  const minY = Math.min(...ys);
  const w = Math.max(...xs) - minX;
  const h = Math.max(...ys) - minY;
  const size = Math.max(w, h) || 1;
  const offX = (size - w) / 2;
  const offY = (size - h) / 2;
  return strokes.map(s => s.map(([x, y]) => [(x - minX + offX) / size, (y - minY + offY) / size] as Point));
};

/** 两笔的偏差：等距取点后的平均点距，正着、反着取小的（笔画方向不限） */
export const strokeCost = (a: Stroke, b: Stroke) => strokeFit(a, b).mean;

/** 同上，另给出所选方向上离得最远的点距 */
export const strokeFit = (a: Stroke, b: Stroke) => {
  let forward = 0;
  let forwardMax = 0;
  let backward = 0;
  let backwardMax = 0;
  for (let i = 0; i < a.length; i += 1) {
    const f = dist(a[i], b[i]);
    const r = dist(a[i], b[b.length - 1 - i]);
    forward += f;
    backward += r;
    if (f > forwardMax) forwardMax = f;
    if (r > backwardMax) backwardMax = r;
  }
  return forward <= backward
    ? { mean: forward / a.length, max: forwardMax }
    : { mean: backward / a.length, max: backwardMax };
};

/** hanzi-writer-data 的坐标：1024 见方，y 轴朝上（基线在 900）。换成 y 朝下，和屏幕一致 */
export const targetStrokes = (data: CharacterData): Stroke[] =>
  data.medians.map(m => m.map(([x, y]) => [x, 900 - y] as Point));

// 连笔最多连几笔（按标准笔顺相邻）
const MAX_JOIN = 3;

export const gradeHandwriting = (drawn: Stroke[], data: CharacterData): HandwritingResult => {
  const target = normalise(targetStrokes(data));
  const user = normalise(drawn.filter(s => s.length > 0));
  const expected = target.length;
  if (user.length === 0) return { correct: false, expected, matched: 0, extra: 0, meanCost: 1 };

  // 标准笔画的候选：单独一笔，以及按笔顺相邻的两三笔连成的一笔
  const candidates: { ids: number[]; points: Stroke }[] = [];
  for (let start = 0; start < expected; start += 1) {
    for (let k = 1; k <= MAX_JOIN && start + k <= expected; k += 1) {
      const ids = Array.from({ length: k }, (_, j) => start + j);
      candidates.push({ ids, points: resample(ids.flatMap(i => target[i]), SAMPLES * k) });
    }
  }
  const userSamples = user.map(u => Array.from({ length: MAX_JOIN }, (_, j) => resample(u, SAMPLES * (j + 1))));

  // 所有（写的笔, 候选）按偏差从小到大配对，每笔只用一次
  const pairs: { u: number; c: number; cost: number }[] = [];
  userSamples.forEach((samples, ui) =>
    candidates.forEach((cand, ci) => {
      const fit = strokeFit(samples[cand.ids.length - 1], cand.points);
      const maxPoint = cand.ids.length > 1 ? JOIN_MAX_POINT_COST : MAX_POINT_COST;
      if (fit.max <= maxPoint) pairs.push({ u: ui, c: ci, cost: fit.mean });
    }),
  );
  pairs.sort((a, b) => a.cost - b.cost);
  const usedU = new Set<number>();
  const usedT = new Set<number>();
  const costs: number[] = [];
  let matched = 0;
  for (const { u, c, cost } of pairs) {
    if (cost > MATCH_COST) break;
    const { ids } = candidates[c];
    if (usedU.has(u) || ids.some(i => usedT.has(i))) continue;
    usedU.add(u);
    ids.forEach(i => usedT.add(i));
    costs.push(cost);
    matched += ids.length;
  }
  const extra = user.length - usedU.size;
  const meanCost = costs.length ? costs.reduce((a, b) => a + b, 0) / costs.length : 1;
  // 笔画多的字允许一两笔对不上；笔画少的字不放宽
  const allowed = expected >= 11 ? 2 : expected >= 6 ? 1 : 0;
  const correct = (expected - matched) + extra <= allowed && meanCost <= MEAN_COST;
  return { correct, expected, matched, extra, meanCost };
};
