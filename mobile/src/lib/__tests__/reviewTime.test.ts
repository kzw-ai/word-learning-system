import { asLabel, formatHiddenReviewTime, formatReviewTime } from '../reviewTime';

/** 后端的写法：UTC，空格隔开，没有时区 */
const server = (date: Date) => date.toISOString().slice(0, 19).replace('T', ' ');
const at = (day: number, hour: number, minute = 0) => server(new Date(2026, 11, day, hour, minute));

describe('复习时间', () => {
  beforeEach(() => {
    jest.useFakeTimers().setSystemTime(new Date(2026, 11, 22, 15, 0));
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  it('按学习者当地的今天、明天写', () => {
    expect(formatReviewTime(at(22, 14))).toBe('now');
    expect(formatReviewTime(at(22, 20))).toMatch(/^today at 8:00/);
    expect(formatReviewTime(at(23, 16))).toMatch(/^tomorrow at 4:00/);
    expect(formatReviewTime(at(24, 16))).toMatch(/^on Dec 24 at 4:00/);
  });

  it('时刻和 PM 之间用不换行空格，写错的时间不显示 Invalid Date', () => {
    expect(formatReviewTime(at(22, 20))).not.toMatch(/\d [AP]M/);
    expect(formatReviewTime('')).toBe('soon');
  });

  it('今天复习过的词今天不再出现：现在、今天晚些时候的都写明天', () => {
    expect(formatHiddenReviewTime(at(22, 14))).toBe('tomorrow');
    expect(formatHiddenReviewTime(at(22, 23, 59))).toBe('tomorrow');
    expect(formatHiddenReviewTime(at(23, 0, 0))).toMatch(/^tomorrow at 12:00/);
  });

  it('单独一行显示时去掉 on、大写开头', () => {
    expect(asLabel('on Dec 24 at 4:00 PM')).toBe('Dec 24 at 4:00 PM');
    expect(asLabel('tomorrow')).toBe('Tomorrow');
  });
});
