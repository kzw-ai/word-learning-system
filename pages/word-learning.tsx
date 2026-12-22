import React, { useEffect } from 'react';
import { WordHero, DefinitionBlock, CharacterBreakdown, RecapSection } from "@/components/learning/WordBlocks";
import StepProgress from "@/components/learning/StepProgress";
import { Button } from "@/components/ui/button";
import { useWordData } from '@/hooks/useWordData';
import { useLearningSession, useStudyingMark } from '@/src/context/LearningSessionContext';
import { isSingleCharacter, useLearningNavigation } from '@/src/hooks/useLearningNavigation';
import { useSlideIn, useSwipeNavigation } from '@/src/hooks/useSwipeNavigation';
import SwipeHint from '@/components/learning/SwipeHint';
import NoWordNotice from '@/components/learning/NoWordNotice';
import { useLearningContext } from '@/src/context/LearningContext';
import { useComprehensiveTracking } from '@/hooks/useTimeTracking';
import { isRealWordForm } from '@/src/lib/wordForm';

export default function Component() {
  const { session: learningSession, hydrated: sessionHydrated, restored: sessionRestored, serverStateLoaded, updateSession: updateLearningSession } = useLearningSession();
  const { userId } = useLearningContext();
  const { word, loading, error, refresh: reloadWord } = useWordData({ initialWordId: learningSession.wordId ?? undefined });
  // 词显示出来了、就是学习位置里的那个：登记「正在学」（服务器位置重试才到、又是另一个词时不打断）
  useStudyingMark(word && word.id === learningSession.wordId ? word.id : null);
  // 单字词跳过字页（字页和词页内容一样）。词还没取到、取不到（或还是上一个词）时先按学习位置里的词形判断：
  // 不然单字词左上角先闪一下「← Characters」，取不到词时点它会去字页
  const singleChar = word && word.id === learningSession.wordId
    ? isSingleCharacter(word)
    : Array.from(learningSession.word ?? '').length === 1;
  const { previous, next, exit, leave, goTo } = useLearningNavigation('word', { skipCharacter: singleChar });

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
    // 单字词从字页转过来的：这一轮本来从字页开始，改记为从词页开始（进度条不显示被跳过的字页）
    const fixEntry = singleChar && learningSession.entryModule === 'character';
    updateLearningSession({ module: 'word', ...(fixEntry ? { entryModule: 'word' } : {}) });
  }, [sessionHydrated, serverStateLoaded, learningSession.wordId, word?.id, singleChar, learningSession.entryModule, updateLearningSession]);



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

  // 没有上一步（单字词从这一步开始）：左上角离开学习步骤，见 useLearningNavigation 的 exit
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
  const slideIn = useSlideIn();

  const renderBody = () => {
    if (!learningSession.wordId || loading) {
      return (
        <div className="flex-1 p-3 flex flex-col justify-center items-center text-gray-500 text-sm">
          Loading the word…
        </div>
      );
    }

    if (error || !word) {
      return (
        <div className="flex-1 p-3 flex flex-col justify-center items-center text-sm text-center gap-3">
          <p className="text-red-600" role="alert">Couldn't load the word. Check your connection and try again.</p>
          <button
            type="button"
            onClick={reloadWord}
            className="h-9 px-4 rounded-xl bg-white border border-slate-200 shadow-sm text-indigo-700 text-sm font-semibold hover:bg-indigo-50"
          >
            Try again
          </button>
        </div>
      );
    }

    return (
      <>
      <div className={`flex-1 min-h-0 px-5 overflow-y-auto custom-scrollbar scroll-fade relative z-20 ${slideIn}`}>
        <div className="flex-1 space-y-4 pb-6">
          
          <div className="glass-panel p-6 short:p-4 rounded-3xl shadow-lg border border-white/60 relative overflow-hidden">
            <div className="absolute top-0 right-0 w-32 h-32 bg-indigo-100 rounded-full mix-blend-multiply filter blur-2xl opacity-50 pointer-events-none -mr-10 -mt-10"></div>
            <div className="relative z-10 space-y-6 short:space-y-4">
              <WordHero word={word} />
              <DefinitionBlock word={word} />
            </div>
          </div>
          {/* 前面步骤的内容折叠在这里，跳级进来的学习者也能补看 */}
          {/* 单字词没有可拆的字，不重复显示 */}
          {!singleChar && (
            <RecapSection labels={["Characters"]} onOpen={() => trackEvent('recap_open', 'word', { sections: ['characters'] })}>
              <CharacterBreakdown word={word} />
            </RecapSection>
          )}
        </div>
      </div>

        {/* 底部按钮区域保持为单大绿色 CONTINUE 按钮以符合原型图 */}
        {/* 贴底栏在滚动区外面（同今日复习页）：全宽贴住屏幕底边，按钮和上面的卡片左右对齐，内容在它上面滚动 */}
        <div className="shrink-0 relative bg-slate-100/95 backdrop-blur-sm border-t border-slate-200/70 shadow-[0_-8px_16px_-12px_rgba(15,23,42,0.25)] pt-3 z-30 px-5 pb-[calc(env(safe-area-inset-bottom)+1rem)] short:pb-[calc(env(safe-area-inset-bottom)+0.75rem)]">
          <SwipeHint />
          <Button
              className="w-full h-12 rounded-2xl border-none shadow-md shadow-indigo-500/20 bg-gradient-to-r from-indigo-600 to-violet-600 hover:from-indigo-500 hover:to-violet-500 active:scale-[0.99] text-white font-bold tracking-wider text-base transition-all duration-200"
              onClick={() => handleNavigate("next")}
            >
              CONTINUE
          </Button>
        </div>
      </>
    );
  };

  // 学习位置恢复完还是空的：没有要学的词，回首页选，不拿 1 号词顶上（同 App）
  if (sessionHydrated && sessionRestored && !learningSession.wordId) return <NoWordNotice />;

  return (
    <div className="flex items-center justify-center min-h-[100dvh] bg-gray-50">
      <div className="w-full max-w-[430px] h-[100dvh] overflow-hidden modern-gradient-bg relative">
        <div className="h-full pt-[calc(env(safe-area-inset-top)+1rem)] flex flex-col relative z-20">
          <div className="px-5 mb-3">
            <div className="flex justify-between items-center">
              <Button
                className="h-9 px-3 rounded-xl bg-white/80 hover:bg-white border border-slate-200/70 shadow-sm text-indigo-700 text-sm font-semibold"
                variant="ghost"
                onClick={() => (previous ? handleNavigate('previous') : handleExit())}
              >
                ← {previous ? previous.label : exit.label}
              </Button>
              <h1 className="text-xl font-extrabold text-slate-900 tracking-tight leading-none pt-1">Word</h1>
              <Button
                className="h-9 px-3 rounded-xl bg-white/80 hover:bg-white border border-slate-200/70 shadow-sm text-indigo-700 text-sm font-semibold"
                variant="ghost"
                disabled={!next}
                onClick={() => handleNavigate('next')}
              >
                {next ? next.label : 'Finish'} →
              </Button>
            </div>
            <div className="mt-3">
              <StepProgress current="word" entry={learningSession.entryModule} skipCharacter={singleChar} ready={Boolean(word)} onSelect={handleStepSelect} />
            </div>
          </div>
          
          {renderBody()}

          {/* Decorative blurs */}
          <div className="absolute top-1/3 -right-12 w-48 h-48 bg-indigo-300 rounded-full mix-blend-multiply filter blur-3xl opacity-20 pointer-events-none z-10"></div>
          <div className="absolute bottom-1/3 -left-12 w-48 h-48 bg-purple-300 rounded-full mix-blend-multiply filter blur-3xl opacity-20 pointer-events-none z-10"></div>
        </div>
      </div>
    </div>
  );
}
