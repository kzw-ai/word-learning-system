import React, { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/router';
import { Key, KeyHint } from '@/components/app/KeyHint';
import { LoadError, Loading } from '@/components/app/LoadState';
import NavBar, { NavIconButton } from '@/components/app/NavBar';
import { PageTitle } from '@/components/app/PageTitle';
import { PrimaryButton } from '@/components/app/PillButton';
import Screen from '@/components/app/Screen';
import { DoneIcon } from '@/components/app/icons';
import ReviewMaterial from '@/components/review/ReviewMaterial';
import ReviewQuestion from '@/components/review/ReviewQuestion';
import ReviewSummary from '@/components/review/ReviewSummary';
import { prefetchWord, useWordData } from '@/hooks/useWordData';
import { useLearningContext } from '@/src/context/LearningContext';
import { reviewedToday, useLearningSession, useNotStudyingPage } from '@/src/context/LearningSessionContext';
import { useAnswerKeys } from '@/src/hooks/useAnswerKeys';
import { useLeaveGuard } from '@/src/hooks/useLeaveGuard';
import { useRoundProgress } from '@/src/hooks/useRoundProgress';
import type { ContrastLink, RoundView } from '@/src/lib/reviewRound';
import { useReviewRound, type RoundActions } from '@/src/lib/reviewRound/useReviewRound';
import { formatReviewTime, laterToday } from '@/src/lib/reviewTime';

const LEAVE_UNSAVED_PROMPT = 'Some of your answers haven’t been sent yet, and this browser can’t keep them. Leave anyway? They may be lost.';
const EXIT_LABEL = 'Back to reviews';

/** 一屏只有一两句话和一个主按钮的状态（没有到期的、在别的标签页开着），回车就是点主按钮 */
const Message = ({ icon, title, children, action, onAction, hint, onExit }: {
  icon?: React.ReactNode;
  title: string;
  children: React.ReactNode;
  action: string;
  onAction: () => void;
  hint: string;
  onExit: () => void;
}) => {
  const primary = useRef<HTMLButtonElement>(null);
  const noAudio = useRef<HTMLElement>(null);
  useAnswerKeys({ optionCount: 0, onChoose: () => undefined, primary, audio: noAudio });
  return (
    <Screen
      center
      nav={<NavBar left={<NavIconButton kind="close" label={EXIT_LABEL} onClick={onExit} />} />}
      footer={(
        <>
          <PrimaryButton ref={primary} onClick={onAction}>{action}</PrimaryButton>
          <KeyHint><Key>Enter</Key> to {hint}</KeyHint>
        </>
      )}
    >
      {icon}
      <PageTitle sub={children}>{title}</PageTitle>
    </Screen>
  );
};

/** 取不到：重试 */
const Failed = ({ view, actions, onExit }: { view: Extract<RoundView, { phase: 'failed' }>; actions: RoundActions | null; onExit: () => void }) => {
  const retry = useRef<HTMLButtonElement>(null);
  const noAudio = useRef<HTMLElement>(null);
  useAnswerKeys({ optionCount: 0, onChoose: () => undefined, primary: retry, audio: noAudio });
  return (
    <Screen nav={<NavBar left={<NavIconButton kind="close" label={EXIT_LABEL} onClick={onExit} />} />}>
      <main>
        <LoadError title="Couldn’t load your review" onRetry={() => void actions?.retry()} buttonRef={retry}>
          {view.reason === 'offline' ? 'Check your connection and try again.' : 'Something went wrong on our side. Try again in a moment.'}
        </LoadError>
      </main>
    </Screen>
  );
};

/**
 * 混合复习：几个到期的词一轮，题目混在一起做（src/lib/reviewRound/）。/review 从到期列表里挑这一轮的词，
 * /review?words=12 只复习这个词，/review?summary=1 是刚做完那一轮的小结（刷新、从辨析页回来）。
 * 有没做完的一轮就接着做。混合复习关着、第一次练习还没做完的词，去今日复习那边逐词做（/today-review?word=12）
 */
const Review = () => {
  const router = useRouter();
  const { userId } = useLearningContext();
  const { session, hydrated } = useLearningSession();
  // 复习不动学习位置：暂存的服务器位置马上按时间比较
  useNotStudyingPage();

  // 只看进来时的地址：做到小结地址会换成 summary=1，不能因此重新开始
  const [entry, setEntry] = useState<{ words: number[]; summary: boolean } | null>(null);
  useEffect(() => {
    if (!router.isReady || entry) return;
    const { words, summary } = router.query;
    setEntry({ words: String(words ?? '').split(',').map(Number).filter(id => Number.isInteger(id) && id > 0), summary: summary === '1' });
  }, [router.isReady, router.query, entry]);

  const { view, actions } = useReviewRound({
    ready: hydrated && entry !== null, userId, words: entry?.words, exclude: () => reviewedToday(session), showSummary: entry?.summary
  });
  const { openRound, reviewed } = useRoundProgress(userId, session);
  const data = useWordData({ initialWordId: view.phase === 'question' || view.phase === 'material' ? view.word.wordId : null });

  // 这一轮几个词的资料先取着
  const studying = view.phase === 'question' || view.phase === 'material';
  const wordIds = studying ? openRound?.words.map(({ wordId }) => wordId).join() ?? '' : '';
  useEffect(() => {
    if (wordIds) wordIds.split(',').forEach(id => void prefetchWord(Number(id)));
  }, [wordIds]);

  // 换掉了一道题（录音放不出来）：说一声，看过这道题就收起
  const [notice, setNotice] = useState<string | null>(null);
  useEffect(() => {
    if (view.phase === 'summary') setNotice(null);
  }, [view.phase]);

  // 到了小结把地址换成 summary=1：刷新、从辨析页按后退回来还是这一页，不会马上又开一轮。这不是离开，不问
  const renamingRef = useRef(false);
  const inSummary = view.phase === 'summary';
  const renamed = router.query.summary === '1';
  const wantsRename = entry !== null && view.phase !== 'loading' && inSummary !== renamed;
  useEffect(() => {
    if (!wantsRename || !['summary', 'material', 'question'].includes(view.phase)) return;
    renamingRef.current = true;
    void router.replace(inSummary ? '/review?summary=1' : '/review', undefined, { shallow: true, scroll: false })
      .catch(() => false).finally(() => {
        renamingRef.current = false;
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wantsRename, inSummary]);

  // 没交上的作答都存在本机、之后会自动补，离开不用问；浏览器不让存时才问
  const confirmLeave = useLeaveGuard({ hasUnsaved: () => !renamingRef.current && actions?.hasUnsaved() === true, prompt: LEAVE_UNSAVED_PROMPT });
  // 跳转途中不再跳第二次，没跳成再解开
  const leavingRef = useRef(false);
  const leave = (path: string, replace = false) => {
    if (leavingRef.current || !confirmLeave()) return;
    leavingRef.current = true;
    void (replace ? router.replace(path) : router.push(path)).catch(() => false).then(ok => {
      if (!ok) leavingRef.current = false;
    });
  };
  const exit = () => {
    actions?.track('button_click', 'leave-button', { buttonText: EXIT_LABEL });
    // 做完了的不留在历史里：按后退不会又开一轮
    leave('/today-review', !studying);
  };
  const goHome = () => leave('/', true);

  // 逐词复习的词：交给今日复习那边的旧流程（设好学习位置和复习模式，从该看的那一步开始）
  const oneByOne = view.phase === 'one-by-one' ? view.words[0] : null;
  useEffect(() => {
    if (oneByOne !== null) leave(`/today-review?word=${oneByOne}`, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [oneByOne]);

  switch (view.phase) {
    case 'loading':
    case 'one-by-one':
      return (
        <Screen nav={<NavBar left={<NavIconButton kind="close" label={EXIT_LABEL} onClick={exit} />} />}>
          <Loading>Loading your review…</Loading>
        </Screen>
      );

    case 'failed':
      return <Failed view={view} actions={actions} onExit={exit} />;

    case 'elsewhere':
      return (
        <Message title="Your review is open in another tab" action="Continue here" hint="continue here" onAction={() => void actions?.takeOver()} onExit={exit}>
          You can pick it up here from the same question.
        </Message>
      );

    case 'empty': {
      const done = reviewed.length > 0;
      const later = laterToday(view.nextReviewAt);
      const at = view.nextReviewAt ? formatReviewTime(view.nextReviewAt) : null;
      // 时间刚到、还没重取的那一下是 now：和没有一样写
      const next = at === 'now' ? null : at;
      if (view.note?.kind === 'elsewhere') {
        return (
          <Message icon={<DoneIcon />} title="You already finished these on another device" action="Back to home" hint="go home" onAction={goHome} onExit={exit}>
            {next ? `Your next review is ${next}.` : 'Come back tomorrow, or learn a new word now.'}
          </Message>
        );
      }
      return (
        <Message icon={done && !later && <DoneIcon />} title={!done ? (next && !later ? 'No reviews due today' : 'Nothing to review yet') : later ? 'Done for now' : 'Reviews done for today'} action="Back to home" hint="go home" onAction={goHome} onExit={exit}>
          {next ? `Your next review is ${next}.` : done ? 'Come back tomorrow, or learn a new word now.' : 'Words you learn come back here for review.'}
        </Message>
      );
    }

    case 'material':
      return <ReviewMaterial view={view} data={data} exitLabel={EXIT_LABEL} onExit={exit} onContinue={() => actions?.next(view.key)} />;

    case 'question':
      return actions && (
        <ReviewQuestion view={view} actions={actions} word={data.word} exitLabel={EXIT_LABEL} onExit={exit} notice={notice} onNotice={setNotice} />
      );

    case 'summary':
      return (
        <ReviewSummary
          view={view}
          reviewed={reviewed}
          kept={actions?.hasUnsaved() !== true}
          exitLabel={EXIT_LABEL}
          onExit={exit}
          onNextRound={() => void actions?.nextRound()}
          onHome={goHome}
          onContrast={({ pairId, attempted }: ContrastLink) => leave(`/confusable-words?pair=${pairId}&from=review${attempted ? '&revisit=1' : ''}`)}
        />
      );
  }
};

export default Review;
