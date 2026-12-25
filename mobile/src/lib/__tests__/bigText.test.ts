import { longestWord } from '../balanceText';
import { BIG_TEXT, textLimit } from '@/theme';

describe('系统大字号：一种字号最多放大几倍', () => {
  it('普通档（最大 1.353 倍）不受影响', () => {
    for (let size = 10; size <= 60; size += 1) expect(textLimit(size)).toBeGreaterThanOrEqual(BIG_TEXT);
    expect(BIG_TEXT).toBeGreaterThan(1.353);
  });

  it('正文、小字 2 倍；越大的字放大得越少，放大以后还是比小的字大', () => {
    expect([13, 15, 17].map(textLimit)).toEqual([2, 2, 2]);
    const sizes = [13, 15, 17, 19, 22, 25, 28, 30, 34];
    const shown = sizes.map(size => size * textLimit(size));
    expect([...shown].sort((a, b) => a - b)).toEqual(shown);
    // 页面标题在最小的手机上（一行 335）也放得下十几个字母的单词
    expect(28 * textLimit(28) * longestWord('Characters', 700)).toBeLessThan(335);
  });
});

describe('最长的单词有多宽', () => {
  it('按单词比，不按整句；连字符后面能换行', () => {
    expect(longestWord('Your progress', 700)).toBeCloseTo(longestWord('progress', 700));
    expect(longestWord('Starts with a self-check', 400)).toBeCloseTo(longestWord('Starts', 400));
  });

  it('汉字之间能换行，不算；不换行的空格两边算一个词', () => {
    expect(longestWord('高速公路', 500)).toBe(0);
    expect(longestWord('Phrases with 高速公路', 700)).toBeCloseTo(longestWord('Phrases', 700));
    expect(longestWord('comes\u00a0back', 400)).toBeGreaterThan(longestWord('comes back', 400) * 1.5);
  });
});
