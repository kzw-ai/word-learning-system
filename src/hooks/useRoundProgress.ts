import { useEffect, useState } from 'react';
import { reviewedToday, type LearningSessionState } from '@/src/context/LearningSessionContext';
import { reviewedInRounds, stillToReview, unfinishedRound } from '@/src/lib/reviewRound';

/** 有没做完的一轮时，复习页和自评页大字下面写的这句 */
export const questionsLeftText = ({ questionsLeft }: { questionsLeft: number }) =>
  `${questionsLeft} ${questionsLeft === 1 ? 'question' : 'questions'} left in the review you started.`;

/**
 * 混合复习在本机的进展，首页、今日复习、看板、自评页算到期的词、定按钮时用。服务器的到期列表不知道这些：
 * 没做完的一轮里已经答过题的词不在列表上了，今天复习过、又答错的词却还在。
 * 本机没有这个人的记录时都是空的，和只看学习位置一样
 */
export const useRoundProgress = (userId: string, session: LearningSessionState) => {
  // 别的标签页做完了一轮、答了题：跟着变
  const [, refresh] = useState(0);
  useEffect(() => {
    const onStorage = ({ key, storageArea }: StorageEvent) => {
      if (storageArea === window.localStorage && (key === null || key.startsWith('reviewRound'))) refresh(n => n + 1);
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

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
