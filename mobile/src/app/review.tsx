import { router, useLocalSearchParams } from 'expo-router';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Alert, StyleSheet, View } from 'react-native';
import Icon from '@/components/Icon';
import { LoadError, Loading } from '@/components/LoadState';
import NavBar, { NavIconButton } from '@/components/NavBar';
import PageTitle from '@/components/PageTitle';
import PrimaryButton from '@/components/PrimaryButton';
import ReviewMaterial from '@/components/review/ReviewMaterial';
import ReviewQuestion from '@/components/review/ReviewQuestion';
import ReviewSummary from '@/components/review/ReviewSummary';
import Screen from '@/components/Screen';
import { useLearningContext } from '@/context/LearningContext';
import { reviewedToday, useLearningSession, useNotStudyingPage } from '@/context/LearningSessionContext';
import { useRoundProgress } from '@/hooks/useRoundProgress';
import { fetchDueWords, useWordReview } from '@/hooks/useWordReview';
import { prefetchWord, useWordData } from '@/hooks/useWordData';
import { preferredFillMode, rememberFillMode } from '@/lib/exercise/fillMode';
import type { FillMode } from '@/lib/exercise/questions';
import { addBackListener } from '@/lib/expiredPrompt';
import { roundsOff, unfinishedRound, type ContrastLink } from '@/lib/reviewRound';
import { noteReviewActivity } from '@/lib/reviewRound/page';
import { useReviewRound } from '@/lib/reviewRound/useReviewRound';
import { formatReviewTime, laterToday } from '@/lib/reviewTime';
import type { ReviewItem } from '@/lib/types';
import { warm } from '@/theme';

const EXIT_LABEL = 'Back to reviews';

/** 一屏只有一两句话和一个主按钮的状态（没有到期的） */
const Message = ({ done, title, children, onHome, onExit }: { done: boolean; title: string; children: ReactNode; onHome: () => void; onExit: () => void }) => (
  <Screen
    center
    nav={<NavBar left={<NavIconButton kind="close" label={EXIT_LABEL} onPress={onExit} />} />}
    footer={<PrimaryButton title="Back to home" onPress={onHome} />}
  >
    {done && <Icon name="done" size={48} color={warm.icon} />}
    <PageTitle center sub={children}>{title}</PageTitle>
  </Screen>
);

/**
 * 混合复习：几个到期的词一轮，题目混在一起做（src/lib/reviewRound/）。/review 从到期列表里挑这一轮的词，
 * words=12 只复习这个词，summary=1 是刚做完那一轮的小结（从辨析页回来）。
 * 有没做完的一轮就接着做。混合复习关着、服务器还没有这个接口、第一次练习还没做完的词，从这里直接去练习页、学习页逐词做
 */
export default function Review() {
  const params = useLocalSearchParams<{ words?: string; summary?: string }>();
  const { userId } = useLearningContext();
  const { session, hydrated } = useLearningSession();
  // 复习不动学习位置：暂存的服务器位置马上按时间比较
  useNotStudyingPage();

  // 只看进来时的参数
  const [entry] = useState(() => ({
    words: String(params.words ?? '').split(',').map(Number).filter(id => Number.isInteger(id) && id > 0),
    summary: params.summary === '1',
  }));
  // 刚问过、现在做不了混合复习（十分钟内），也没有没做完的一轮：直接逐词，不再问一遍
  const [offAlready] = useState(() => !entry.summary && roundsOff() && !unfinishedRound(userId));
  const { view, actions } = useReviewRound({ ready: hydrated && !offAlready, userId, words: entry.words, exclude: () => reviewedToday(session), showSummary: entry.summary });
  const { openRound, reviewed, stillDue } = useRoundProgress(userId, session);
  const startWordReview = useWordReview();
  const studying = view.phase === 'question' || view.phase === 'material';
  const data = useWordData({ initialWordId: studying ? view.word.wordId : null });

  // 这一轮几个词的资料先取着
  const wordIds = studying ? openRound?.words.map(({ wordId }) => wordId).join() ?? '' : '';
  useEffect(() => {
    if (wordIds) wordIds.split(',').forEach(id => void prefetchWord(Number(id)));
  }, [wordIds]);

  // 填字题手写还是打字：自己换过的，以后都照旧
  const [fillMode, setFillMode] = useState<FillMode>(preferredFillMode);
  // 换掉了一道题（录音放不出来、部件画不出来）：说一声，看过这道题就收起
  const [notice, setNotice] = useState<string | null>(null);
  useEffect(() => {
    if (view.phase === 'summary') setNotice(null);
  }, [view.phase]);

  // 跳转途中不再跳第二次
  const leavingRef = useRef(false);
  const leave = (go: () => void) => {
    if (leavingRef.current) return;
    const run = () => {
      leavingRef.current = true;
      go();
    };
    // 没交上的作答都存在本机、之后会自动补，离开不用问；存不进去时才问
    if (!actions?.hasUnsaved()) {
      run();
      return;
    }
    Alert.alert('Leave anyway?', 'Some of your answers haven’t been sent yet, and we couldn’t save them on this device. They may be lost.', [
      { text: 'Stay', style: 'cancel' },
      { text: 'Leave', style: 'destructive', onPress: run },
    ]);
  };
  const exit = () => {
    actions?.track('button_click', 'leave-button', { buttonText: EXIT_LABEL });
    leave(() => router.replace('/today-review'));
  };
  const goHome = () => leave(() => router.replace('/'));

  // 安卓返回键：同左上角的退出
  const exitRef = useRef(exit);
  exitRef.current = exit;
  useEffect(() => {
    const sub = addBackListener(() => {
      exitRef.current();
      return true;
    });
    return () => sub.remove();
  }, []);

  // 逐词复习：取到期列表，从该看的那一步开始。这一页的加载直接换成练习页，中间不经过今日复习的标签页
  const oneByOne = offAlready || view.phase === 'one-by-one';
  const oneByOneWord = (view.phase === 'one-by-one' ? view.words[0] : entry.words[0]) ?? null;
  const startOneByOne = (due: ReviewItem[] | null) => {
    if (leavingRef.current) return;
    leavingRef.current = true;
    const next = oneByOneWord ?? stillDue((due ?? []).map(({ word_id: id }) => id))[0];
    const review = due?.find(({ word_id: id }) => id === next);
    if (review) startWordReview(review, { still: true });
    // 都复习完了，或者列表没取到：今日复习那一页会说
    else router.replace('/today-review');
  };
  const startOneByOneRef = useRef(startOneByOne);
  startOneByOneRef.current = startOneByOne;
  useEffect(() => {
    if (!oneByOne || !hydrated) return;
    let alive = true;
    void fetchDueWords(userId).then(due => {
      if (alive) startOneByOneRef.current(due);
    });
    return () => {
      alive = false;
    };
  }, [oneByOne, hydrated, userId]);

  const content = () => {
    switch (view.phase) {
      case 'loading':
      case 'one-by-one':
        return (
          <Screen nav={<NavBar left={<NavIconButton kind="close" label={EXIT_LABEL} onPress={exit} />} />}>
            <Loading>Loading your review…</Loading>
          </Screen>
        );

      case 'failed':
        return (
          <Screen nav={<NavBar left={<NavIconButton kind="close" label={EXIT_LABEL} onPress={exit} />} />}>
            <LoadError title="Couldn’t load your review" onRetry={() => void actions?.retry()}>
              {view.reason === 'offline' ? 'Check your connection and\u00a0try\u00a0again.' : 'Something went wrong on our side. Try\u00a0again in\u00a0a\u00a0moment.'}
            </LoadError>
          </Screen>
        );

      case 'empty': {
        const done = reviewed.length > 0;
        const later = laterToday(view.nextReviewAt);
        const at = view.nextReviewAt ? formatReviewTime(view.nextReviewAt) : null;
        // 时间刚到、还没重取的那一下是 now：和没有一样写
        const next = at === 'now' ? null : at;
        const nextLine = next ? `Your next review is ${next}.` : null;
        if (view.note?.kind === 'elsewhere') {
          return <Message done title="You already finished these on another device" onHome={goHome} onExit={exit}>{nextLine ?? 'Come back tomorrow, or learn a new word now.'}</Message>;
        }
        return (
          <Message done={done && !later} title={!done ? (next && !later ? 'No reviews due today' : 'Nothing to review yet') : later ? 'Done for now' : 'Reviews done for today'} onHome={goHome} onExit={exit}>
            {nextLine ?? (done ? 'Come back tomorrow, or learn a new word now.' : 'Words you learn come back here for review.')}
          </Message>
        );
      }

      case 'material':
        return <ReviewMaterial view={view} data={data} exitLabel={EXIT_LABEL} onExit={exit} onContinue={() => actions?.next(view.key)} />;

      case 'question':
        return actions && (
          <ReviewQuestion
            view={view}
            actions={actions}
            word={data.word}
            fillMode={fillMode}
            onFillMode={mode => {
              setFillMode(mode);
              rememberFillMode(mode);
            }}
            exitLabel={EXIT_LABEL}
            onExit={exit}
            notice={notice}
            onNotice={setNotice}
          />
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
            onContrast={({ pairId, attempted }: ContrastLink) => leave(() => router.replace({
              pathname: '/confusable-words',
              params: { pair: String(pairId), from: 'review', ...(attempted ? { revisit: '1' } : {}) },
            }))}
          />
        );
    }
  };

  // 手一碰屏幕就算在学：隔很久没有动作的时间不算进学习时长（见 reviewRound/clock.ts）
  return <View style={styles.page} onTouchStart={noteReviewActivity}>{content()}</View>;
}

const styles = StyleSheet.create({
  page: { flex: 1 },
});
