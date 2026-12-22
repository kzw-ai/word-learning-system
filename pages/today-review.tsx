import React, { useState, useEffect, useRef } from 'react';
import { useRouter } from 'next/router';
import { ChevronRight, Loader2 } from 'lucide-react';
import NavBar, { NavButton, NavNote } from '@/components/app/NavBar';
import { PrimaryButton, SecondaryButton } from '@/components/app/PillButton';
import Screen from '@/components/app/Screen';
import { MessageCard } from '@/components/app/Section';
import { DoneIcon, NoticeLine } from '@/components/app/icons';
import { authenticatedFetch } from '@/src/lib/authClient';
import { useLearningContext } from '@/src/context/LearningContext';
import { reviewedToday, todayReviewKey, useLearningSession, useNotStudyingPage } from '@/src/context/LearningSessionContext';
import { shownDay, useForegroundRefresh, type FetchState } from '@/src/hooks/useForegroundRefresh';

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
  /** 还需复习的题型 */
  review_types?: string[];
}

const REVIEW_TYPE_LABELS: Record<string, string> = {
  definition: 'meaning',
  collocation: 'phrases',
  // 不断行连字符：窄屏时不在 fill- / in 之间折行
  fill_word: 'fill\u2011in'
};

const TodayReview = () => {
  const router = useRouter();
  const { userId } = useLearningContext();
  const { session, hydrated, updateSession } = useLearningSession();
  // 不在学的页面：刚离开的学习页不用等交接时间，暂存的服务器位置马上按时间比较
  useNotStudyingPage();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [dueReviews, setReviews] = useState<ReviewItem[]>([]);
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
      setError(null);
    }
    let failure: string | null = null;
    try {
      // limit 取足：前端还要再滤掉今天复习过的词，后端只给前 N 个的话，
      // 排在后面的到期词会被这批挡住、永远轮不到（词库目前约 70 个词）
      const response = await authenticatedFetch(`/api/review/user/${requestUser}/due?limit=200`);
      const result = await response.json();
      if (!current()) return;
      if (response.ok && result.success) {
        // 午夜前查、午夜后才回来：是昨天的列表（空的也不能当成今天复习完了），不用，重新取
        if (requestedDay !== todayReviewKey()) return fetchDueReviews();
        loadedDayRef.current = requestedDay;
        setReviews(result.data);
        setLoadedFor(requestUser);
        setError(null);
      } else {
        failure = result.error || 'The service is unavailable';
      }
    } catch (err) {
      // 换了身份、又重取以后才失败的旧请求：不给现在的页面报错
      if (!current()) return;
      failure = 'Couldn’t connect. Please try again later.';
    }
    fetchStateRef.current = failure ? 'failed' : 'done';
    // 静默重取失败、显示着列表：照常用。显示的是空的就报错，不能接着说「复习完了」（可能又有到期的了）
    if (failure && (!quiet || shownCountRef.current === 0)) setError(failure);
    setLoading(false);
    setRefreshing(false);
  };

  // 离开久了再回来、页面开着过了夜：到期列表重取
  const refreshKey = useForegroundRefresh(() => shownDay(loadedDayRef.current, fetchStateRef.current));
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

  const startReview = (review: ReviewItem) => {
    if (reloadIfOutdated()) return;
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
    router.push(route);
  };

  const getModuleLabel = (module: string) => {
    const labels: Record<string, string> = {
      character: 'Characters',
      word: 'Word',
      collocation: 'Phrases',
      sentence: 'Sentences',
      exercise: 'Practice'
    };
    return labels[module] || labels.word;
  };

  // 主动离开即结束本轮复习，下次进来重新开始
  const leaveReview = () => {
    updateSession({ reviewMode: null });
    router.push('/');
  };

  if (loading) {
    return (
      <Screen nav={<NavBar title="Review" left={<NavButton direction="back" onClick={leaveReview}>Home</NavButton>} />} center>
        <Loader2 size={28} className="animate-spin text-ios-secondary" aria-hidden="true" />
        <p className="text-[15px] desk:text-[17px] text-ios-secondary" role="status">Loading reviews…</p>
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
        // 底部只留一个主按钮：从第一个到期词开始
        <PrimaryButton onClick={() => startReview(reviews[0])}>
          {session.reviewMode ? `Continue review (${reviews.length} left)` : 'Start first review'}
        </PrimaryButton>
      ) : !error ? (
        <PrimaryButton
          loading={refreshing}
          onClick={() => {
            if (!reloadIfOutdated()) router.push('/word-learning-entrance');
          }}
        >
          Learn a new word
        </PrimaryButton>
      ) : undefined}
    >
      <main className="flex flex-col gap-3 desk:gap-4">
        {error && (
          <div className="mt-2 flex flex-col items-center gap-4">
            <NoticeLine role="alert">{error}</NoticeLine>
            <SecondaryButton className="max-w-xs" onClick={() => void fetchDueReviews()}>Try again</SecondaryButton>
          </div>
        )}

        {/* 复习清空是成就：暖橙色图标 */}
        {!error && reviews.length === 0 && (
          <MessageCard icon={<DoneIcon />} title="All reviews done">You’ve completed all your reviews for today.</MessageCard>
        )}

        {/* 列表已按「最该复习」排好（掌握度低、拖得久、最近连错的在前）。不给每个词贴高中低标签：
            到期的词都要复习，标签改变不了要做的事，又和掌握度、逾期天数重复；
            复习计划已完成的词还会出现「Mastered」旁挂着「High priority」。只说一句为什么这样排 */}
        {!error && reviews.length > 1 && (
          <p className="px-1 text-[15px] desk:text-[17px] leading-snug text-ios-secondary text-balance">
            Start at the top — these are the words you’re most likely to forget.
          </p>
        )}

        {/* 每个到期的词一张卡，整张可点：词和拼音、复习进度、掌握度、从哪一步开始 */}
        {reviews.map((review, index) => {
          const remaining = review.reviews_remaining;
          const types = (review.review_types ?? []).map(t => REVIEW_TYPE_LABELS[t] ?? t).join(', ');
          const mastery = `${(review.mastery_level * 100).toFixed(0)}%`;
          return (
            <button
              key={`${review.word_id}-${index}`}
              type="button"
              onClick={() => startReview(review)}
              data-review-word={review.word}
              className="p-4 desk:p-5 flex flex-col gap-1 text-left rounded-2xl desk:rounded-[20px] bg-ios-surface text-[15px] desk:text-[17px] leading-snug text-ios-secondary transition-colors hover:bg-ios-fill/60 active:bg-ios-fill focus:outline-none focus-visible:ring-2 focus-visible:ring-ios-tint"
            >
              <span className="w-full mb-0.5 flex items-center gap-3">
                <span className="flex-1 min-w-0 flex flex-wrap items-baseline gap-x-3">
                  <span className="font-hanzi text-[26px] desk:text-[32px] leading-tight text-ios-label" lang="zh-CN">{review.word}</span>
                  {review.pinyin && review.pinyin !== review.word && <span className="text-[17px] desk:text-xl font-medium text-ios-pinyin">{review.pinyin}</span>}
                </span>
                <ChevronRight size={18} strokeWidth={2.4} className="text-ios-tertiary shrink-0" aria-hidden="true" />
              </span>
              <span>
                Reviewed {review.review_count ?? 0} {(review.review_count ?? 0) === 1 ? 'time' : 'times'}
                {review.days_overdue > 0 && ` · ${review.days_overdue} ${review.days_overdue === 1 ? 'day' : 'days'} overdue`}
              </span>
              {remaining !== undefined && (
                <span>{remaining > 0 ? `${remaining} more ${remaining === 1 ? 'review' : 'reviews'}${types ? ` · ${types}` : ''}` : 'Mastered · keeping it fresh'}</span>
              )}
              {/* 掌握度：深色进度条，不用红绿分档（红绿只表示对错） */}
              <span className="w-full mt-2 flex items-center gap-3">
                <span>Mastery</span>
                <span className="flex-1 h-1.5 rounded-full bg-ios-fill overflow-hidden" aria-hidden="true">
                  <span className="block h-full rounded-full bg-ios-label" style={{ width: `${Math.min(100, review.mastery_level * 100)}%` }} />
                </span>
                <span className="min-w-12 text-right font-semibold tabular-nums text-ios-label">{mastery}</span>
              </span>
              <span className="mt-1">Starts at {getModuleLabel(review.recommended_module)}</span>
            </button>
          );
        })}
      </main>
    </Screen>
  );
};

export default TodayReview;
