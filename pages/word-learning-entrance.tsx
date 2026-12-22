import React, { useState, useEffect, useMemo, useRef } from 'react';
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import { Battery, Signal, Wifi } from 'lucide-react';
import Router, { useRouter } from 'next/router';
import { useComprehensiveTracking } from '@/hooks/useTimeTracking';
import { stopPendingLoad } from '@/src/lib/stopPendingLoad';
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
// 提交自评后最多等结束会话这么久再进入学习（正常几百毫秒；弱网下结束接着在后台做）
const END_WAIT_MS = 8_000;
// 别处发起的跳转最多挡住「继续」这么久（产品上的取舍，不是 Next 的上限）：Next 等页面代码 3.8 秒（从浏览器空闲时
// 算起）不到就整页跳转，这里的学习页也没有另外取数据，正常的跳转早有了结果。超过这么久还没等到它的结果（Next 的
// 事件没对上，例如同一轮里连发两次跳转），不再因为它挡住，免得「继续」一直点不了
const EXTERNAL_NAV_MAX_MS = 20_000;
/** Next 开始整页跳转以后最多等这么久：用户停止了加载（页面还在这里）就解开按钮，可以再试 */
const HARD_NAV_WAIT_MS = 15_000;
const NAVIGATION_FAILED = 'Couldn’t open the next page. Check your connection and try again.';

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
  // 最新的学习位置：提交自评后等结束会话的时候，服务器上的位置可能换了词（见 handleContinue）
  const sessionRef = useRef(learningSession);
  sessionRef.current = learningSession;

  const [selectedOption, setSelectedOption] = useState('');
  // 这一节自评从什么时候开始：题目显示出来的那一刻（见下面记 vks_test_start 的地方）
  const startedAtRef = useRef(new Date());
  const [isSubmitting, setIsSubmitting] = useState(false);
  // 提交以后、进入学习之前选项不能再改（见 handleOptionChange）
  // 正在离开这一页（顶栏跳转、整页跳转还没完成，见 leaveTo、onRouteError）：给界面用，「继续」和选项都不可点
  const [navBlocked, setNavBlocked] = useState(false);
  const choiceLocked = isSubmitting || navBlocked;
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

  // Next 正在整页跳转（目标页代码加载失败或超时：它先发 routeChangeError，再 location.href 跳过去，
  // 同时那次 router.replace/push 返回 false）。不论是「继续」还是顶栏发起的，进行中都不接受「继续」
  const hardNavigatingRef = useRef(false);
  const hardNavTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // 整页跳转结束等待时要做的：「继续」那次没跳成，到点解开按钮并提示
  const afterHardNavRef = useRef<(() => void) | null>(null);
  // 这个清理要写在追踪 hook 之前：卸载时按书写顺序清理，先取消整页加载、交代补发，追踪器再结束会话、换下。
  // 反过来的话，追踪器结束时刚发出的请求（建会话、结束会话、事件）会被随后的 window.stop() 掐掉
  useEffect(() => () => {
    if (hardNavTimerRef.current) clearTimeout(hardNavTimerRef.current);
    hardNavTimerRef.current = null;
    afterHardNavRef.current = null;
    // 等整页跳转的时候这一页被站内跳转换走了（或者换了身份）：那次整页加载还在路上，到了会把人从新页面带走，取消它
    if (hardNavigatingRef.current) stopPendingLoad();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 自评做完的事件记给了哪个词：同一个词只记一次。等结束会话时点了别的跳转、那次跳转迟迟没完成（页面还在）时
  // 按钮会解开，再点一次 Continue 不能再记一条：结束已确认的会话，关页时会把之后记的事件补发进库（同练习页的「做完了」）。
  // 也是这一节自评算不算做完：没提交就离开（站内跳走、关页面）的按没做完结束
  const vksTrackedForRef = useRef<number | null>(null);
  const tracking = useComprehensiveTracking({
    userId,
    // 自评问的是哪个词就记哪个词；推荐没拿到、页面退回去问默认词时记默认词。暂无任务时不问，也不建会话
    wordId: targetWord?.id ?? DEFAULT_WORD_ID,
    moduleType: 'entrance',
    sessionType: 'learning',
    // 取到了要问的词才建会话：取推荐失败时不给默认词记一节自评
    ready: recommendationSettled && !caughtUp && Boolean(targetWord),
    isComplete: ({ wordId }) => vksTrackedForRef.current === wordId
  });

  const { pageTracking, interactionTracking, trackEvent, endSession } = tracking;
  const { trackPageEnter, trackPageLeave, trackNavigation } = pageTracking;
  const { trackSelectionChange, trackButtonClick } = interactionTracking;

  // 自评是对页面上问的这个词的。只有会话里正是这个词时才预选它已有的档位；
  // 推荐的词晚到、换掉了页面上的词时，之前的选择作废，要重新选。词还没取到时没有要问的词（不拿 1 号词占位：
  // 本机旧的学习位置恰好是 1 号词时会带出它的档位；取到词之前的选择也不算数）
  const askedWordId = targetWord?.id ?? null;
  // 用户已经在这个词上手动选过（或已按这个选择提交）：学习位置随后变了（服务器上的学习位置晚到）也不动这个选择，换了要问的词才重新预选
  const pickedForRef = useRef<number | null>(null);
  // 上一次问的词（换词时清掉上一个词的提示用）
  const shownForRef = useRef<number | null>(null);
  useEffect(() => {
    // 手选的是别的词（要问的词换过了）：那个选择对这个词不算
    if (pickedForRef.current !== null && pickedForRef.current !== askedWordId) pickedForRef.current = null;
    // 提交过的是别的词：换回那个词时是新的一节自评（新会话），不算提交过（完成事件、完成状态、历史替换都按这一节）。
    // 旧会话在换词时已经按它自己的结束（提交时就定下了完成）
    if (vksTrackedForRef.current !== null && vksTrackedForRef.current !== askedWordId) {
      vksTrackedForRef.current = null;
      setSubmittedFor(null);
    }
    // 换了要问的词：上一个词的「从哪一步开始」「打不开下一页」不再适用
    if (shownForRef.current !== askedWordId) {
      if (shownForRef.current !== null) {
        setRecommendationMessage(null);
        setRecommendationError(null);
      }
      shownForRef.current = askedWordId;
    }
    if (askedWordId !== null && pickedForRef.current === askedWordId) return;
    setSelectedOption(askedWordId !== null && learningSession.wordId === askedWordId ? learningSession.vksLevel ?? '' : '');
  }, [askedWordId, learningSession.wordId, learningSession.vksLevel]);

  // 从推荐引擎获取本次学习的目标词。从看板点「开始」学新词时，看板已经拿到推荐并写进会话，
  // 地址里带着 wordId：直接问这个词，不再请求一次（否则多一条推荐记录，采纳记到另一条上）
  const passedWordId = Number(router.query.wordId) || null;
  useEffect(() => {
    // 本机的学习位置读出来以前不判断：还没读出时会话是空的，地址里带的 wordId 对不上，会白要一条新推荐（同 App）
    if (!userId || !router.isReady || !sessionHydrated) return;
    // 重新取（地址里的词号变了、点了 Try again）：上一次的结果先作废。不然新的没取到时，页面上还能提交旧词；
    // 上次是「都学完了」的，换成指定的词以后也一直停在那里
    setTargetWord(null);
    setCaughtUp(null);
    setRecommendationFailed(false);
    setRecommendationSettled(false);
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

  // 页面上问的这个词已经提交了自评（给界面用；判断用 vksTrackedForRef）
  const [submittedFor, setSubmittedFor] = useState<number | null>(null);
  // 从今日复习进来（复习模式）本来就在复习，不再问。这个词已经提交了自评（到期列表晚到）也不再问：
  // 正等着进入学习时界面突然换成「先复习还是学新词」，让人摸不着头脑
  const askReviewFirst = !reviewChoiceMade && !learningSession.reviewMode && (dueCount ?? 0) > 0
    && !(submittedFor !== null && submittedFor === askedWordId);
  const chooseReviewFirst = (choice: 'review' | 'new') => {
    trackEvent('review_first_choice', 'entrance', { choice, dueCount });
    if (choice === 'review') {
      void leaveTo('/today-review');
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
    // 追踪器等推荐结果出来才建（见上），进页和「开始自评」要等它建好再记
    // 真取到了要问的词才算开始自评（取不到、都学完了时不记；点 Try again 取到以后再记一次就是唯一的一次）
    if (!recommendationSettled || !targetWord || caughtUp) return;
    trackPageEnter('word-learning-entrance');
    return () => {
      trackPageLeave('word-learning-entrance');
    };
  }, [trackPageEnter, trackPageLeave, userId, recommendationSettled, targetWord, caughtUp]);

  // 自评的题目真的显示出来了才算开始、才计时：等推荐、停在「先复习还是学新词」的时间都不算。同一节自评只记一次
  // （到期列表晚到、题目被那张卡片换下又换回来时不重记，用时从换回来算起）；换了词、重新取推荐是新的一节
  const startedForRef = useRef<number | null>(null);
  const askingWord = recommendationSettled && !caughtUp && !askReviewFirst ? targetWord : null;
  useEffect(() => {
    if (askedWordId === null) startedForRef.current = null;
    if (!askingWord) return;
    startedAtRef.current = new Date();
    if (startedForRef.current === askingWord.id) return;
    startedForRef.current = askingWord.id;
    trackEvent('vks_test_start', 'entrance', {
      word: askingWord.word,
      startTime: startedAtRef.current.toISOString(),
      userId
    });
  }, [trackEvent, userId, askedWordId, askingWord]);

  const handleOptionChange = (value: string) => {
    // 已经提交、正在进入学习：选择不再改（不然页面上显示的是新选的，实际记下、进入的是提交时的那个）
    if (choiceLocked) return;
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
  // 提交进行中（同步）：同一帧里连点两下时 isSubmitting 还没渲染出来，靠它挡住第二下
  const submittingRef = useRef(false);
  // 页面上问的这个词：给事件回调读最新值（换了要问的词以后，之前提交的不算这个词提交过）
  const askedWordRef = useRef<number | null>(null);
  askedWordRef.current = askedWordId;
  const submittedHere = () => vksTrackedForRef.current !== null && vksTrackedForRef.current === askedWordRef.current;
  // 顶栏离开（看板、复习、注册）进行中：哪一次、去哪儿。这期间不接受「继续」：那次跳转在点「继续」之前已经按「没提交」
  // 选了 push，跳过去以后历史里会留着已提交的自评页（后退又要一条新推荐）。按次记：旧的一次被新的取消时不能清掉新的
  // started：Next 已经为它发过 routeChangeStart（之后再来一次去同一地址的就是别处发起的了）
  const leavingRef = useRef<{ id: number; path: string; started: boolean } | null>(null);
  const leaveSeqRef = useRef(0);
  // 别处发起、还没有结果的跳转（浏览器后退、页面上别的链接、服务器上的学习位置把这一页带走）：Next 给这次跳转的
  // routeProps → 去哪儿。一次一条，各自在完成、被取消、转成整页跳转时去掉；还有就不接受「继续」
  const externalNavsRef = useRef(new Map<object, string>());
  // 「继续」自己发起的跳转：去哪儿（它开始时不算别处的跳转；started 同上）
  const ownNavRef = useRef<{ path: string; started: boolean } | null>(null);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  const syncNavBlocked = () => {
    if (mountedRef.current) {
      setNavBlocked(leavingRef.current !== null || externalNavsRef.current.size > 0 || hardNavigatingRef.current);
    }
  };
  // 离开这一页：这个词提交过自评就替换掉历史里的自评页（同「继续」），否则后退回到不带参数的自评页又要一条新词推荐。
  // 没提交过的照旧保留，后退还能回来接着选。已经在去同一页（网慢、又点了一下）：不再发一次
  const leaveTo = (path: string) => {
    if (leavingRef.current?.path === path) return Promise.resolve(false);
    const id = ++leaveSeqRef.current;
    leavingRef.current = { id, path, started: false };
    syncNavBlocked();
    return (submittedHere() ? router.replace(path) : router.push(path))
      .catch(() => false)
      .then(moved => {
        // 这一次没跳成（被取消、出错；整页跳转时 onRouteError 已经接手）：页面还在，不再算离开中
        if (!moved && leavingRef.current?.id === id) {
          leavingRef.current = null;
          syncNavBlocked();
        }
        return moved;
      });
  };
  useEffect(() => {
    const leave = () => {
      submitRef.current += 1;
    };
    const dropExternal = (matches: (url: string, props: object) => boolean) => {
      let dropped = false;
      externalNavsRef.current.forEach((url, props) => {
        if (matches(url, props)) dropped = externalNavsRef.current.delete(props) || dropped;
      });
      if (dropped) syncNavBlocked();
    };
    const onRouteStart = (url: string, props?: object) => {
      leave();
      // 别处发起的跳转开始了：页面马上要换走，这期间不接受「继续」（顶栏的由 leaveTo 记，「继续」自己的不算；
      // 各认一次，之后再来一次去同一地址的，例如后退到同一页，算别处的）。
      // 之前别处的跳转不因为这次开始就算结束：Next 渲染一次跳转时、同一轮里连发两次时，后一次开始不会取消前一次
      const own = ownNavRef.current;
      const leaving = leavingRef.current;
      if (own && !own.started && own.path === url) {
        own.started = true;
      } else if (leaving && !leaving.started && leaving.path === url) {
        leaving.started = true;
      } else {
        const key = props ?? {};
        externalNavsRef.current.set(key, url);
        syncNavBlocked();
        setTimeout(() => dropExternal((_url, p) => p === key), EXTERNAL_NAV_MAX_MS);
      }
    };
    const onRouteDone = (_url: string, props?: object) => {
      // 这次跳完了、这一页还在（只换了地址参数）：它不再算（Next 给同一次跳转的开始、完成事件传的是同一个 routeProps）。
      // 别的还没结果的照旧算：顶栏离开等它自己的结果（被取消的那次要等页面代码加载完、超时才结算：Next 从浏览器空闲起等 3.8 秒）
      if (props !== undefined) dropExternal((_url, p) => p === props);
    };
    const onRouteError = (err: { cancelled?: boolean } | null, url: string, props?: object) => {
      // 被别的跳转取消：页面还在（顶栏离开那次被取消时由 leaveTo 自己清掉离开中）。
      // 目标页代码加载失败、超时时 Next 整页跳到 url（router.js 的 handleRouteInfoError）。跳的就是 Next 当前的路由地址时
      // 它不整页跳（免得无限刷新）；目标页渲染出错时 Next 已经把路由地址换成了 url（换成错误页），也落在这一种。
      // Next 还有几处整页跳转不发这个事件（取页面清单失败等，页面刚打开就会出问题，不在这里处理）
      if (err?.cancelled) {
        // 别处发起的那次被取消了：页面还在。渲染时被取消的，事件是它自己发的（routeProps 是它的）：按 routeProps 去掉
        if (props !== undefined && externalNavsRef.current.has(props)) {
          dropExternal((_target, key) => key === props);
          return;
        }
        // 加载时被取消的，事件是发起取消的那次替它发的，带的是被取消那次的地址（routeProps 是新的）。
        // Next 一次只取消一个（最近开始加载的那次）：同一地址有几条时只去掉最近加的一条
        let last: object | null = null;
        externalNavsRef.current.forEach((target, key) => {
          if (target === url) last = key;
        });
        if (last !== null) dropExternal((_target, key) => key === last);
        return;
      }
      // 和 Next 一样按它当前的路由地址判断（浏览器后退时地址栏已经换了，路由地址还是这一页）
      let current: string;
      try {
        current = Router.asPath;
      } catch {
        const { pathname, search, hash } = window.location;
        current = pathname + search + hash;
      }
      if (url === current) {
        // 跳的就是当前地址：Next 不整页跳（免得无限刷新），页面留着，这次不再算
        dropExternal(target => target === url);
        return;
      }
      // 整页跳转接手了顶栏离开、别处的跳转（离开中由它代替）
      leavingRef.current = null;
      externalNavsRef.current.clear();
      hardNavigatingRef.current = true;
      syncNavBlocked();
      // 整页跳转用的是 location.href，会新增一条历史：从目标页按后退回到不带参数的自评页，又要一条新词推荐（同 B12）。
      // 紧接着用 replace 跳同一个地址：后发的导航取代还没完成的那次，历史里自评页被替换掉。
      // 要等 Next 的 location.href 先执行（它在发这个事件之后同步执行），所以放进微任务
      if (submittedHere()) queueMicrotask(() => window.location.replace(url));
      // 最多等 HARD_NAV_WAIT_MS：用户停止了加载、或者网太慢一直没到，先取消还在路上的那次加载（不然它之后还会跳过去，
      // 盖掉用户这期间重新做的选择），再解开页面
      if (hardNavTimerRef.current) clearTimeout(hardNavTimerRef.current);
      hardNavTimerRef.current = setTimeout(() => {
        hardNavTimerRef.current = null;
        // 取消不了也照样解开。被掐掉的结束会话、事件由追踪器补发（等结束的这段时间里结束请求超时了的，也再结束一次）；
        // 学习位置的保存失败了自己会补传
        stopPendingLoad();
        hardNavigatingRef.current = false;
        syncNavBlocked();
        const after = afterHardNavRef.current;
        afterHardNavRef.current = null;
        after?.();
      }, HARD_NAV_WAIT_MS);
    };
    router.events.on('routeChangeStart', onRouteStart);
    router.events.on('routeChangeComplete', onRouteDone);
    router.events.on('routeChangeError', onRouteError);
    return () => {
      router.events.off('routeChangeStart', onRouteStart);
      router.events.off('routeChangeComplete', onRouteDone);
      router.events.off('routeChangeError', onRouteError);
      leave();
    };
  }, [router.events]);

  const handleContinue = async () => {
    // 正在离开这一页（顶栏、别处发起的跳转，整页跳转还没完成）、正在提交：不接受（按钮本来就不可点，这里兜底；也不记这次点击）
    if (leavingRef.current !== null || externalNavsRef.current.size > 0 || hardNavigatingRef.current
      || submittingRef.current) return;
    trackButtonClick('continue-button', 'CONTINUE', {
      selectedOption,
      timeToDecision: Date.now() - startedAtRef.current.getTime()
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

    submittingRef.current = true;
    setIsSubmitting(true);
    setRecommendationError(null);
    // 提交的就是这个选择：之后学习位置变了（等结束会话时服务器上的位置到了）也不再自动改选
    pickedForRef.current = askedWordId;
    const submission = ++submitRef.current;
    let moved = false;
    let navigating = false;
    // 提交前的学习位置（这一次渲染的那份）：等结束会话以后据它判断这次提交有没有被别处盖过（见下面）
    const sessionBefore = sessionRef.current;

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
      if (vksTrackedForRef.current !== resolvedWordId) {
        vksTrackedForRef.current = resolvedWordId;
        setSubmittedFor(resolvedWordId);
        trackEvent('vks_test_complete', 'entrance', {
          selectedLevel: selectedOption,
          selectedPath: selectedLearning.path,
          resolvedPath: resolvedModule.path,
          resolvedModule: resolvedModule.moduleKey,
          recommendationId,
          decisionTime: Date.now() - startedAtRef.current.getTime(),
          totalTime: Date.now() - startedAtRef.current.getTime(),
          userId
        });
      }

      // 不改追踪器的模块：这一节是自评，记成 entrance 到结束（下一步由学习位置、导航事件记，目标页自己建会话）。
      // 以前改成下一步的模块，自评会话第一次没建成、结束时重建，就被记成了字页、词页

      // 照推荐的词开始学了
      sendRecommendationFeedback(userId, recommendationId, true, `${resolvedModule.moduleKey}:${resolvedWordId}`);

      // 复习这个词的时候被带回了它的自评（服务器上旧版本记下的「自评」这一步，见 useFollowServerMove）：还是在复习它，
      // 复习模式留着（学完回复习列表、记今天已复习）。新词、看板选的词照旧清掉
      const keepReview = Boolean(learningSession.reviewMode) && passedWordId === resolvedWordId
        && learningSession.wordId === resolvedWordId;
      updateLearningSession({
        wordId: resolvedWordId,
        word: resolvedWord,
        module: resolvedModule.moduleKey,
        entryModule: resolvedModule.moduleKey,
        vksLevel: selectedOption,
        recommendationId,
        reviewMode: keepReview ? learningSession.reviewMode : null,
        // 用户主动确认：即使内容与原来相同也要刷新时间戳，不能被稍后到的服务器旧状态覆盖
        lastUpdated: new Date().toISOString()
      });

      // 等结束会话，最多等 END_WAIT_MS：弱网下要先等会话建好（第一次没建成还要再建一次）才能结束，可能要几十秒。
      // 到点就先往下走，结束接着在后台做（页面卸载时追踪器会接着这一次）
      let waitTimer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([
        endSession(true),
        new Promise<void>(resolve => { waitTimer = setTimeout(resolve, END_WAIT_MS); })
      ]);
      clearTimeout(waitTimer);
      // 等结束会话的这段时间里离开了这一页（点了看板、复习，或者后退）、换了身份：不再把人拉回学习流程
      if (submitRef.current !== submission || !isIdentityCurrent(userId)) return;
      // 等的时候服务器上更新的学习位置盖过了这次提交（另一台设备上学到了别的词、别的步骤，或者位置被清空）：
      // 不按这次的词和步骤跳（目标页会读到另一个词，还会把它的步骤记回这一步），回首页。
      // 学习位置还是提交前那一份（这次的更新还没渲染出来）时不算：渲染出来以后它一定是这次的词和步骤
      const latest = sessionRef.current;
      if (latest !== sessionBefore && (latest.wordId !== resolvedWordId || latest.module !== resolvedModule.moduleKey)) {
        navigating = true;
        ownNavRef.current = { path: '/', started: false };
        moved = await router.replace('/').catch(() => false);
        return;
      }
      navigating = true;
      trackNavigation('word-learning-entrance', resolvedModule.path);
      // 用 replace：自评做完就不在浏览器的历史里了。按浏览器的后退（手机侧滑返回）回到不带参数的自评页，
      // 会另要一条新词推荐，复习中、学习中的词被换掉（字页左上角也不再退回自评页）。
      // 等跳转的结果：跳成了按钮保持「提交中」直到页面换掉（目标页代码还在加载时不能再点）；没跳成（被取消、加载失败）才解开
      ownNavRef.current = { path: resolvedModule.path, started: false };
      moved = await router.replace(resolvedModule.path).catch(() => false);
    } finally {
      ownNavRef.current = null;
      // 跳成了就保持「提交中」直到页面换掉；没跳成才解开（别的跳转开始又被取消时也要解开，不能一直停在 LOADING）。
      // 跳转没成（被别的跳转取消等）：说一声
      const unlock = () => {
        submittingRef.current = false;
        setIsSubmitting(false);
        // 是被顶栏、别处的跳转取消的：人正要去那儿，不提示。已经换了要问的词：这次的失败不属于它，也不提示
        if (navigating && leavingRef.current === null && externalNavsRef.current.size === 0
          && askedWordRef.current === resolvedWordId) {
          setRecommendationError(NAVIGATION_FAILED);
        }
      };
      if (!mountedRef.current) {
        // 等的时候这一页已经卸载了：什么也不用解开
      } else if (!moved && hardNavigatingRef.current) {
        // Next 正在整页跳转（见 onRouteError）：页面马上换掉，先不解开、不提示；等待到点（页面还在）时再解开
        afterHardNavRef.current = unlock;
      } else if (!moved) {
        unlock();
      }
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
                onClick={() => void leaveTo('/learning-dashboard')}
                className="h-9 px-3 rounded-xl bg-white/80 hover:bg-white border border-slate-200/70 shadow-sm text-indigo-700 text-sm font-semibold"
              >
                ← Dashboard
              </Button>
              <h1 className="text-xl font-extrabold text-slate-900 tracking-tight">Self-check</h1>
              <Button
                variant="ghost"
                onClick={() => void leaveTo('/today-review')}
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
                      onClick={() => void leaveTo('/register')}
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
                    onClick={() => void leaveTo('/today-review')}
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
                    onClick={() => void leaveTo('/learning-dashboard')}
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
                    <RadioGroup value={selectedOption} onValueChange={handleOptionChange} disabled={choiceLocked} className="gap-2 short:gap-1.5">
                      {learningOptions.map((option, index) => {
                        const active = selectedOption === option.value;
                        return (
                          <div
                            key={option.value}
                            onClick={() => handleOptionChange(option.value)}
                            className={`flex items-center gap-3 px-3.5 py-2.5 short:px-3 short:py-2 rounded-2xl transition-colors border ${
                              choiceLocked ? 'cursor-default' : 'cursor-pointer'
                            } ${
                              active
                                ? 'bg-indigo-50 border-indigo-500 ring-1 ring-indigo-500/20'
                                : `bg-white border-slate-200/80 ${choiceLocked ? '' : 'hover:border-indigo-200'}`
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
                              className={`text-base short:text-[15px] flex-1 leading-snug ${choiceLocked ? 'cursor-default' : 'cursor-pointer'} ${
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
                    disabled={!selectedOption || isSubmitting || navBlocked || !targetWord}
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

