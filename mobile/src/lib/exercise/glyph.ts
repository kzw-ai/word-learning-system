// 补部件：照笔画画字、画部件的位置和大小（同网页 components/exercise/PartStem.tsx）。
// 笔画坐标 1024 见方、纵轴朝上（hanzi-writer-data），画的时候翻过来
import type { GlyphBox, PartOption } from '@/lib/types';

/** 只翻过来，不缩放 */
export const UPRIGHT = 'translate(0, 900) scale(1, -1)';
/** 翻过来，按 scale 缩小、四边一样留空，放进 size 见方的格子（coord：格子的坐标范围） */
const fitted = (inset: number, coord: number) => {
  const k = coord / 1024;
  const pad = 512 * (1 - inset);
  return `translate(${pad * k}, ${(pad + 900 * inset) * k}) scale(${inset * k}, ${-inset * k})`;
};
/** 田字格里的字四边留一点，和楷体字放在格子里差不多大 */
export const IN_TILE = fitted(0.9, 1024);
/** 手写格里垫着描的字。坐标是手写格的 240 见方（见 HandwritingPad） */
export const IN_PAD = fitted(0.86, 240);

/** 缺口的框比那几笔大一圈，不出田字格 */
export const slotRect = ([left, bottom, right, top]: GlyphBox) => {
  const pad = 26;
  const [x0, y0, x1, y1] = [Math.max(left - pad, -50), Math.max(bottom - pad, -150), Math.min(right + pad, 1074), Math.min(top + pad, 924)];
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
};

/** 把一个部件放进缺口：等比缩放到放得下，居中。它照的那个字里位置、大小本来就挑得像，差得不多 */
export const intoBox = (from: GlyphBox, to: GlyphBox): string => {
  const [width, height] = [from[2] - from[0], from[3] - from[1]];
  const scale = Math.min((to[2] - to[0]) / width, (to[3] - to[1]) / height, 1.15);
  const middle = (box: GlyphBox) => [(box[0] + box[2]) / 2, (box[1] + box[3]) / 2];
  const [x, y] = middle(to);
  const [fromX, fromY] = middle(from);
  return `translate(${x - fromX * scale}, ${y - fromY * scale}) scale(${scale}, ${scale})`;
};

/** 选项里的四个部件都照最长的一边定大小：笔画一样粗，本来小的就小（口比讠矮） */
export const glyphSide = (options: PartOption[]): number =>
  Math.max(...options.map(({ box: [left, bottom, right, top] }) => Math.max(right - left, top - bottom)));

/** 单独画一个部件时的 viewBox。side：四个一样大的方格（见 glyphSide），不给就只有它自己那么宽，夹在一行字里用 */
export const glyphView = ([left, bottom, right, top]: GlyphBox, side?: number): string => (side
  ? `${(left + right) / 2 - side / 2} ${900 - (bottom + top) / 2 - side / 2} ${side} ${side}`
  : `${left} ${900 - top} ${right - left} ${top - bottom}`);

const CELL_GAP = 8;
/** 题干里一个字到四个字的词（不好意思），一格多大。放不下时按宽度平分，不出画板。room：画板里有多宽 */
export const cellSize = (count: number, room: number, { short, narrow }: { short: boolean; narrow: boolean }): number => {
  const wanted = count === 1 ? (narrow && short ? 80 : short ? 104 : 136)
    : count === 2 ? (narrow ? (short ? 80 : 104) : short ? 96 : 124)
      : count === 3 ? (narrow ? (short ? 64 : 74) : 88)
        : narrow ? 54 : 62;
  return Math.floor(Math.min(wanted, (room - (count - 1) * CELL_GAP) / count));
};
