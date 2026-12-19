import React, { useState, useEffect, useMemo, useRef } from 'react';
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import { Battery, Signal, Wifi } from 'lucide-react';
import { useRouter } from 'next/router';
import { useComprehensiveTracking } from '@/hooks/useTimeTracking';
import { authenticatedFetch, sendRecommendationFeedback } from '@/src/lib/authClient';
import { isIdentityCurrent, useLearningContext } from '@/src/context/LearningContext';
import { guestDisplayName, isGuestId, safeGetItem } from '@/src/lib/guestIdentity';
import { getLoginItem } from '@/src/lib/loginStore';
import { reviewedToday, todayReviewKey, useLearningSession } from '@/src/context/LearningSessionContext';
import { formatReviewTime } from '@/src/lib/reviewTime';
import { fetchWord } from '@/src/lib/apiClient';
import type { WordResponse } from '@/src/lib/types';
import { isRealWordForm } from '@/src/lib/wordForm';

const DEFAULT_WORD_ID = 1;
// 有到期复习时选了「学新词」：当天不再问（记日期，和今日复习用同一个日期口径）
const REVIEW_FIRST_SKIPPED_KEY = 'review-first-skipped';
const DEFAULT_WORD_NAME = '发生';

const moduleRouteMap: Record<string, { path: string; label: string }> = {
  character: { path: '/character-learning', label: 'Characters' },
  word: { path: '/word-learning', label: 'Word' },
  word_learning: { path: '/word-learning', label: 'Word' },
  collocation: { path: '/collocation-learning', label: 'Collocations' },
  collocation_learning: { path: '/collocation-learning', label: 'Collocations' },
  sentence: { path: '/sentence-learning', label: 'Sentences' },
  sentence_learning: { path: '/sentence-learning', label: 'Sentences' },
  exercise: { path: '/exercise', label: 'Practice' },
  review: { path: '/exercise', label: 'Review' },
  urgent_review: { path: '/exercise', label: 'Urgent review' },
  scheduled_review: { path: '/exercise', label: 'Scheduled review' },
  explore_learning: { path: '/word-learning', label: 'Explore' },
  new_learning: { path: '/word-learning', label: 'New word' },
};

interface RecommendationResolution {
  path: string;
  label: string;
  moduleKey: string;
}

const resolveModuleRoute = (moduleName: string | undefined, fallbackPath: string, fallbackLabel: string): RecommendationResolution => {
  const normalized = (moduleName || '').toLowerCase();
  const match = moduleRouteMap[normalized];
  if (match) {
    return { path: match.path, label: match.label, moduleKey: normalized };
  }
  // 认不出模块名时按回退路径反查，不能一律记成 word（会话里的模块就和实际页面对不上）
  const fallbackKey = Object.keys(moduleRouteMap).find((key) => moduleRouteMap[key].path === fallbackPath);
  return { path: fallbackPath, label: fallbackLabel, moduleKey: fallbackKey ?? 'word' };
};

// 换了身份（登录失效退回访客等）整页重建：推荐的词、页面上的选择、「用户手选过」都是上一个身份的，
// 不能带着它们以新身份点「继续」（同首页 HomeBody key={userId}）
export default function Component() {
  const { userId } = useLearningContext();
  return <EntranceBody key={userId} />;
}

function EntranceBody() {
  const { session: learningSession, hydrated: sessionHydrated, updateSession: updateLearningSession } = useLearningSession();

  const [selectedOption, setSelectedOption] = useState('');
  const [pageStartTime] = useState(new Date());
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [recommendationMessage, setRecommendationMessage] = useState<string | null>(null);
  const [recommendationError, setRecommendationError] = useState<string | null>(null);
  // 本次要测评的目标词：由推荐引擎决定（挂载后加载，初始用默认词保证水合一致）
  const [targetWord, setTargetWord] = useState<{ id: number; word: string; recommendationId?: number } | null>(null);
  // 推荐引擎说暂时没有任务（新词学完、复习未到期）：不再拿默认词来问，显示下次复习时间（UTC 字符串，可能为空）
  const [caughtUp, setCaughtUp] = useState<{ nextReviewAt: string | null } | null>(null);
  // 推荐请求结束（拿到词、暂无任务或失败）以后才建学习会话：之前不知道问的是哪个词，会话会记到默认词上
  const [recommendationSettled, setRecommendationSettled] = useState(false);
  // 取不到推荐（断网、超时、服务出错）：不再拿默认词「发生」顶上让人自评，给出重试
  const [recommendationFailed, setRecommendationFailed] = useState(false);
  const [recommendationRetry, setRecommendationRetry] = useState(0);
  // 学过的词数（有学习进度的词）；看板接口给的，取不到时不显示
  const [wordsStudied, setWordsStudied] = useState<number | null>(null);
  // 今天到期要复习的词数（今天已复习过的不算）；null = 还没取到
  const [dueCount, setDueCount] = useState<number | null>(null);
  // 有到期复习时，先让学习者选「先复习」还是「学新词」；选过学新词的当天不再问
  const [reviewChoiceMade, setReviewChoiceMade] = useState(false);
  useEffect(() => {
    if (safeGetItem(REVIEW_FIRST_SKIPPED_KEY) === todayReviewKey()) setReviewChoiceMade(true);
  }, []);
  const router = useRouter();
  const { userId, availableUsers } = useLearningContext();

  const currentUser = useMemo(() => availableUsers.find(user => user.userId === userId), [availableUsers, userId]);
  const isGuest = isGuestId(userId);
  // 登录用户显示用户名；访客显示由 ID 推出的固定名字
  const displayName = useMemo(() => {
    // 身份确定前（服务端渲染与客户端首帧）一律不显示，两边才一致，不会水合报错
    if (!userId) return null;
    if (currentUser?.username) return currentUser.username;
    if (isGuest) return guestDisplayName(userId);
    return getLoginItem('username');
  }, [currentUser, isGuest, userId]);

  const lastModuleLabel = useMemo(() => {
    const moduleKey = currentUser?.lastSession?.moduleType?.toLowerCase();
    if (!moduleKey) {
      return null;
    }
    return moduleRouteMap[moduleKey]?.label ?? currentUser?.lastSession?.moduleType;
  }, [currentUser]);

  const tracking = useComprehensiveTracking({
    userId,
    // 自评问的是哪个词就记哪个词；推荐没拿到、页面退回去问默认词时记默认词。暂无任务时不问，也不建会话
    wordId: targetWord?.id ?? DEFAULT_WORD_ID,
    moduleType: 'entrance',
    sessionType: 'learning',
    // 取到了要问的词才建会话：取推荐失败时不给默认词记一节自评
    ready: recommendationSettled && !caughtUp && Boolean(targetWord)
  });

  const { pageTracking, interactionTracking, trackEvent, updateConfig, endSession } = tracking;
  const { trackPageEnter, trackPageLeave, trackNavigation } = pageTracking;
  const { trackSelectionChange, trackButtonClick } = interactionTracking;

  // 自评是对页面上问的这个词的。只有会话里正是这个词时才预选它已有的档位；
  // 推荐的词晚到、换掉了页面上的词时，之前的选择作废，要重新选。词还没取到时没有要问的词（不拿 1 号词占位：
  // 本机旧的学习位置恰好是 1 号词时会带出它的档位；取到词之前的选择也不算数）
  const askedWordId = targetWord?.id ?? null;
  // 用户已经在这个词上手动选过：学习位置随后变了（服务器上的学习位置晚到）也不动这个选择，换了要问的词才重新预选
  const pickedForRef = useRef<number | null>(null);
  useEffect(() => {
    // 手选的是别的词（要问的词换过了）：那个选择对这个词不算
    if (pickedForRef.current !== null && pickedForRef.current !== askedWordId) pickedForRef.current = null;
    if (askedWordId !== null && pickedForRef.current === askedWordId) return;
    setSelectedOption(askedWordId !== null && learningSession.wordId === askedWordId ? learningSession.vksLevel ?? '' : '');
  }, [askedWordId, learningSession.wordId, learningSession.vksLevel]);

  // 从推荐引擎获取本次学习的目标词。从看板点「开始」学新词时，看板已经拿到推荐并写进会话，
  // 地址里带着 wordId：直接问这个词，不再请求一次（否则多一条推荐记录，采纳记到另一条上）
  const passedWordId = Number(router.query.wordId) || null;
  useEffect(() => {
    // 本机的学习位置读出来以前不判断：还没读出时会话是空的，地址里带的 wordId 对不上，会白要一条新推荐（同 App）
    if (!userId || !router.isReady || !sessionHydrated) return;
    // 已有的词形要是真的汉字词形：别的页面以前可能把没有字表的词的占位文字（Word）写进了学习位置
    if (passedWordId && learningSession.wordId === passedWordId && isRealWordForm(learningSession.word)) {
      setTargetWord({ id: passedWordId, word: learningSession.word, recommendationId: learningSession.recommendationId ?? undefined });
      setRecommendationSettled(true);
      return;
    }
    let cancelled = false;
    // 学习位置里只有词号、没有词形（另一台设备只写了词号）：问的还是这个词，按词号取它，不另要一条推荐（会换成别的词）
    if (passedWordId && learningSession.wordId === passedWordId) {
      const recommendationId = learningSession.recommendationId ?? undefined;
      fetchWord(passedWordId)
        .then((raw: WordResponse) => {
          if (cancelled) return;
          // 只认真的词形：没有字表的词，取词接口没有汉字，不能拿占位的英文当词问
          const word = raw.hanzi || (raw.characters ?? []).map(c => c.character).join('');
          if (isRealWordForm(word)) setTargetWord({ id: passedWordId, word, recommendationId });
          else setRecommendationFailed(true);
        })
        .catch(() => {
          if (!cancelled) setRecommendationFailed(true);
        })
        .finally(() => {
          if (!cancelled) setRecommendationSettled(true);
        });
      return () => {
        cancelled = true;
      };
    }
    // 这一页只问新词：有到期复习时推荐引擎默认先推复习，那是学过的词，不能当新词再自评一次
    const context = encodeURIComponent(JSON.stringify({ new_only: true }));
    authenticatedFetch(`/api/adaptive/recommendation/${userId}?context=${context}`, { cache: 'no-cache' })
      .then(resp => resp.json())
      .then(result => {
        if (cancelled) return;
        if (!result.success || !result.data) {
          setRecommendationFailed(true);
          return;
        }
        const { word_id: wordId, word, recommendationId, type, next_review_at: nextReviewAt } = result.data;
        // 词形要有汉字：推荐引擎不可用时的简化推荐以前会拿拼音当词形
        if (wordId && isRealWordForm(word)) {
          setTargetWord({ id: wordId, word, recommendationId });
        } else if (type === 'all_caught_up') {
          setCaughtUp({ nextReviewAt: nextReviewAt ?? null });
        } else {
          setRecommendationFailed(true);
        }
      })
      .catch(() => {
        // 取不到就说取不到：以前退回默认的 1 号词，学习者会去学一个可能学过、也可能不是所选等级的词
        if (!cancelled) setRecommendationFailed(true);
      })
      .finally(() => {
        if (!cancelled) setRecommendationSettled(true);
      });
    return () => {
      cancelled = true;
    };
    // 会话里的词只在进页时读一次：之后点「继续」写会话，不能因此重新取推荐
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userId, router.isReady, passedWordId, sessionHydrated, recommendationRetry]);

  useEffect(() => {
    if (!userId) return;
    let cancelled = false;
    authenticatedFetch(`/api/analytics/user/${userId}/dashboard`, { cache: 'no-cache' })
      .then(resp => resp.json())
      .then(result => {
        const studied = result?.data?.overallProgress?.studiedWords;
        if (!cancelled && result.success && typeof studied === 'number') setWordsStudied(studied);
      })
      .catch(() => {
        /* 取不到就不显示 */
      });
    return () => {
      cancelled = true;
    };
  }, [userId]);

  useEffect(() => {
    if (!userId) return;
    let cancelled = false;
    authenticatedFetch(`/api/review/user/${userId}/due?limit=200`, { cache: 'no-cache' })
      .then(resp => resp.json())
      .then(result => {
        if (cancelled || !result.success || !Array.isArray(result.data)) return;
        const done = reviewedToday(learningSession);
        setDueCount(result.data.filter((r: { word_id: number }) => !done.includes(r.word_id)).length);
      })
      .catch(() => {
        /* 取不到就不问，直接自评 */
      });
    return () => {
      cancelled = true;
    };
    // 进页时取一次
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userId]);

  // 从今日复习进来（复习模式）本来就在复习，不再问
  const askReviewFirst = !reviewChoiceMade && !learningSession.reviewMode && (dueCount ?? 0) > 0;
  const chooseReviewFirst = (choice: 'review' | 'new') => {
    trackEvent('review_first_choice', 'entrance', { choice, dueCount });
    if (choice === 'review') {
      router.push('/today-review');
      return;
    }
    try {
      localStorage.setItem(REVIEW_FIRST_SKIPPED_KEY, todayReviewKey());
    } catch {
      /* 存不了就只在这一页有效 */
    }
    setReviewChoiceMade(true);
  };

  useEffect(() => {
    updateConfig({ userId });
  }, [userId, updateConfig]);

  useEffect(() => {
    // 追踪器等推荐结果出来才建（见上），进页和「开始自评」要等它建好再记
    // 真取到了要问的词才算开始自评（取不到、都学完了时不记；点 Try again 取到以后再记一次就是唯一的一次）
    if (!recommendationSettled || !targetWord || caughtUp) return;
    trackPageEnter('word-learning-entrance');
    trackEvent('vks_test_start', 'entrance', {
      word: targetWord?.word ?? DEFAULT_WORD_NAME,
      startTime: pageStartTime.toISOString(),
      userId
    });

    return () => {
      trackPageLeave('word-learning-entrance');
    };
  }, [trackEvent, trackPageEnter, trackPageLeave, userId, pageStartTime, recommendationSettled, targetWord, caughtUp]);

  const handleOptionChange = (value: string) => {
    trackSelectionChange('vks-level', selectedOption, value);

    if (selectedOption && selectedOption !== value) {
      trackEvent('option_change', 'vks-radio', {
        from: selectedOption,
        to: value,
        hesitation: true
      });
    }

    // 只改页面上的选择；点「继续」时连同词一起写进会话。此前选择时就写，
    // 会话里还是上一个词，档位就先记到了上一个词上
    pickedForRef.current = askedWordId;
    setSelectedOption(value);
    setRecommendationMessage(null);
    setRecommendationError(null);
  };

  const learningOptions = [
    { value: 'A', module: 'character', text: 'I have never seen this word.', path: '/character-learning', label: 'Characters' },
    { value: 'B', module: 'word', text: "I don't know what it means.", path: '/word-learning', label: 'Word' },
    { value: 'C', module: 'collocation', text: "I know what it means, but not which words go with it.", path: '/collocation-learning', label: 'Collocations' },
    { value: 'D', module: 'sentence', text: "I know which words go with it, but I can't use it in a sentence yet.", path: '/sentence-learning', label: 'Sentences' },
    { value: 'E', module: 'exercise', text: 'I can use it in a sentence.', path: '/exercise', label: 'Practice' }
  ];

  // 每次点「继续」记一个编号；开始别的跳转、离开这一页时编号作废，等完结束会话的旧操作就不再跳
  const submitRef = useRef(0);
  useEffect(() => {
    const leave = () => {
      submitRef.current += 1;
    };
    router.events.on('routeChangeStart', leave);
    return () => {
      router.events.off('routeChangeStart', leave);
      leave();
    };
  }, [router.events]);

  const handleContinue = async () => {
    trackButtonClick('continue-button', 'CONTINUE', {
      selectedOption,
      timeToDecision: Date.now() - pageStartTime.getTime()
    });

    // 还没取到要问的词（按钮本来就不可点，这里兜底）
    if (!targetWord) return;

    if (!selectedOption) {
      trackEvent('validation_error', 'continue-button', {
        error: 'no_option_selected'
      });
      alert('Please choose an answer first');
      return;
    }

    const selectedLearning = learningOptions.find(option => option.value === selectedOption);
    if (!selectedLearning) {
      alert('Something went wrong with your choice. Please try again.');
      return;
    }

    setIsSubmitting(true);
    setRecommendationError(null);
    const submission = ++submitRef.current;

    // 学的是页面上问的那个词：进页时推荐引擎给的词，没拿到推荐时是默认词。
    // 入口模块由所选档位决定（与后端的 VKS→模块对照表相同），不再请求第二次推荐：
    // 第二次请求会让引擎另挑一个词，自评档位就记到了没问过的词上，还多一条对不上的推荐日志
    const resolvedWordId = targetWord?.id ?? DEFAULT_WORD_ID;
    const resolvedWord = targetWord?.word ?? DEFAULT_WORD_NAME;
    // 单字词（如「得」）拆不出字，字页和词页内容一样：选 A 的也从词页开始（档位仍记 A，复习次数不变）
    const singleChar = Array.from(resolvedWord).length === 1;
    const resolvedModule = singleChar && selectedLearning.module === 'character'
      ? resolveModuleRoute('word', '/word-learning', 'Word')
      : resolveModuleRoute(selectedLearning.module, selectedLearning.path, selectedLearning.label);
    const recommendationId = targetWord?.recommendationId ?? null;
    setRecommendationMessage(`Starting with ${resolvedModule.label} · ${resolvedWord}`);

    try {
      trackEvent('vks_test_complete', 'entrance', {
        selectedLevel: selectedOption,
        selectedPath: selectedLearning.path,
        resolvedPath: resolvedModule.path,
        resolvedModule: resolvedModule.moduleKey,
        recommendationId,
        decisionTime: Date.now() - pageStartTime.getTime(),
        totalTime: Date.now() - pageStartTime.getTime(),
        userId
      });

      updateConfig({ wordId: resolvedWordId, moduleType: resolvedModule.moduleKey });

      // 照推荐的词开始学了
      sendRecommendationFeedback(userId, recommendationId, true, `${resolvedModule.moduleKey}:${resolvedWordId}`);

      updateLearningSession({
        wordId: resolvedWordId,
        word: resolvedWord,
        module: resolvedModule.moduleKey,
        entryModule: resolvedModule.moduleKey,
        vksLevel: selectedOption,
        recommendationId,
        reviewMode: null,
        // 用户主动确认：即使内容与原来相同也要刷新时间戳，不能被稍后到的服务器旧状态覆盖
        lastUpdated: new Date().toISOString()
      });

      await endSession(true);
      // 等结束会话的这段时间里离开了这一页（点了看板、复习，或者后退）、换了身份：不再把人拉回学习流程
      if (submitRef.current !== submission || !isIdentityCurrent(userId)) return;
      trackNavigation('word-learning-entrance', resolvedModule.path);
      router.push(resolvedModule.path);
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="flex items-center justify-center min-h-[100dvh] bg-gray-50">
      <div className="w-full max-w-[430px] h-[100dvh] overflow-hidden modern-gradient-bg relative">
        <div className="h-full pt-[calc(env(safe-area-inset-top)+0.75rem)] flex flex-col relative z-20">
          {/* 顶栏和学习页一样：左回看板，中间标题，右去复习 */}
          <div className="px-5 mb-3 short:mb-2 shrink-0">
            <div className="flex items-center justify-between">
              <Button
                variant="ghost"
                onClick={() => router.push('/learning-dashboard')}
                className="h-9 px-3 rounded-xl bg-white/80 hover:bg-white border border-slate-200/70 shadow-sm text-indigo-700 text-sm font-semibold"
              >
                ← Dashboard
              </Button>
              <h1 className="text-xl font-extrabold text-slate-900 tracking-tight">Self-check</h1>
              <Button
                variant="ghost"
                onClick={() => router.push('/today-review')}
                className="h-9 px-3 rounded-xl bg-white/80 hover:bg-white border border-slate-200/70 shadow-sm text-indigo-700 text-sm font-semibold"
              >
                Review →
              </Button>
            </div>
            {/* 显示用户名或访客名；内部 user_id 对学习者没有意义 */}
            {displayName && (
              <p className="text-sm text-slate-600 mt-2 short:mt-1.5 text-center">
                {displayName}
                {isGuest && (
                  <>
                    {' · Guest · '}
                    <button
                      type="button"
                      onClick={() => router.push('/register')}
                      className="inline-block py-2 -my-2 text-indigo-700 font-semibold"
                    >
                      Sign up to save progress
                    </button>
                  </>
                )}
              </p>
            )}
            {/* 只在高屏上显示这一栏：手机上（包括大屏手机）放了它，自评的五个选项就要滚动才看得全 */}
            {(wordsStudied !== null || recommendationMessage) && (
              <div className="text-sm text-slate-600 mt-3 glass-card rounded-xl px-3 py-2 hidden tall:flex justify-between gap-3">
                {wordsStudied !== null && <span>Words studied: {wordsStudied}</span>}
                {recommendationMessage && <span className="text-emerald-700 font-semibold">{recommendationMessage}</span>}
              </div>
            )}
          </div>

          {/* 题目卡和按钮是一组，在剩下的高度里上下居中；放不下时这一块滚动 */}
          <div className="flex-1 min-h-0 px-5 overflow-y-auto custom-scrollbar scroll-fade flex flex-col">
            {/* 全部学完、先复习还是学新词时卡片靠上（只有一张卡，居中会悬在半空）；平时题目组居中 */}
            <div className={`${caughtUp || askReviewFirst ? 'mt-2' : 'my-auto'} pb-[calc(env(safe-area-inset-bottom)+1rem)] short:pb-[calc(env(safe-area-inset-bottom)+0.75rem)]`}>
              {caughtUp && (dueCount ?? 0) > 0 ? (
                // 新词都学完了，但还有到期复习：不能说「全部完成」
                <div className="glass-panel p-5 rounded-3xl space-y-2">
                  <p className="text-lg font-bold text-slate-900 leading-snug">No new words left</p>
                  <p className="text-base text-slate-600 font-medium">
                    {dueCount} {dueCount === 1 ? 'word is' : 'words are'} due for review today.
                  </p>
                  <Button
                    onClick={() => router.push('/today-review')}
                    className="w-full h-12 mt-3 rounded-2xl border-none bg-gradient-to-r from-indigo-600 to-violet-600 hover:from-indigo-500 hover:to-violet-500 active:scale-[0.99] text-white text-base font-bold shadow-md shadow-indigo-500/20"
                  >
                    Review {dueCount} {dueCount === 1 ? 'word' : 'words'}
                  </Button>
                </div>
              ) : askReviewFirst && !caughtUp ? (
                // 开始新词前，有到期复习：让学习者选。建议先复习（快忘的时候复习效果最好），但不强制
                <div className="glass-panel p-5 rounded-3xl" data-review-first>
                  <p className="text-sm font-semibold text-indigo-700">Before a new word</p>
                  <p className="mt-1 text-xl font-bold text-slate-900 leading-snug">
                    {dueCount} {dueCount === 1 ? 'word is' : 'words are'} due for review
                  </p>
                  <p className="mt-1 text-base text-slate-600">
                    They are about to slip. Reviewing them now helps them stick.
                  </p>
                  <Button
                    onClick={() => chooseReviewFirst('review')}
                    className="w-full h-12 mt-4 rounded-2xl border-none bg-gradient-to-r from-indigo-600 to-violet-600 hover:from-indigo-500 hover:to-violet-500 active:scale-[0.99] text-white text-base font-bold shadow-md shadow-indigo-500/20"
                  >
                    Review first
                  </Button>
                  <Button
                    variant="ghost"
                    onClick={() => chooseReviewFirst('new')}
                    className="w-full h-11 mt-2 rounded-2xl bg-white border border-slate-200 text-slate-700 text-base font-semibold hover:bg-slate-50"
                  >
                    Learn a new word
                  </Button>
                </div>
              ) : caughtUp ? (
                <div className="glass-panel p-5 rounded-3xl space-y-2">
                  <p className="text-lg font-bold text-slate-900 leading-snug">You’re all caught up</p>
                  <p className="text-base text-slate-600 font-medium">
                    {caughtUp.nextReviewAt
                      ? `Your next review is ${formatReviewTime(caughtUp.nextReviewAt)}.`
                      : 'There are no new words to learn right now.'}
                  </p>
                  {/* 不能停在这里没路走：去看板看进度 */}
                  <Button
                    onClick={() => router.push('/learning-dashboard')}
                    className="w-full h-12 mt-3 rounded-2xl border-none bg-gradient-to-r from-indigo-600 to-violet-600 hover:from-indigo-500 hover:to-violet-500 active:scale-[0.99] text-white text-base font-bold shadow-md shadow-indigo-500/20"
                  >
                    See my progress
                  </Button>
                </div>
              ) : (
                <>
                  <div className="glass-panel p-5 short:p-3.5 rounded-3xl">
                    {/* 要自评的词单独放大，是这一页的主角 */}
                    <div className="flex items-center justify-between gap-3 pb-3.5 short:pb-2.5 mb-3.5 short:mb-2.5 border-b border-slate-100">
                      <div>
                        <p className="text-sm font-semibold text-indigo-700">New word</p>
                        <h2 className="text-base font-semibold text-slate-700 mt-0.5 leading-snug">How well do you know this word?</h2>
                      </div>
                      <div className="px-4 py-2 short:px-3 short:py-1.5 rounded-2xl bg-indigo-50 border border-indigo-100 shrink-0">
                        <span data-target-word className="text-3xl short:text-2xl font-extrabold text-slate-900 leading-none">
                          {targetWord?.word ?? (recommendationFailed ? '—' : '…')}
                        </span>
                      </div>
                    </div>

                    {/* 1–5 对应认识程度由浅到深（论文表 4.2 的五个档位） */}
                    <RadioGroup value={selectedOption} onValueChange={handleOptionChange} className="gap-2 short:gap-1.5">
                      {learningOptions.map((option, index) => {
                        const active = selectedOption === option.value;
                        return (
                          <div
                            key={option.value}
                            onClick={() => handleOptionChange(option.value)}
                            className={`flex items-center gap-3 px-3.5 py-2.5 short:px-3 short:py-2 rounded-2xl cursor-pointer transition-colors border ${
                              active
                                ? 'bg-indigo-50 border-indigo-500 ring-1 ring-indigo-500/20'
                                : 'bg-white border-slate-200/80 hover:border-indigo-200'
                            }`}
                          >
                            <RadioGroupItem value={option.value} id={option.value} className="sr-only" />
                            <span
                              aria-hidden="true"
                              className={`w-7 h-7 rounded-full text-sm font-bold flex items-center justify-center shrink-0 transition-colors ${
                                active ? 'bg-indigo-600 text-white' : 'bg-slate-100 text-slate-600'
                              }`}
                            >
                              {index + 1}
                            </span>
                            <Label
                              htmlFor={option.value}
                              className={`text-base short:text-[15px] flex-1 cursor-pointer leading-snug ${
                                active ? 'text-indigo-950 font-semibold' : 'text-slate-700 font-medium'
                              }`}
                            >
                              {option.text}
                            </Label>
                          </div>
                        );
                      })}
                    </RadioGroup>

                    {recommendationFailed && !targetWord && (
                      <p role="alert" className="mt-3 text-sm text-slate-700">
                        Couldn’t load your next word. Check your connection.{' '}
                        <button
                          type="button"
                          onClick={() => {
                            setRecommendationFailed(false);
                            setRecommendationSettled(false);
                            setRecommendationRetry(n => n + 1);
                          }}
                          className="inline-block py-2 font-semibold text-indigo-700 underline underline-offset-2"
                        >
                          Try again
                        </button>
                      </p>
                    )}

                    {recommendationError && (
                      <div className="mt-3 p-3 text-sm text-rose-700 bg-rose-50 rounded-xl border border-rose-100">
                        {recommendationError}
                      </div>
                    )}
                  </div>

                  <Button
                    onClick={handleContinue}
                    disabled={!selectedOption || isSubmitting || !targetWord}
                    className="w-full h-14 short:h-12 mt-4 short:mt-3 bg-gradient-to-r from-indigo-600 to-violet-600 hover:from-indigo-500 hover:to-violet-500 active:scale-[0.99] disabled:from-slate-200 disabled:to-slate-200 disabled:text-slate-500 disabled:opacity-100 shadow-md shadow-indigo-500/20 disabled:shadow-none text-white text-base font-bold tracking-wider rounded-2xl border-none transition-all duration-200"
                  >
                    {isSubmitting ? 'LOADING…' : 'CONTINUE'}
                  </Button>
                </>
              )}
            </div>
          </div>

            {/* Decorative blurs */}
            <div className="absolute top-20 -right-10 w-40 h-40 bg-violet-200 rounded-full mix-blend-multiply filter blur-3xl opacity-40 pointer-events-none z-10"></div>
            <div className="absolute bottom-20 -left-10 w-40 h-40 bg-blue-200 rounded-full mix-blend-multiply filter blur-3xl opacity-40 pointer-events-none z-10"></div>

          </div>
        </div>
      </div>
  );
}

