import { balancedWidth, lineCount } from '../balanceLines';
import { balancedInset, fitMeanings, keepLastWords } from '../balanceText';

describe('几块东西折行时每行差不多宽', () => {
  it('一行放得下的不收窄', () => {
    expect(balancedWidth([50, 50], 200, 6)).toBeNull();
    expect(balancedWidth([], 200, 6)).toBeNull();
  });

  it('行数不变，最后一行不只剩一小块', () => {
    const widths = [60, 60, 60, 60];
    expect(lineCount(widths, 200, 6)).toBe(2);
    const width = balancedWidth(widths, 200, 6);
    expect(width).toBeLessThan(135);
    expect(lineCount(widths, width as number, 6)).toBe(2);
  });

  it('比一行还宽的一块单独占一行', () => {
    expect(lineCount([300, 40], 200, 6)).toBe(2);
    expect(balancedWidth([300, 40], 200, 6)).toBe(200);
  });
});

describe('一段英文每行差不多长（iOS 用）', () => {
  const title = { size: 28, weight: 700, letterSpacing: -0.8 };

  it('两行的收窄，一行的、自己写了换行的、被行数上限截掉的不动', () => {
    // iPhone 17 上「How well do you know / this word?」收成「How well do you / know this word?」：
    // 用字体文件量的宽度：前半句「How well do you」224.3，多一个「know」是 305.9
    const inset = balancedInset('How well do you know this word?', 362, title);
    expect(362 - inset).toBeGreaterThan(224.3);
    expect(362 - inset).toBeLessThan(305.9);
    expect(balancedInset('Settings', 362, title)).toBe(0);
    expect(balancedInset('No reviews due today.\nThe next one is tomorrow.', 200, title)).toBe(0);
    expect(balancedInset('How well do you know this word?', 362, { ...title, maxLines: 1 })).toBe(0);
  });

  it('释义放不下时只留开头几条完整的意思，括号里的分号不拆，第一条就放不下的原样', () => {
    const one = { size: 17, weight: 400, maxLines: 1 };
    expect(fitMeanings('deep; (of relations or feelings) close; intimate', 270, one)).toBe('deep');
    expect(fitMeanings('deep; (of relations or feelings) close; intimate', 400, one)).toBe('deep; (of relations or feelings) close; intimate');
    expect(fitMeanings('to bring (sth; sb) here; to fetch', 200, one)).toBe('to bring (sth; sb) here');
    expect(fitMeanings('goes at the end of a sentence to show agreement', 200, one)).toBe('goes at the end of a sentence to show agreement');
  });

  it('最后两个词连着；很短的、最后一个词很长的不连', () => {
    expect(keepLastWords('the way students learn.')).toBe('the way students\u00a0learn.');
    expect(keepLastWords('Sign in')).toBe('Sign in');
    expect(keepLastWords('a kind of communication')).toBe('a kind of communication');
    expect(keepLastWords('back to 顺利')).toBe('back to 顺利');
    expect(keepLastWords('顺利 comes\u00a0back tomorrow')).toBe('顺利 comes\u00a0back tomorrow');
  });
});
