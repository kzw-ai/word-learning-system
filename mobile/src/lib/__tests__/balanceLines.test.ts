import { balancedWidth, lineCount } from '../balanceLines';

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
