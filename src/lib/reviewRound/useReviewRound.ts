// 复习页用的 hook：建一个总控，跟着它的变化重新渲染
import { useEffect, useRef, useState } from 'react';
import { createReviewRound, type RoundOptions, type RoundView } from './index';
import type { ReviewRoundController } from './controller';

/** 界面能做的事，用法见 controller.ts 里各个方法的说明 */
export type RoundActions = Pick<ReviewRoundController,
  'next' | 'check' | 'uncheck' | 'answer' | 'writeAgain' | 'cannotListen' | 'audioFailed' | 'nextRound' | 'takeOver' | 'hasUnsaved' | 'track'
> & { retry: ReviewRoundController['start'] };

/**
 * ready：身份、学习位置都读出来了、可以开始（首帧不能开始）。userId 或指定的词变了会重新开始。
 * actions 在开始之前为 null；离开页面时自动存进度、报时长
 */
export const useReviewRound = ({ ready, userId, words, exclude, showSummary }: RoundOptions & { ready: boolean }): {
  view: RoundView;
  actions: RoundActions | null;
} => {
  const [view, setView] = useState<RoundView>({ phase: 'loading' });
  const [actions, setActions] = useState<RoundActions | null>(null);
  const wordsKey = (words ?? []).join();
  // 这两个只在开始时用一次，中途变了不重来
  const once = useRef({ exclude, showSummary });
  once.current = { exclude, showSummary };

  useEffect(() => {
    if (!ready || !userId) return;
    const round = createReviewRound({ userId, words: wordsKey ? wordsKey.split(',').map(Number) : undefined, ...once.current });
    const update = () => setView(round.getView());
    const stop = round.subscribe(update);
    const { next, check, uncheck, answer, writeAgain, cannotListen, audioFailed, nextRound, takeOver, hasUnsaved, track, start } = round;
    setActions({ next, check, uncheck, answer, writeAgain, cannotListen, audioFailed, nextRound, takeOver, hasUnsaved, track, retry: start });
    void start();
    return () => {
      stop();
      round.leave();
      setActions(null);
      setView({ phase: 'loading' });
    };
  }, [ready, userId, wordsKey]);

  return { view, actions };
};
