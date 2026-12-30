import React, { useEffect, useRef } from 'react';
import LearningScreen from '@/components/app/LearningScreen';
import { Zh } from '@/components/app/PageTitle';
import { ExampleList } from '@/components/learning/WordBlocks';
import { useWordData } from '@/hooks/useWordData';
import { useLearningSession, useStudyingMark } from '@/src/context/LearningSessionContext';
import { hasNoPhrases, skipsCharacterPage, useLearningNavigation } from '@/src/hooks/useLearningNavigation';
import { useSwipeNavigation } from '@/src/hooks/useSwipeNavigation';
import NoWordNotice from '@/components/learning/NoWordNotice';
import WordNotes from '@/components/learning/WordNotes';
import { useLearningContext } from '@/src/context/LearningContext';
import { useComprehensiveTracking } from '@/hooks/useTimeTracking';
import { isRealWordForm } from '@/src/lib/wordForm';
import { missedWordPage, notesFrom } from '@/src/lib/wordNotes';

export default function Component() {
  const { session: learningSession, hydrated: sessionHydrated, restored: sessionRestored, serverStateLoaded, updateSession: updateLearningSession } = useLearningSession();
  const { word, loading, error, refresh: reloadWord } = useWordData({ initialWordId: learningSession.wordId ?? undefined });
  // 词显示出来了、就是学习位置里的那个：登记「正在学」（服务器位置重试才到、又是另一个词时不打断）
  useStudyingMark(word && word.id === learningSession.wordId ? word.id : null);
  // 单字词跳过字页（字页和词页内容一样）
  const noCharacterPage = skipsCharacterPage(word);
  // 没有搭配的词跳过搭配页
  const noPhrases = hasNoPhrases(word);
  const { previous, next, exit, leave, goTo } = useLearningNavigation('sentence', { skipCharacter: noCharacterPage, skipCollocation: noPhrases });
  const { userId } = useLearningContext();

  const tracking = useComprehensiveTracking({
    userId,
    // 没有学习词时不建会话（ready 要等词取到），这个 0 不会发出去
    wordId: learningSession.wordId ?? 0,
    moduleType: 'sentence',
    // 从今日复习进来再学一遍记为复习（辨析页同此），和第一次学习分开
    sessionType: learningSession.reviewMode ? 'review' : 'learning',
    initialLevel: learningSession.vksLevel ?? undefined,
    recommendationId: learningSession.recommendationId ?? undefined,
    // 等服务器状态恢复完再建会话：档位与推荐可能来自另一台设备
    // 还要等词取到：取不到（出错）时不建一条什么也没学的会话
    ready: sessionHydrated && sessionRestored && Boolean(word)
  });
  const { pageTracking, interactionTracking, trackEvent } = tracking;

  useEffect(() => {
    pageTracking.trackPageEnter('sentence-learning');
    return () => {
      pageTracking.trackPageLeave('sentence-learning');
    };
  }, [pageTracking]);

  // 等服务器上的学习位置真的取到了再记（serverStateLoaded）：提前记会把本地旧位置的时间刷成现在，另一台设备上的
  // 新进度随后到了会因为「比本地旧」被丢掉。没有学习词（页面显示的是兜底的默认词）不记
  // 页面上的词也要就是学习位置里的那个：学习位置刚换了词、新词还在加载（或加载失败）时，用户并没有看到它的这一步
  useEffect(() => {
    if (!sessionHydrated || !serverStateLoaded || !learningSession.wordId || word?.id !== learningSession.wordId) return;
    // 没有搭配的词从搭配页转过来的：这一轮本来从搭配页开始，改记为从例句页开始（同词页对单字词的做法）
    const fixEntry = noPhrases && learningSession.entryModule === 'collocation';
    updateLearningSession({ module: 'sentence', ...(fixEntry ? { entryModule: 'sentence' } : {}) });
  }, [sessionHydrated, serverStateLoaded, learningSession.wordId, word?.id, noPhrases, learningSession.entryModule, updateLearningSession]);

  // 只给学习位置里的那个词补写词形：换了身份或位置以后，旧请求取回的词、兜底的默认词都不能写进学习位置；
  // 没有汉字的占位词形（没有字表的词）也不写
  useEffect(() => {
    if (serverStateLoaded && word && learningSession.wordId === word.id && isRealWordForm(word.hanzi)) {
      updateLearningSession({ wordId: word.id, word: word.hanzi });
    }
  }, [serverStateLoaded, word, learningSession.wordId, updateLearningSession]);

  const handleNavigate = (direction: 'previous' | 'next') => {
    const target = direction === 'previous' ? previous : next;
    if (!target) return;
    interactionTracking.trackButtonClick(`navigate-${direction}`, target.label);
    trackEvent('module_navigate', 'sentence', { direction, to: target.key });
    goTo(target.key);
  };

  // 顶栏左边离开学习步骤，见 useLearningNavigation 的 exit
  const handleExit = () => {
    interactionTracking.trackButtonClick('navigate-exit', exit.label);
    trackEvent('module_navigate', 'sentence', { direction: 'exit', to: exit.path });
    void leave();
  };

  // 点上方的步骤直接跳过去
  const handleStepSelect = (key: string) => {
    interactionTracking.trackButtonClick('step-progress', key);
    trackEvent('module_navigate', 'sentence', { direction: 'step', to: key });
    goTo(key);
  };

  // 左滑 / → 下一步，右滑 / ← 上一步；词加载出来以后才能翻
  useSwipeNavigation(handleNavigate, Boolean(word));

  // 电脑上按空格听第一条
  const firstAudio = useRef<HTMLSpanElement>(null);

  // 学习位置恢复完还是空的：没有要学的词，回首页选，不拿 1 号词顶上（同 App）
  if (sessionHydrated && sessionRestored && !learningSession.wordId) return <NoWordNotice />;

  const status = !learningSession.wordId || loading ? 'loading' : error || !word ? 'error' : 'ready';

  return (
    <LearningScreen
      title={word && isRealWordForm(word.hanzi) ? <><Zh>{word.hanzi}</Zh> in {(word.examples?.length ?? 0) > 1 ? `${word.examples?.length} sentences` : 'a sentence'}</> : 'Sentences'}
      word={word}
      audio={firstAudio}
      module="sentence"
      entry={learningSession.entryModule}
      skipCharacter={noCharacterPage}
      skipCollocation={noPhrases}
      exitLabel={exit.label}
      onExit={handleExit}
      onStepSelect={handleStepSelect}
      onContinue={() => handleNavigate('next')}
      continueLabel="Start practice"
      status={status}
      loadingText="Loading example sentences…"
      errorTitle="Couldn’t load the example sentences"
      onRetry={reloadWord}
    >
      {word && <ExampleList word={word} audio={firstAudio} />}
      {/* 五级：自评说知道意思、从这一步或后面开始的，没看过词页上的这几句 */}
      {word && missedWordPage(learningSession.entryModule) && <WordNotes notes={notesFrom(word.notes)} className="mt-5 short:mt-4" />}
    </LearningScreen>
  );
}
