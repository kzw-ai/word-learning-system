// 补部件：照笔画画的位置、大小
import { cellSize, glyphSide, glyphView, intoBox, IN_PAD, IN_TILE, slotRect } from '../exercise/glyph';
import type { GlyphBox, PartOption } from '../types';

/** 照 react-native-svg 的 translate(...) scale(...) 算一个点到哪 */
const place = (transform: string, x: number, y: number) => {
  const [dx, dy, sx, sy] = transform.match(/-?[\d.]+(?:e-?\d+)?/g)!.map(Number);
  return [dx + x * sx, dy + y * sy];
};
const near = (got: number[], want: number[]) => got.forEach((value, i) => expect(value).toBeCloseTo(want[i], 3));

test('笔画坐标朝上，画的时候翻过来：田字格四边各留 5%，手写格各留 7%，正好在格子里', () => {
  near(place(IN_TILE, 0, 900), [51.2, 51.2]);
  near(place(IN_TILE, 1024, -124), [972.8, 972.8]);
  near(place(IN_PAD, 0, 900), [16.8, 16.8]);
  near(place(IN_PAD, 1024, -124), [223.2, 223.2]);
});

test('部件放进空位：居中、放得下、不拉长，最多放大 1.15 倍', () => {
  const from: GlyphBox = [45, -16, 469, 828];
  const to: GlyphBox = [54, 16, 405, 828];
  const transform = intoBox(from, to);
  const [[left, bottom], [right, top]] = [place(transform, from[0], from[1]), place(transform, from[2], from[3])];
  near([(left + right) / 2, (bottom + top) / 2], [(to[0] + to[2]) / 2, (to[1] + to[3]) / 2]);
  expect(right - left).toBeLessThanOrEqual(to[2] - to[0] + 0.001);
  expect(top - bottom).toBeLessThanOrEqual(to[3] - to[1] + 0.001);
  expect((right - left) / (from[2] - from[0])).toBeCloseTo((top - bottom) / (from[3] - from[1]), 5);
  expect(intoBox([0, 0, 100, 100], [0, 0, 900, 900])).toContain('scale(1.15, 1.15)');
});

test('缺口的框比那几笔大一圈，不出田字格', () => {
  expect(slotRect([54, 16, 405, 828])).toEqual({ x: 28, y: -10, width: 403, height: 864 });
  expect(slotRect([-40, -140, 1060, 920])).toEqual({ x: -50, y: -150, width: 1124, height: 1074 });
});

test('四个部件照最长的一边定大小；单独一个只有它自己那么宽', () => {
  const option = (box: GlyphBox): PartOption => ({ part: '口', char: '口', strokes: [0], box });
  const side = glyphSide([option([0, 0, 200, 300]), option([100, 100, 950, 700])]);
  expect(side).toBe(850);
  expect(glyphView([0, 0, 200, 300], side)).toBe('-325 325 850 850');
  expect(glyphView([10, 20, 210, 320])).toBe('10 580 200 300');
});

test('题干的格子：一到四个字、几种屏幕，一排放得下', () => {
  for (const [width, screen] of [[320, { short: true, narrow: true }], [360, { short: true, narrow: false }], [375, { short: true, narrow: false }], [390, { short: false, narrow: false }]] as const) {
    for (const count of [1, 2, 3, 4, 5]) {
      const size = cellSize(count, width - 80, screen);
      expect(count * size + (count - 1) * 8).toBeLessThanOrEqual(width - 80);
      expect(size).toBeGreaterThanOrEqual(40);
    }
  }
  expect([1, 2, 3, 4].map(count => cellSize(count, 310, { short: false, narrow: false }))).toEqual([136, 124, 88, 62]);
});
