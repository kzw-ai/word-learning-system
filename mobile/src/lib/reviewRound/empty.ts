import { formatReviewTime, laterToday } from '@/lib/reviewTime';

/**
 * 没有要复习的时候写什么（同网页 pages/review.tsx）。done：今天复习过词了；badge：都复习完了，给徽章。
 * 学过词、今天没有到期的不写「还没有」；时间刚到、还没重取的那一下（now）和不知道下一次一样写，不说「下次复习是现在」
 */
export const emptyReview = (nextReviewAt: string | null, done: boolean): { title: string; line: string; badge: boolean } => {
  const later = laterToday(nextReviewAt);
  const at = nextReviewAt ? formatReviewTime(nextReviewAt) : null;
  const next = at === 'now' ? null : at;
  return {
    title: !done ? (next && !later ? 'No reviews due today' : 'Nothing to review yet') : later ? 'Done for now' : 'Reviews done for today',
    line: next ? `Your next review is ${next}.` : done ? 'Come back tomorrow, or learn a new word now.' : 'Words you learn come back here for review.',
    badge: done && !later,
  };
};
