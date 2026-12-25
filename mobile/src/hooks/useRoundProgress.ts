import { useSyncExternalStore } from 'react';
import { reviewedToday, type LearningSessionState } from '@/context/LearningSessionContext';
import { reviewDataVersion, reviewedInRounds, roundsOff, stillToReview, subscribeReviewData, unfinishedRound } from '@/lib/reviewRound';

/** 有没做完的一轮时，复习页和自评页大字下面写的这句 */
export const questionsLeftText = ({ questionsLeft }: { questionsLeft: number }) =>
  `${questionsLeft} ${questionsLeft === 1 ? 'question' : 'questions'} left in the review you started.`;

/**
 * 开始复习时去哪：几个词一轮的 /review。现在做不了混合复习、又没有没做完的一轮时，直接去今日复习逐词开始，
 * 不绕去 /review 再问一遍（每个词都要多等三个请求）
 */
export const reviewHref = (userId: string) => (!roundsOff() || unfinishedRound(userId)
  ? '/review' as const
  : { pathname: '/today-review' as const, params: { next: '1' } });

/**
 * 混合复习在本机的进展，首页、今日复习、看板、自评页算到期的词、定按钮时用（同网页）。服务器的到期列表不知道这些：
 * 没做完的一轮里已经答过题的词不在列表上了，今天复习过、又答错的词却还在。
 * 本机没有这个人的记录时都是空的，和只看学习位置一样
 */
export const useRoundProgress = (userId: string, session: LearningSessionState) => {
  // 打包后 React Compiler 会把下面几样缓存住：它看不出读的是模块里的存储和现在的日期，页面过了夜还在说昨天的「都复习完了」
  'use no memo';
  // 首页换到别的标签也不卸载：别处做完了一轮、答了题、补交了作答，跟着变
  useSyncExternalStore(subscribeReviewData, reviewDataVersion);

  /** 没做完的（可能不止一轮，合起来算）：按钮改成「Continue your review」 */
  const openRound = userId ? unfinishedRound(userId) : null;
  const inRound = openRound?.words.map(({ wordId }) => wordId) ?? [];
  /** 今天复习完的词（逐词复习的、混合轮里的） */
  const reviewed = Array.from(new Set([...reviewedToday(session), ...(userId ? reviewedInRounds(userId) : [])])).filter(id => !inRound.includes(id));
  return {
    openRound,
    reviewed,
    /** 还要复习哪些词：没做完的里剩下的在前，再是到期列表里今天还没复习的 */
    stillDue: (due: number[]): number[] => stillToReview(openRound, due, reviewed)
  };
};
