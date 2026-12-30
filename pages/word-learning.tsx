import React, { useEffect, useRef } from 'react';
import LearningScreen from '@/components/app/LearningScreen';
import { CharacterBreakdown, DefinitionBlock, HowToWrite, WordBuilds, WordHero } from '@/components/learning/WordBlocks';
import { useWordData } from '@/hooks/useWordData';
import { useLearningSession, useStudyingMark } from '@/src/context/LearningSessionContext';
import { hasNoPhrases, isSingleCharacter, skipsCharacterPage, useLearningNavigation } from '@/src/hooks/useLearningNavigation';
import { useSwipeNavigation } from '@/src/hooks/useSwipeNavigation';
import NoWordNotice from '@/components/learning/NoWordNotice';
import WordNote from '@/components/learning/WordNote';
import WordNotes from '@/components/learning/WordNotes';
import { useLearningContext } from '@/src/context/LearningContext';
import { useComprehensiveTracking } from '@/hooks/useTimeTracking';
import { isRealWordForm } from '@/src/lib/wordForm';
import { notesFrom } from '@/src/lib/wordNotes';

export default function Component() {
  const { session: learningSession, hydrated: sessionHydrated, restored: sessionRestored, serverStateLoaded, updateSession: updateLearningSession } = useLearningSession();
  const { userId } = useLearningContext();
  const { word, loading, error, refresh: reloadWord } = useWordData({ initialWordId: learningSession.wordId ?? undefined });
  // 词显示出来了、就是学习位置里的那个：登记「正在学」（服务器位置重试才到、又是另一个词时不打断）
  useStudyingMark(word && word.id === learningSession.wordId ? word.id : null);
  // 单字词跳过字页（字页和词页内容一样；一、二级的字有讲解，不跳），字全学过的词也跳过。词还没取到、取不到（或还是上一个词）时先按学习位置
  // 里的词形判断：不然取不到词时步骤条上的「Characters」能点，会去没有内容的字页。这一轮记着是从字页开始的，就是有字页
  const noCharacterPage = word && word.id === learningSession.wordId
    ? skipsCharacterPage(word)
    : Array.from(learningSession.word ?? '').length === 1 && learningSession.entryModule !== 'character';
  // 没有搭配的词跳过搭配页
  const noPhrases = hasNoPhrases(word);
  const { previous, next, exit, leave, goTo } = useLearningNavigation('word', { skipCharacter: noCharacterPage, skipCollocation: noPhrases });

  const tracking = useComprehensiveTracking({
    userId,
    // 没有学习词时不建会话（ready 要等词取到），这个 0 不会发出去
    wordId: learningSession.wordId ?? 0,
    moduleType: 'word',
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
    pageTracking.trackPageEnter('word-learning');
    return () => {
      pageTracking.trackPageLeave('word-learning');
    };
  }, [pageTracking]);

  // 等服务器上的学习位置真的取到了再记（serverStateLoaded）：提前记会把本地旧位置的时间刷成现在，另一台设备上的
  // 新进度随后到了会因为「比本地旧」被丢掉。没有学习词（页面显示的是兜底的默认词）不记
  // 页面上的词也要就是学习位置里的那个：学习位置刚换了词、新词还在加载（或加载失败）时，用户并没有看到它的这一步
  useEffect(() => {
    if (!sessionHydrated || !serverStateLoaded || !learningSession.wordId || word?.id !== learningSession.wordId) return;
    // 单字词、字全学过的词从字页转过来的：这一轮本来从字页开始，改记为从词页开始（进度条不显示被跳过的字页）
    const fixEntry = noCharacterPage && learningSession.entryModule === 'character';
    updateLearningSession({ module: 'word', ...(fixEntry ? { entryModule: 'word' } : {}) });
  }, [sessionHydrated, serverStateLoaded, learningSession.wordId, word?.id, noCharacterPage, learningSession.entryModule, updateLearningSession]);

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
    trackEvent('module_navigate', 'word', { direction, to: target.key });
    goTo(target.key);
  };

  // 顶栏左边离开学习步骤，见 useLearningNavigation 的 exit
  const handleExit = () => {
    interactionTracking.trackButtonClick('navigate-exit', exit.label);
    trackEvent('module_navigate', 'word', { direction: 'exit', to: exit.path });
    void leave();
  };

  // 点上方的步骤直接跳过去
  const handleStepSelect = (key: string) => {
    interactionTracking.trackButtonClick('step-progress', key);
    trackEvent('module_navigate', 'word', { direction: 'step', to: key });
    goTo(key);
  };

  // 左滑 / → 下一步，右滑 / ← 上一步；词加载出来以后才能翻
  useSwipeNavigation(handleNavigate, Boolean(word));
  // 电脑上按空格听这个词
  const heroAudio = useRef<HTMLSpanElement>(null);

  // 学习位置恢复完还是空的：没有要学的词，回首页选，不拿 1 号词顶上（同 App）
  if (sessionHydrated && sessionRestored && !learningSession.wordId) return <NoWordNotice />;

  const status = !learningSession.wordId || loading ? 'loading' : error || !word ? 'error' : 'ready';

  return (
    <LearningScreen
      word={word}
      audio={heroAudio}
      module="word"
      entry={learningSession.entryModule}
      skipCharacter={noCharacterPage}
      skipCollocation={noPhrases}
      exitLabel={exit.label}
      onExit={handleExit}
      onStepSelect={handleStepSelect}
      onContinue={() => handleNavigate('next')}
      status={status}
      loadingText="Loading the word…"
      errorTitle="Couldn’t load the word"
      onRetry={reloadWord}
    >
      {word && (
        // 横过来的手机：左边大字，右边释义和逐字拆解（单字词是怎么写）
        <div className="flex-1 flex flex-col gap-5 short:gap-4 flat:grid flat:grid-cols-2">
          <WordHero word={word} audio={heroAudio} />
          <div className="flex flex-col gap-5 short:gap-4">
            <DefinitionBlock word={word} />
            <WordNote word={word} />
            <WordNotes notes={notesFrom(word.notes)} />
            {/* 单字词拆不出字，又跳过了字页：在这里看怎么写。有字页的（一、二级）已经在那里看过 */}
            {isSingleCharacter(word) && skipsCharacterPage(word) && <HowToWrite key={word.id} character={word.hanzi} />}
            {isSingleCharacter(word) ? <WordBuilds word={word} /> : <CharacterBreakdown word={word} />}
          </div>
        </div>
      )}
    </LearningScreen>
  );
}
