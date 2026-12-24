import React, { useState, useEffect, useRef } from 'react';
import { useRouter } from 'next/router';
import { ChevronRight } from 'lucide-react';
import NavBar, { NavButton, NavNote } from '@/components/app/NavBar';
import { PrimaryButton } from '@/components/app/PillButton';
import { Key, KeyHint } from '@/components/app/KeyHint';
import { LoadError, Loading } from '@/components/app/LoadState';
import Screen from '@/components/app/Screen';
import { MessageCard } from '@/components/app/Section';
import { DoneIcon } from '@/components/app/icons';
import { authenticatedFetch } from '@/src/lib/authClient';
import { useLearningContext } from '@/src/context/LearningContext';
import { reviewedToday, todayReviewKey, useLearningSession, useNotStudyingPage } from '@/src/context/LearningSessionContext';
import { useAnswerKeys } from '@/src/hooks/useAnswerKeys';
import { shownDay, useForegroundRefresh, type FetchState } from '@/src/hooks/useForegroundRefresh';
import { useCarriedClickGuard } from '@/src/hooks/useClickSettle';
import { moduleRouteMap } from '@/src/hooks/useLearningNavigation';
import { partwayWord, resumePosition, type UnfinishedWord } from '@/src/lib/resume';
import { formatReviewTime, laterToday } from '@/src/lib/reviewTime';

interface ReviewItem {
  word_id: number;
  word: string;
  pinyin?: string;
  mastery_level: number;
  days_overdue: number;
  review_count: number;
  priority_score: number;
  recommended_module: string;
  /** 论文表 4.2 的复习计划：还要复习几次（各题型中最多的那个），0 表示已达标、进入长期巩固 */
  reviews_remaining?: number;
  /** 最近一次作答是错的 */
  missed_last_time?: boolean;
}

/** 卡片第二行：练过几次、还要复习几次。次数是有作答的节数，刚学过一次也算 1，所以写 Practiced 不写 Reviewed */
const reviewNote = ({ review_count: practiced, reviews_remaining: remaining, missed_last_time: missed }: ReviewItem) => [
  practiced > 0 ? `Practiced ${practiced} ${practiced === 1 ? 'time' : 'times'}` : null,
  remaining === undefined ? null
    // 次数都够了、上次却答错了，才又排回来的：不能写「Mastered」
    : remaining <= 0 && missed ? 'Missed last time'
    : remaining > 0 ? `${remaining}\u00a0more\u00a0planned` : 'Mastered, keeping it fresh'
].filter(Boolean).join(' · ');

const TodayReview = () => {
  const router = useRouter();
  const { userId } = useLearningContext();
  const { session, hydrated, updateSession } = useLearningSession();
  // 不在学的页面：刚离开的学习页不用等交接时间，暂存的服务器位置马上按时间比较
  useNotStudyingPage();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  // 还没到期的词里最早的那个什么时候到（UTC 字符串）
  const [nextReviewAt, setNextReviewAt] = useState<string | null>(null);
  const [dueReviews, setReviews] = useState<ReviewItem[]>([]);
  // 学到一半的词：复习完了接着学它，不另开一个新词（见 src/lib/resume.ts）
  const [currentWord, setCurrentWord] = useState<{ wordId: number; practiced: boolean } | null>(null);
  const [unfinished, setUnfinished] = useState<UnfinishedWord | null>(null);
  // 列表是哪个用户的：切换用户后，旧用户的（空）列表不能触发对新用户的清理
  const [loadedFor, setLoadedFor] = useState<string | null>(null);
  const currentUserRef = useRef(userId);
  currentUserRef.current = userId;
  // 点了开始复习、正在跳走：不能在跳走前据列表判定「复习做完了」而清掉复习模式
  const leavingRef = useRef(false);
  // 隐藏今天已经复习完的词（练习页做完时记下，只在当天有效；中途退出的词不隐藏）
  const reviewed = reviewedToday(session);
  const reviews = dueReviews.filter((r) => !reviewed.includes(r.word_id));

  // 列表是哪天（本机日期）发的请求取到的；还没取到、重新加载中是 null
  const loadedDayRef = useRef<string | null>(null);
  const fetchStateRef = useRef<FetchState>('pending');
  const positionRef = useRef(session.wordId ?? null);
  positionRef.current = session.wordId ?? null;
  // 请求序号：重取（回到页面、点 Try again）时旧请求晚到的结果不覆盖新的
  const requestSeqRef = useRef(0);
  // 正在静默重取：显示的还是上次的。上次是空的（「复习完了」）时，新词按钮等它回来再放开
  const [refreshing, setRefreshing] = useState(false);
  const shownCountRef = useRef(0);
  shownCountRef.current = reviews.length;

  /** 今天取到过这个人的列表，重取时照常显示、不转圈，取不到就留着；否则（第一次、报错后重试、昨天的列表）撤掉旧的、转圈 */
  const fetchDueReviews = async (): Promise<void> => {
    const requestUser = userId;
    if (!requestUser) return;
    const seq = ++requestSeqRef.current;
    const current = () => requestSeqRef.current === seq && currentUserRef.current === requestUser;
    // 列表算哪天的按发请求这一刻：午夜前查、午夜后才回来的空列表是昨天的
    const requestedDay = todayReviewKey();
    const quiet = loadedFor === requestUser && loadedDayRef.current === requestedDay && !error;
    fetchStateRef.current = 'pending';
    if (quiet) {
      setRefreshing(true);
    } else {
      loadedDayRef.current = null;
      setLoading(true);
      setLoadedFor(null);
      setReviews([]);
      // 重试时清掉上次的错误：不清的话取到空列表也一直停在出错页，取到列表则错误和卡片同时显示
      setError(false);
    }
    let failed = false;
    try {
      // limit 取足：前端还要再滤掉今天复习过的词，后端只给前 N 个的话，
      // 排在后面的到期词会被这批挡住、永远轮不到（词库目前约 70 个词）
      const at = positionRef.current;
      const response = await authenticatedFetch(`/api/review/user/${requestUser}/due?limit=200${at ? `&current=${at}` : ''}`);
      const result = await response.json();
      if (!current()) return;
      if (response.ok && result.success) {
        // 午夜前查、午夜后才回来：是昨天的列表（空的也不能当成今天复习完了），不用，重新取
        if (requestedDay !== todayReviewKey()) return fetchDueReviews();
        loadedDayRef.current = requestedDay;
        setReviews(result.data);
        setNextReviewAt(result.nextReviewAt ?? null);
        setCurrentWord(result.current ?? null);
        setUnfinished(result.unfinished ?? null);
        setLoadedFor(requestUser);
        setError(false);
      } else {
        failed = true;
      }
    } catch (err) {
      // 换了身份、又重取以后才失败的旧请求：不给现在的页面报错
      if (!current()) return;
      failed = true;
    }
    fetchStateRef.current = failed ? 'failed' : 'done';
    // 静默重取失败、显示着列表：照常用。显示的是空的就报错，不能接着说「没有要复习的」（可能又有到期的了）
    if (failed && (!quiet || shownCountRef.current === 0)) setError(true);
    setLoading(false);
    setRefreshing(false);
  };

  // 离开久了再回来、页面开着过了夜：到期列表重取
  const refreshKey = useForegroundRefresh(() => shownDay(loadedDayRef.current, fetchStateRef.current), nextReviewAt);
  useEffect(() => {
    void fetchDueReviews();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userId, refreshKey]);
  // 离开了：还在路上的那次回来以后不再处理（跨了午夜也不再重取）
  useEffect(() => () => {
    requestSeqRef.current += 1;
  }, []);

  // 复习清空后退出复习模式，之后学完的词照常去学习看板。
  // 只退出模式、保留今天的已复习记录：未登录时作答没被记下，后端仍会返回这些词，
  // 清掉记录它们会立刻重新出现
  useEffect(() => {
    if (hydrated && loadedFor === userId && reviews.length === 0 && session.reviewMode && !leavingRef.current) {
      updateSession({ reviewMode: null });
    }
  }, [hydrated, loadedFor, userId, reviews.length, session.reviewMode, updateSession]);

  // 列表不是今天取的（一直停在这页过了午夜，还没来得及重取）：里面可能有昨天复习过的词（今天的过滤不再藏它们），
  // 也没有今天新到期的。先重新取，学习者看到今天的列表再点
  const reloadIfOutdated = () => {
    if (loadedFor === userId && loadedDayRef.current === todayReviewKey()) return false;
    void fetchDueReviews();
    return true;
  };

  const startReview = (review: ReviewItem, replace = false) => {
    if (reloadIfOutdated()) return Promise.resolve(false);
    leavingRef.current = true;
    // reviewMode：学完这个词后回到本页，接着复习列表里剩下的词。
    // 复习过的词 SM-2 会推后下次复习时间，重新拉取时自然不在列表里了。
    updateSession({
      wordId: review.word_id,
      word: review.word,
      module: review.recommended_module,
      entryModule: review.recommended_module,
      vksLevel: undefined,
      recommendationId: null,
      reviewMode: true,
      // 用户主动开始：即使内容与原来相同也要刷新时间戳
      lastUpdated: new Date().toISOString()
    });

    const moduleRoutes: Record<string, string> = {
      character: '/character-learning',
      word: '/word-learning',
      collocation: '/collocation-learning',
      sentence: '/sentence-learning',
      exercise: '/exercise'
    };

    const route = moduleRoutes[review.recommended_module] || moduleRoutes.word;
    return (replace ? router.replace(route) : router.push(route)).catch(() => false);
  };

  // 卡片连点的第二下会落到学习页的按钮上：也要记一笔（同主次按钮）
  const pickedRef = useRef<ReviewItem | null>(null);
  const startPicked = useCarriedClickGuard(() => {
    if (pickedRef.current) void startReview(pickedRef.current);
  });

  const partway = partwayWord(session, currentWord, unfinished);
  const learnNext = () => {
    if (reloadIfOutdated()) return;
    if (!partway) {
      router.push('/word-learning-entrance');
      return;
    }
    leavingRef.current = true;
    updateSession(resumePosition(partway));
    router.push(moduleRouteMap[partway.module]).catch(() => false).then(moved => {
      if (!moved) leavingRef.current = false;
    });
  };
  // 今天晚些时候还有要复习的：只说现在没有，不说今天的都做完了（首页、看板这时写的是「Next at 8:25 PM」）
  const later = laterToday(nextReviewAt);

  // 首页的「Review 3 words」、小结的「Next word」带着 next=1 过来：取到列表就直接开始第一个，不用每个词都在列表上再点一次。
  // 只在进来的这一次；用 replace，浏览器后退回到首页，不会回到这里又被带走。跳不成就停在列表上
  const wantsNext = router.isReady && router.query.next === '1';
  const autoStartRef = useRef(false);
  const [autoStartOver, setAutoStartOver] = useState(false);
  const listReady = !loading && loadedFor === userId && !error;
  const starting = wantsNext && !autoStartOver && (!listReady || reviews.length > 0) && !error;
  useEffect(() => {
    if (!wantsNext || !listReady || !hydrated || autoStartRef.current) return;
    autoStartRef.current = true;
    if (reviews.length === 0) {
      setAutoStartOver(true);
      return;
    }
    void startReview(reviews[0], true).then(moved => {
      if (moved) return;
      leavingRef.current = false;
      setAutoStartOver(true);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wantsNext, listReady, hydrated, reviews.length]);

  // 电脑上回车等于点主按钮
  const primaryButton = useRef<HTMLButtonElement>(null);
  const noAudio = useRef<HTMLElement>(null);
  useAnswerKeys({ optionCount: 0, onChoose: () => undefined, primary: primaryButton, audio: noAudio });

  // 主动离开即结束本轮复习，下次进来重新开始
  const leaveReview = () => {
    updateSession({ reviewMode: null });
    router.push('/');
  };

  if (loading || starting) {
    return (
      <Screen nav={<NavBar title="Review" left={<NavButton direction="back" onClick={leaveReview}>Home</NavButton>} />}>
        <Loading>Loading your reviews…</Loading>
      </Screen>
    );
  }

  return (
    <Screen
      nav={
        <NavBar
          title="Review"
          left={<NavButton direction="back" onClick={leaveReview}>Home</NavButton>}
          right={reviews.length > 0 && <NavNote>{reviews.length} due</NavNote>}
        />
      }
      footer={reviews.length > 0 ? (
        <>
          {/* 底部只留一个主按钮：从第一个到期词开始 */}
          <PrimaryButton ref={primaryButton} onClick={() => void startReview(reviews[0])}>
            {session.reviewMode ? 'Continue reviewing' : 'Start reviewing'}
          </PrimaryButton>
          <KeyHint><Key>Enter</Key> to {session.reviewMode ? 'continue' : 'start'}</KeyHint>
        </>
      ) : !error ? (
        <>
          <PrimaryButton
            ref={primaryButton}
            loading={refreshing}
            onClick={learnNext}
          >
            {partway ? <>Continue <span lang="zh-CN">{partway.word}</span></> : 'Learn a new word'}
          </PrimaryButton>
          <KeyHint><Key>Enter</Key> to {partway ? 'continue' : 'start'}</KeyHint>
        </>
      ) : undefined}
    >
      <main className="flex flex-col gap-3 desk:gap-4">
        {error && reviews.length === 0 && (
          <LoadError title="Couldn’t load your reviews" onRetry={() => void fetchDueReviews()} />
        )}

        {/* 今天真复习过、都做完了才是成就：暖橙色图标。一个词都没复习过的人看到「复习完了」加徽章，说的不是事实 */}
        {!error && reviews.length === 0 && (reviewed.length > 0 && later ? (
          <MessageCard title="Done for now">
            {`Your next review is today at ${later}.`}
          </MessageCard>
        ) : reviewed.length > 0 ? (
          <MessageCard icon={<DoneIcon />} title="Reviews done for today">
            {nextReviewAt ? `Your next review is ${formatReviewTime(nextReviewAt)}.` : 'Come back tomorrow, or learn a new word now.'}
          </MessageCard>
        ) : (
          <MessageCard title="Nothing to review yet">
            {nextReviewAt
              ? `Words you learn come back here. Your next review is ${formatReviewTime(nextReviewAt)}.`
              : 'Words you learn come back here for review, just before you’d forget them.'}
          </MessageCard>
        ))}

        {/* 列表已按「最该复习」排好（近期正确率低、拖得久、最近连错的在前）。不给每个词贴高中低标签：
            到期的词都要复习，标签改变不了要做的事。只说一句为什么这样排 */}
        {reviews.length > 1 && (
          <p className="px-1 text-[15px] desk:text-[17px] leading-snug text-ios-secondary text-balance">
            The words you’re most likely to forget come first.
          </p>
        )}

        {/* 每个到期的词一张卡，整张可点：词和拼音，练过几次、还剩几次。不写掌握度和逾期几天：看着泄气，也不影响要做什么 */}
        {reviews.map((review, index) => (
          <button
            key={`${review.word_id}-${index}`}
            type="button"
            onClick={event => {
              pickedRef.current = review;
              startPicked(event);
            }}
            data-review-word={review.word}
            className="px-4 py-3 desk:px-5 desk:py-4 flex items-center gap-3 text-left rounded-2xl desk:rounded-[20px] bg-ios-surface leading-snug border-2 border-transparent transition-colors hover:border-ios-tertiary active:bg-ios-fill focus:outline-none focus-visible:ring-2 focus-visible:ring-ios-tint"
          >
            <span className="flex-1 min-w-0 flex flex-col gap-0.5">
              <span className="flex flex-wrap items-baseline gap-x-3">
                <span className="font-hanzi text-[26px] desk:text-[32px] leading-tight text-ios-label" lang="zh-CN">{review.word}</span>
                {review.pinyin && review.pinyin !== review.word && <span className="text-[17px] desk:text-xl font-medium text-ios-pinyin">{review.pinyin}</span>}
              </span>
              <span className="text-[15px] desk:text-[17px] text-ios-secondary">{reviewNote(review)}</span>
            </span>
            <ChevronRight size={18} strokeWidth={2.4} className="text-ios-tertiary shrink-0" aria-hidden="true" />
          </button>
        ))}
      </main>
    </Screen>
  );
};

export default TodayReview;
