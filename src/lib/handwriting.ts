// 填字题的手写判分（论文 3.2 节：学习者手写，系统判断对错）。
// 不用 Hanzi Writer 自带的测验：它要求严格按笔顺一笔一笔写，中级学习者不一定按标准笔顺写，会一直卡住。
// 这里按「字写出来了、笔画大体对」判：学习者写下的每一笔和答案字的标准笔画（hanzi-writer-data 的笔画中线
// medians）逐一配对，不看先后、不看正着写还是反着写，大小和位置按各自的外框归一。
// 连笔：标准笔顺里相邻的两三笔一笔写下来（中间带上笔尖从上一笔末端到下一笔起点的那段），也能和这几笔配上。
// 写成别的字时笔画对不上，判错。
import { fetchWithTimeout } from './fetchWithTimeout';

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
// 一笔算「对上」的最大偏差；整字平均偏差上限。以外框边长为 1，经验值，见 tests/handwriting 的样例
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

/** 写的第 u 笔配上标准的第 ids 笔（连笔时几笔） */
export interface StrokeMatch {
  u: number;
  ids: number[];
  cost: number;
}

/** 写的每一笔配标准的哪一笔（几笔）。两边都先归一过（normalise） */
export const matchStrokes = (user: Stroke[], target: Stroke[]): StrokeMatch[] => {
  // 标准笔画的候选：单独一笔，以及按笔顺相邻的两三笔连成的一笔。连起来的笔更长，取点也按笔数加倍
  const candidates: { ids: number[]; points: Stroke }[] = [];
  for (let start = 0; start < target.length; start += 1) {
    for (let k = 1; k <= MAX_JOIN && start + k <= target.length; k += 1) {
      const ids = Array.from({ length: k }, (_, j) => start + j);
      candidates.push({ ids, points: resample(ids.flatMap(i => target[i]), SAMPLES * k) });
    }
  }
  const userSamples = user.map(u => Array.from({ length: MAX_JOIN }, (_, j) => resample(u, SAMPLES * (j + 1))));

  // 所有（写的笔, 候选）按偏差从小到大配对，每笔只用一次；分开写的笔和单笔候选偏差最小，会先配上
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
  const matches: StrokeMatch[] = [];
  for (const { u, c, cost } of pairs) {
    if (cost > MATCH_COST) break;
    const { ids } = candidates[c];
    if (usedU.has(u) || ids.some(i => usedT.has(i))) continue;
    usedU.add(u);
    ids.forEach(i => usedT.add(i));
    matches.push({ u, ids, cost });
  }
  return matches;
};

/** 配对的结果算不算写对。expected：标准笔画数，drawn：写了几笔 */
export const judgeMatches = (matches: StrokeMatch[], expected: number, drawn: number): HandwritingResult => {
  const matched = matches.reduce((sum, { ids }) => sum + ids.length, 0);
  const extra = drawn - matches.length;
  const meanCost = matches.length ? matches.reduce((sum, { cost }) => sum + cost, 0) / matches.length : 1;
  // 宽松：笔画多的字允许一两笔对不上（把一笔写成两笔、漏一笔）；漏写和多写合起来算。
  // 笔画少的字不放宽，否则「一」写成「十」、「大」写成「太」也算对
  const allowed = expected >= 11 ? 2 : expected >= 6 ? 1 : 0;
  const correct = (expected - matched) + extra <= allowed && meanCost <= MEAN_COST;
  return { correct, expected, matched, extra, meanCost };
};

export const gradeHandwriting = (drawn: Stroke[], data: CharacterData): HandwritingResult => {
  const target = normalise(targetStrokes(data));
  const user = normalise(drawn.filter(s => s.length > 0));
  if (user.length === 0) return { correct: false, expected: target.length, matched: 0, extra: 0, meanCost: 1 };
  return judgeMatches(matchStrokes(user, target), target.length, user.length);
};

const cache = new Map<string, Promise<CharacterData>>();

/** 取回来的是不是完整的笔画数据：不完整的（{}、没有 medians、一笔只有一个点）画不出来也判不了，当成没取到 */
const isCharacterData = (data: unknown): data is CharacterData => {
  const { strokes, medians } = (data ?? {}) as Partial<CharacterData>;
  return Array.isArray(strokes) && Array.isArray(medians) && medians.length > 0 && strokes.length === medians.length
    && strokes.every(outline => typeof outline === 'string' && outline.length > 0)
    && medians.every(stroke => Array.isArray(stroke) && stroke.length > 1 && stroke.every(p => Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1])));
};

/** 按字取笔画数据（构建时复制到 public/hanzi-data/，见 scripts/copy_hanzi_data.js） */
export const loadCharacterData = (char: string): Promise<CharacterData> => {
  if (!cache.has(char)) {
    // 带超时：挂住时手写判分会一直等，CHECK 没反应（见 fetchWithTimeout）
    const request = fetchWithTimeout(`/hanzi-data/${encodeURIComponent(char)}.json`).then(async resp => {
      const data: unknown = resp.ok ? await resp.json() : null;
      if (!isCharacterData(data)) throw new Error(`no stroke data for ${char}`);
      return data;
    });
    request.catch(() => cache.delete(char));
    cache.set(char, request);
  }
  return cache.get(char)!;
};
