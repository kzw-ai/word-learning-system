// 这一轮放哪几个词，今天出不出新题
import type { ReviewDay } from './types';

/** 一轮最多几个词 */
export const ROUND_SIZE = 4;
/** 当天第一轮开始时到期的词超过这么多，这一天都不出新题 */
export const EXTRAS_MAX_DUE = 12;

/** n 个词匀着分成几轮，每轮几个：5 → 3、2，9 → 3、3、3，13 → 4、3、3、3 */
export const splitRounds = (count: number): number[] => {
  const rounds = Math.ceil(count / ROUND_SIZE);
  return Array.from({ length: rounds }, (_, i) => Math.floor(count / rounds) + (i < count % rounds ? 1 : 0));
};

/** 这一轮放哪几个：排在前面的几个，超过一轮的留给下一轮 */
export const pickNow = (wordIds: number[]): number[] => wordIds.slice(0, splitRounds(wordIds.length)[0] ?? 0);

/** 去掉重复的，先后不变 */
export const unique = <T>(items: T[]): T[] => items.filter((item, i) => items.indexOf(item) === i);

/** 本机日期（YYYY-MM-DD） */
export const dayKey = (at: number): string => {
  const date = new Date(at);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
};

/** 学习上的一天：清早 4 点换天，和后端排复习的时刻一致（见 dueAgainAt） */
export const studyDay = (at: number): string => dayKey(at - 4 * 3600_000);

/** 今天的安排；存着的是别的日子的就当还没有 */
export const today = (saved: ReviewDay | null, now: number): ReviewDay =>
  (saved?.day === dayKey(now) ? saved : { day: dayKey(now), extras: null, done: [] });

/** 今天出不出新题：当天第一轮定过就不变，没定过按现在到期几个词定 */
export const decideExtras = (day: ReviewDay, dueCount: number): ReviewDay =>
  (day.extras === null ? { ...day, extras: dueCount <= EXTRAS_MAX_DUE } : day);

/**
 * 这个时刻答错的词，服务器什么时候又排它复习：第二天清早 4 点，最晚不过 24 小时（同后端 review_due_at）。
 * 巩固期的词答错以后隔了天，剩下的题作废，等它按新会话重新进来，就以这个时刻为界
 */
export const dueAgainAt = (at: number): number => {
  const date = new Date(at);
  return Math.min(at + 24 * 3600_000, new Date(date.getFullYear(), date.getMonth(), date.getDate() + 1, 4).getTime());
};
