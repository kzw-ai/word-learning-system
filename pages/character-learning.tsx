import React, { useEffect } from "react";
import { useRouter } from "next/router";
import { WordHero, CharacterBreakdown } from "@/components/learning/WordBlocks";
import StepProgress from "@/components/learning/StepProgress";
import { Button } from "@/components/ui/button";
import { useWordData } from "@/hooks/useWordData";
import { useFollowingAway, useLearningSession, useStudyingMark } from "@/src/context/LearningSessionContext";
import { isSingleCharacter, useLearningNavigation } from "@/src/hooks/useLearningNavigation";
import { useSlideIn, useSwipeNavigation } from "@/src/hooks/useSwipeNavigation";
import SwipeHint from "@/components/learning/SwipeHint";
import NoWordNotice from "@/components/learning/NoWordNotice";
import { useLearningContext } from "@/src/context/LearningContext";
import { useComprehensiveTracking } from "@/hooks/useTimeTracking";
import { isRealWordForm } from '@/src/lib/wordForm';

export default function Component() {
  const { session: learningSession, hydrated: sessionHydrated, restored: sessionRestored, serverStateLoaded, updateSession: updateLearningSession } =
    useLearningSession();
  const { word, loading, error, refresh: reloadWord } = useWordData({
    initialWordId: learningSession.wordId ?? undefined,
  });
  // 单字词跳过字页（字页和词页内容一样）。只看学习位置里的那个词：学习位置刚恢复成另一个词的那一帧，
  // 取回的还是上一个词，不能按它判断
  const singleChar = Boolean(word && word.id === learningSession.wordId && isSingleCharacter(word));
  // 词显示出来了、就是学习位置里的那个（单字词要转去词页，不算在这里学）：登记「正在学」
  useStudyingMark(word && word.id === learningSession.wordId && !singleChar ? word.id : null);
  const { previous, next, exit, leave, goTo } = useLearningNavigation("character", { skipCharacter: singleChar });
  const { userId } = useLearningContext();
  const router = useRouter();

  const tracking = useComprehensiveTracking({
    userId,
    // 没有学习词时不建会话（ready 要等词取到），这个 0 不会发出去
    wordId: learningSession.wordId ?? 0,
    moduleType: 'character',
    // 从今日复习进来再学一遍记为复习（辨析页同此），和第一次学习分开
    sessionType: learningSession.reviewMode ? 'review' : 'learning',
    initialLevel: learningSession.vksLevel ?? undefined,
    recommendationId: learningSession.recommendationId ?? undefined,
    // 等服务器状态恢复完再建会话：档位与推荐可能来自另一台设备
    // 还要等词取到：取不到（出错）不建会话；单字词马上转去词页，不在字页多记一条极短的会话
    ready: sessionHydrated && sessionRestored && Boolean(word) && word?.id === learningSession.wordId && !singleChar
  });
  const { pageTracking, interactionTracking, trackEvent } = tracking;

  useEffect(() => {
    pageTracking.trackPageEnter('character-learning');
    return () => {
      pageTracking.trackPageLeave('character-learning');
    };
  }, [pageTracking]);

  // 等服务器上的学习位置真的取到了再记（serverStateLoaded）：提前记会把本地旧位置的时间刷成现在，另一台设备上的
  // 新进度随后到了会因为「比本地旧」被丢掉。没有学习词（页面显示的是兜底的默认词）不记
  // 这个词的数据取到了才知道是不是单字词：单字词转去词页，不记字页
  useEffect(() => {
    if (!sessionHydrated || !serverStateLoaded || !learningSession.wordId || word?.id !== learningSession.wordId || singleChar) return;
    updateLearningSession({ module: "character" });
  }, [sessionHydrated, serverStateLoaded, learningSession.wordId, word?.id, singleChar, updateLearningSession]);

  // 只给学习位置里的那个词补写词形：换了身份或位置以后，旧请求取回的词、兜底的默认词都不能写进学习位置；
  // 没有汉字的占位词形（没有字表的词）也不写
  useEffect(() => {
    if (serverStateLoaded && word && learningSession.wordId === word.id && isRealWordForm(word.hanzi)) {
      updateLearningSession({ wordId: word.id, word: word.hanzi });
    }
  }, [serverStateLoaded, word, learningSession.wordId, updateLearningSession]);

  // 单字词没有可拆的字，字页和词页内容一样：直接转到词页（入口页已经这样分流，这里接住推荐、复习等其他入口）。
  // 只跳不记：词页取到词的数据后自己记上 word，并把这一轮的入口从字页改成词页（进度条不显示被跳过的字页）。
  // 在这里先记的话，词页没打开成功时学习位置也已经变了
  // 服务器位置刚并进来、正要把这一页带去另一步时不跳：两次跳转会互相抢，可能停在词页而不是服务器记的那一步
  const followingAway = useFollowingAway(word?.id, 'character');
  useEffect(() => {
    // 等服务器位置恢复完（取到、失败或超时）再判断：本地旧的是单字词时提前跳走，服务器随后恢复出另一台设备上
    // 正在学的多字词，字页就被跳过了（同 App 字页）
    if (!singleChar || !sessionRestored || followingAway) return;
    router.replace('/word-learning');
  }, [singleChar, sessionRestored, followingAway, router]);

  const handleNavigate = (direction: "previous" | "next") => {
    const target = direction === "previous" ? previous : next;
    if (!target) return;
    interactionTracking.trackButtonClick(`navigate-${direction}`, target.label);
    trackEvent('module_navigate', 'character', { direction, to: target.key });
    goTo(target.key);
  };

  // 没有上一步（这是第一步）：左上角离开学习步骤，见 useLearningNavigation 的 exit
  const handleExit = () => {
    interactionTracking.trackButtonClick('navigate-exit', exit.label);
    trackEvent('module_navigate', 'character', { direction: 'exit', to: exit.path });
    void leave();
  };

  // 点上方的步骤直接跳过去
  const handleStepSelect = (key: string) => {
    interactionTracking.trackButtonClick('step-progress', key);
    trackEvent('module_navigate', 'character', { direction: 'step', to: key });
    goTo(key);
  };

  // 左滑 / → 下一步，右滑 / ← 上一步；词加载出来以后才能翻
  useSwipeNavigation(handleNavigate, Boolean(word));
  const slideIn = useSlideIn();

  const renderBody = () => {
    // 单字词马上会转到词页：不先闪一下字页的内容
    if (!learningSession.wordId || loading || singleChar) {
      return (
        <div className="flex-1 p-3 flex flex-col justify-center items-center text-gray-500 text-sm">
          Loading characters…
        </div>
      );
    }

    if (error || !word) {
      return (
        <div className="flex-1 p-3 flex flex-col justify-center items-center text-sm text-center gap-3">
          <p className="text-red-600" role="alert">Couldn't load the characters. Check your connection and try again.</p>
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
        <div className="space-y-4 pb-6">
          <div className="glass-panel p-6 short:p-4 rounded-3xl shadow-lg border border-white/60 relative overflow-hidden">
            <div className="absolute top-0 right-0 w-32 h-32 bg-indigo-100 rounded-full mix-blend-multiply filter blur-2xl opacity-50 pointer-events-none -mr-10 -mt-10"></div>
            <div className="relative z-10 space-y-6 short:space-y-4">
              <WordHero word={word} />
              <CharacterBreakdown word={word} />
            </div>
          </div>
        </div>
      </div>

        {/* 底部 CONTINUE 按钮，与全站主色（indigo-purple 渐变）统一 */}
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
                variant="ghost"
                size="sm"
                className="h-9 px-3 rounded-xl bg-white/80 hover:bg-white border border-slate-200/70 shadow-sm text-indigo-700 text-sm font-semibold"
                onClick={() => (previous ? handleNavigate("previous") : handleExit())}
              >
                ← {previous ? previous.label : exit.label}
              </Button>
              <h1 className="text-xl font-extrabold text-slate-900 tracking-tight leading-none pt-1">
                Characters
              </h1>
              <Button
                variant="ghost"
                size="sm"
                disabled={!next}
                className="h-9 px-3 rounded-xl bg-white/80 hover:bg-white border border-slate-200/70 shadow-sm text-indigo-700 text-sm font-semibold"
                onClick={() => handleNavigate("next")}
              >
                {next ? next.label : "Finish"} →
              </Button>
            </div>
            <div className="mt-3">
              <StepProgress current="character" entry={learningSession.entryModule} skipCharacter={singleChar} ready={Boolean(word)} onSelect={handleStepSelect} />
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
