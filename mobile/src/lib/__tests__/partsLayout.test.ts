import { besidePhoto, familyColumns, layoutParts, lineEms, notedCard, partGlyph, type PartText } from '../partsLayout';
import { longestWord } from '../balanceText';
import { lineCount } from '../balanceLines';

// 390 宽、画板留白 16：里面 318
const screen = { short: false, narrow: false, scale: { label: 1, value: 1 } };
const small = { ...screen, large: false, glyph: 40 };
const large = { ...screen, large: true, glyph: 76 };
const MEANS = (value: string): PartText => ({ label: 'Means', value });
const SHAPE: PartText = { label: 'Only a shape', quiet: true };
const rowsOf = (widths: number[], room: number, gap: number) => lineCount(widths, room, gap);

test('声调不影响宽度，汉字一个字宽', () => {
  expect(lineEms('zhuāng', 600)).toBe(lineEms('zhuang', 600));
  expect(lineEms('苹果')).toBe(2);
});

describe('部件卡片', () => {
  test('单字词：图在上、字在下，两块、三块都一样宽，占满一行', () => {
    expect(layoutParts([MEANS('speech'), { label: 'Sounds like', value: 'qīng' }], 318, large)).toEqual({ style: 'column', widths: [154, 154] });
    expect(layoutParts([MEANS('person'), MEANS('person'), MEANS('earth, ground')], 318, large)).toEqual({ style: 'column', widths: [99, 99, 99] });
  });

  test('单字词有一块的字长：先给够它，其余的平分', () => {
    const { style, widths } = layoutParts([{ label: 'Sounds like', value: 'wáng' }, MEANS('moon'), { label: 'Once showed', value: 'a person standing' }], 334, large);
    expect(style).toBe('column');
    expect(widths[2]).toBeGreaterThan(widths[1]);
    expect(rowsOf(widths, 334, 10)).toBe(1);
  });

  test('多字词：宽度跟着字数分；只剩字形的不撑开，多出来的给有用的', () => {
    const { style, widths } = layoutParts([MEANS('walk, go'), SHAPE], 318, small);
    expect(style).toBe('row');
    expect(widths[1]).toBe(Math.floor(40 + 6 + lineEms('Only a shape') * 15 + 1));
    expect(widths[0] + widths[1] + 8).toBeGreaterThan(315);
  });

  test('一边的意思长：另一边让出地方，谁的单词都不从中间断开', () => {
    for (const room of [240, 280, 318]) {
      const long = 'you, in old Chinese';
      const { widths } = layoutParts([MEANS('person'), MEANS(long)], room, small);
      expect(rowsOf(widths, room, 8)).toBe(1);
      // 六个字母以内的「person」不折行
      expect(widths[0]).toBeGreaterThanOrEqual(Math.floor(40 + 6 + 10 + lineEms('person', 600) * 15));
      expect(widths[1]).toBeGreaterThanOrEqual(Math.floor(40 + 6 + 10 + longestWord(long, 600) * 15));
    }
  });

  test('系统字号调到最大：一行放不下的一块占一行，单字词的也改成图在左', () => {
    const { style, widths } = layoutParts([{ label: 'Sounds like', value: 'qīng' }, SHAPE], 318, { ...large, scale: { label: 2, value: 2 } });
    expect({ style, widths }).toEqual({ style: 'row', widths: [318, 318] });
  });

  test('矮屏的单字词：图在左，两块都撑开；三块放不下时换行', () => {
    const { style, widths } = layoutParts([MEANS('walk, go'), SHAPE], 303, { ...large, short: true, glyph: 48 });
    expect(style).toBe('row');
    // 差一点放不下：只折「Only a shape」，「walk, go」还在一行
    expect(widths[1]).toBeLessThan(48 + 8 + lineEms('Only a shape') * 15);
    expect(widths[0]).toBeGreaterThanOrEqual(48 + 8 + 16 + lineEms('walk, go', 600) * 17);
    expect(widths.reduce((all, width) => all + width, 10)).toBeGreaterThan(300);
    const three = layoutParts([MEANS('person'), MEANS('person'), MEANS('earth, ground')], 303, { ...large, short: true, glyph: 48 });
    expect(rowsOf(three.widths, 303, 10)).toBe(2);
    expect(Math.max(...three.widths)).toBeLessThanOrEqual(303);
  });

  test('图的大小（同网页）', () => {
    const at = (big: boolean, width: number, height: 'short' | 'roomy' | null = null) => partGlyph(big, { width, short: height === 'short', roomy: height === 'roomy' });
    expect([at(false, 390), at(false, 360), at(true, 390, 'roomy'), at(true, 390), at(true, 375, 'short'), at(true, 320, 'short')]).toEqual([40, 36, 76, 56, 48, 36]);
  });
});

test('同部件的字：平常一行三个，长的拼音、大字号时两个、一个', () => {
  const chars = [{ pinyin: 'shuō', definition: 'say' }, { pinyin: 'huà', definition: 'speech' }, { pinyin: 'yǔ', definition: 'language' }];
  expect([1, 1.7, 2.6].map(scale => familyColumns(chars, 318, scale))).toEqual([3, 2, 1]);
  expect(familyColumns([{ pinyin: 'chuáng', definition: 'bed' }], 256, 1)).toBe(2);
});

describe('田字格和右边的字', () => {
  const card = { inner: 318, narrow: false, pinyin: 60, word: 90, scale: 1 };
  test('单字词跟着宽度变，最大 150；多字词 92', () => {
    expect(notedCard({ ...card, single: true })).toEqual({ size: 140, below: false });
    expect(notedCard({ ...card, single: true, inner: 358 })).toEqual({ size: 150, below: false });
    expect(notedCard({ ...card, single: false })).toEqual({ size: 92, below: false });
  });
  test('右边最长的词放不下：田字格先缩小，还不够就把意思挪到下面', () => {
    expect(notedCard({ ...card, single: false, narrow: true, inner: 256, word: 116 })).toEqual({ size: 80, below: false });
    expect(notedCard({ ...card, single: false, word: 200, scale: 2 })).toEqual({ size: 72, below: true });
    expect(notedCard({ ...card, single: true, pinyin: 170, word: 180, scale: 2 })).toEqual({ size: 96, below: true });
  });
});

describe('照片旁边的意思', () => {
  const sizes = [{ size: 30, weight: 700 }, { size: 22, weight: 700 }, { size: 19, weight: 600 }, { size: 17, weight: 500 }];
  test('放得下的照原来的字号', () => {
    expect(besidePhoto('to rest; to take a break', 218, sizes, 0)).toEqual({ step: 0, loose: false });
    expect(besidePhoto('apple', 218, sizes, 1)).toEqual({ step: 1, loose: false });
  });
  test('粘着的一条放不下、拆开就放得下：拆开，不缩字', () => {
    expect(besidePhoto('to\u00a0look\u00a0at', 130, sizes, 0)).toEqual({ step: 0, loose: true });
  });
  test('最长的单词放不下：小一档；最小的也放不下就不放旁边', () => {
    expect(besidePhoto('supermarket', 164, sizes, 0)).toEqual({ step: 1, loose: false });
    expect(besidePhoto('supermarket', 60, sizes, 0)).toBeNull();
  });
});
