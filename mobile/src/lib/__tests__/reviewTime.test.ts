import { formatHiddenReviewTime, formatReviewTime, laterToday } from '../reviewTime';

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

  it('按学习者当地的今天、明天写，今天以后的不写几点', () => {
    expect(formatReviewTime(at(22, 14))).toBe('now');
    expect(formatReviewTime(at(22, 20))).toMatch(/^today at\s8:00/);
    expect(formatReviewTime(at(23, 16))).toBe('tomorrow');
    expect(formatReviewTime(at(24, 16))).toBe('on Dec 24');
  });

  it('时刻和 PM 之间用不换行空格，写错的时间不显示 Invalid Date', () => {
    expect(formatReviewTime(at(22, 20))).not.toMatch(/\d [AP]M/);
    expect(formatReviewTime('')).toBe('soon');
  });

  it('今天复习过的词今天不再出现：现在、今天晚些时候的都写明天', () => {
    expect(formatHiddenReviewTime(at(22, 14))).toBe('tomorrow');
    expect(formatHiddenReviewTime(at(22, 23, 59))).toBe('tomorrow');
    expect(formatHiddenReviewTime(at(23, 0, 0))).toBe('tomorrow');
  });

  it('半夜做完、当天夜里又到期的：清早 4 点已经换天，照实写几点', () => {
    jest.setSystemTime(new Date(2026, 11, 22, 1, 20));
    expect(formatHiddenReviewTime(at(22, 21, 20))).toMatch(/^today at\u00a09:20\u00a0PM$/);
  });

  it('今天晚些时候才到期的说几点；到了的、别的日子的、没有的不说', () => {
    expect(laterToday(at(22, 21, 7))).toMatch(/^9:07\u00a0PM$/);
    expect(laterToday(at(22, 14))).toBeNull();
    expect(laterToday(at(23, 9))).toBeNull();
    expect(laterToday(null)).toBeNull();
    expect(laterToday('')).toBeNull();
  });
});
