import React, { useState, useEffect, useRef } from 'react';
import { useRouter } from 'next/router';
import { BarChart2, BookText, Calendar, History, Loader2 } from 'lucide-react';
import NavBar, { NavButton } from '@/components/app/NavBar';
import { PrimaryButton, SecondaryButton } from '@/components/app/PillButton';
import Screen from '@/components/app/Screen';
import WordTile from '@/components/app/WordTile';
import { Card, ListRow, MessageCard, Section } from '@/components/app/Section';
import { DoneIcon, NoticeLine } from '@/components/app/icons';
import { authenticatedFetch, sendRecommendationFeedback } from '@/src/lib/authClient';
import { useLearningContext } from '@/src/context/LearningContext';
import { reviewedToday, todayReviewKey, useLearningSession, useNotStudyingPage } from '@/src/context/LearningSessionContext';
import { shownDay, useForegroundRefresh, type FetchState } from '@/src/hooks/useForegroundRefresh';
import { formatReviewTime } from '@/src/lib/reviewTime';

/** 总进度的一行：名字、数字、深色进度条（颜色只表示对错和成就）。有一点进度就至少露出一小段：1 / 600 按比例不到 1px，看着像没学过 */
const ProgressRow = ({ label, value, ratio }: { label: string; value: React.ReactNode; ratio: number }) => (
  <div className="flex flex-col gap-2">
    <div className="flex justify-between items-baseline gap-3">
      <span className="text-base desk:text-lg text-ios-label">{label}</span>
      <span className="text-[17px] desk:text-lg font-semibold tabular-nums text-ios-label whitespace-nowrap">{value}</span>
    </div>
    <div className="h-1.5 desk:h-2 rounded-full bg-ios-fill overflow-hidden" aria-hidden="true">
      <div className="h-full rounded-full bg-ios-label" style={{ width: `${Math.min(100, ratio * 100)}%`, minWidth: ratio > 0 ? 6 : 0 }} />
    </div>
  </div>
);

interface Recommendation {
  type: string;
  priority: string;
  // 暂时没有任务（all_caught_up）时为空
  word_id: number | null;
  word?: string;
  reason: string;
  recommended_module: string | null;
  confidence: number;
  estimated_time: number;
  recommendationId?: number | null;
  next_review_at?: string | null;
}

interface DashboardData {
  overallProgress: {
    totalWords: number;
    /** 学习者选的等级，三级、四级词各一共几个、学过几个；和首页的进度条同一口径（一二级的易混淆词不算） */
    // 学习者选的等级和三级、四级词各学了多少（首页同一份数据）
    hskLevel?: 3 | 4;
    levels?: Record<string, { words: number; studied: number }>;
    studiedWords: number;
    masteredWords: number;
    averageMastery: number;
  };
  todayStats: {
    studyTimeMinutes: number;
    wordsReviewed: number;
    exercisesCompleted: number;
    averageAccuracy: number;
  };
  recommendations: Recommendation[];
  dueReviews: number;
  /** 到期的是哪些词；旧接口没有 */
  dueWordIds?: number[];
  strengths: string[];
  weaknesses: string[];
}

const LearningDashboardBody = () => {
  const router = useRouter();
  const { userId } = useLearningContext();
  const { session, updateSession } = useLearningSession();
  // 不在学的页面：刚离开的学习页不用等交接时间，暂存的服务器位置马上按时间比较
  useNotStudyingPage();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [dashboardData, setDashboardData] = useState<DashboardData | null>(null);
  const [recommendation, setRecommendation] = useState<Recommendation | null>(null);

  // 统计取不到（推荐照常显示）
  const [statsFailed, setStatsFailed] = useState(false);
  const [statsLoading, setStatsLoading] = useState(false);
  // 请求序号：重取（回到页面、点 Reload）时，旧请求晚到的结果不覆盖新的；离开以后也不再改状态
  const statsSeqRef = useRef(0);
  const recommendationSeqRef = useRef(0);
  // 屏幕上的统计、推荐是哪天（本机日期）发的请求取到的；没取到过、换了一天撤掉以后是 null。
  // 按发请求这一刻算：午夜前查、午夜后才回来的「今天」是昨天的
  const statsDayRef = useRef<string | null>(null);
  const recommendationDayRef = useRef<string | null>(null);
  const fetchStateRef = useRef<Record<'stats' | 'recommendation', FetchState>>({ stats: 'pending', recommendation: 'pending' });

  /** retrying：点提示卡上的 Try again 发起的，提示留着、按钮转圈，取到了才撤（先撤的话下半页要空白好一会儿） */
  const fetchDashboardData = async (retrying = false): Promise<void> => {
    const seq = ++statsSeqRef.current;
    const requestedDay = todayReviewKey();
    // 屏幕上的不是今天取的：先撤掉，取不到时不能把昨天的数当今天的显示
    if (statsDayRef.current !== requestedDay) {
      statsDayRef.current = null;
      setDashboardData(null);
    }
    if (!retrying) setStatsFailed(false);
    setStatsLoading(true);
    fetchStateRef.current.stats = 'pending';
    let data: DashboardData | null = null;
    try {
      // 带上本地时区偏移：「今天」的数字按用户的本地日期算（后端默认按 UTC）
      const response = await authenticatedFetch(`/api/analytics/user/${userId}/dashboard?tzOffset=${new Date().getTimezoneOffset()}`);
      const result = await response.json();
      if (response.ok && result.success) data = result.data;
    } catch (err) {
      console.error('加载Dashboard数据失败:', err);
    }
    if (statsSeqRef.current !== seq) return;
    // 午夜前查、午夜后才回来：「今天」是昨天的，不用，重新取
    if (data && requestedDay !== todayReviewKey()) return fetchDashboardData(retrying);
    fetchStateRef.current.stats = data ? 'done' : 'failed';
    setStatsLoading(false);
    setStatsFailed(!data);
    if (data) {
      statsDayRef.current = requestedDay;
      setDashboardData(data);
    }
  };

  /** 今天取到过推荐的，重取时照常显示、不转圈，取不到就留着；否则撤掉旧的、转圈，失败给 Reload */
  const fetchRecommendation = async (): Promise<void> => {
    const seq = ++recommendationSeqRef.current;
    const requestedDay = todayReviewKey();
    const quiet = recommendationDayRef.current === requestedDay;
    fetchStateRef.current.recommendation = 'pending';
    if (!quiet) {
      recommendationDayRef.current = null;
      setRecommendation(null);
      setError(null);
      setLoading(true);
    }
    let failure: string | null = null;
    try {
      const response = await authenticatedFetch(`/api/adaptive/recommendation/${userId}`);
      const result = await response.json();
      if (recommendationSeqRef.current !== seq) return;
      if (response.ok && result.success) {
        if (requestedDay !== todayReviewKey()) return fetchRecommendation();
        recommendationDayRef.current = requestedDay;
        setRecommendation(result.data);
        setError(null);
      } else {
        failure = result.error || 'The service is unavailable';
      }
    } catch (err) {
      if (recommendationSeqRef.current !== seq) return;
      failure = 'Couldn’t connect. Please try again later.';
    }
    fetchStateRef.current.recommendation = failure ? 'failed' : 'done';
    if (failure && !quiet) setError(failure);
    setLoading(false);
  };

  const reloadAll = () => {
    void fetchDashboardData();
    void fetchRecommendation();
  };

  // 离开久了再回来、页面开着过了夜：重取。统计、推荐各看各的：统计一直取不到时，短暂切出去再回来只补统计，
  // 不跟着重新要推荐（推荐接口每调一次就多记一条推荐）
  const statsRefresh = useForegroundRefresh(() => shownDay(statsDayRef.current, fetchStateRef.current.stats));
  const recommendationRefresh = useForegroundRefresh(() => shownDay(recommendationDayRef.current, fetchStateRef.current.recommendation));
  useEffect(() => {
    if (userId) void fetchDashboardData();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userId, statsRefresh]);
  useEffect(() => {
    if (userId) void fetchRecommendation();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userId, recommendationRefresh]);
  useEffect(() => () => {
    statsSeqRef.current += 1;
    recommendationSeqRef.current += 1;
  }, []);

  const startRecommendedLearning = () => {
    if (!recommendation?.word_id) return;
    // 推荐是昨天取的（页面一直开着过了午夜，还没来得及重取）：不开始旧的，重新取今天的
    if (recommendationDayRef.current !== todayReviewKey()) {
      reloadAll();
      return;
    }

    // 新词先做 VKS 自评（论文表 4.2 按自评档位定复习次数，入口模块也由档位决定），
    // 入口页沿用这条推荐的词，不另取推荐；采纳由入口页在选完档位后上报
    if (recommendation.type === 'new_learning') {
      updateSession({
        wordId: recommendation.word_id,
        word: recommendation.word,
        module: null,
        entryModule: null,
        vksLevel: undefined,
        recommendationId: recommendation.recommendationId ?? null,
        reviewMode: null,
        lastUpdated: new Date().toISOString()
      });
      router.push(`/word-learning-entrance?wordId=${recommendation.word_id}`);
      return;
    }

    sendRecommendationFeedback(userId, recommendation.recommendationId, true,
      `${recommendation.recommended_module}:${recommendation.word_id}`);

    updateSession({
      wordId: recommendation.word_id,
      word: recommendation.word,
      module: recommendation.recommended_module,
      entryModule: recommendation.recommended_module,
      vksLevel: undefined,
      recommendationId: recommendation.recommendationId ?? null,
      reviewMode: null,
      // 用户主动开始：即使内容与原来相同也要刷新时间戳
      lastUpdated: new Date().toISOString()
    });

    const moduleRoutes: Record<string, string> = {
      character: '/character-learning',
      word: '/word-learning',
      collocation: '/collocation-learning',
      sentence: '/sentence-learning',
      exercise: '/exercise',
      urgent_review: '/exercise',
      scheduled_review: '/exercise',
      new_learning: '/word-learning'
    };

    const route = moduleRoutes[recommendation.recommended_module ?? ''] || moduleRoutes[recommendation.type] || '/word-learning';
    router.push(route);
  };

  const getModuleLabel = (module: string) => {
    const labels: Record<string, string> = {
      character: 'Characters',
      word: 'Word',
      collocation: 'Phrases',
      sentence: 'Sentences',
      exercise: 'Practice',
      urgent_review: 'Urgent review',
      scheduled_review: 'Scheduled review',
      new_learning: 'New word'
    };
    return labels[module] || module;
  };

  const getTypeLabel = (type: string) => {
    const labels: Record<string, string> = {
      urgent_review: 'Urgent review',
      scheduled_review: 'Review due',
      new_learning: 'New word',
      simple_recommendation: 'New word',
      all_caught_up: 'All caught up',
      system_default: 'Suggested'
    };
    return labels[type] || type;
  };

  const overall = dashboardData?.overallProgress;
  const hskLevel = overall?.hskLevel ?? 4;
  const levelProgress = overall?.levels?.[String(hskLevel)];
  const levelWords = levelProgress?.words ?? overall?.totalWords ?? 0;
  const levelStudied = levelProgress?.studied ?? overall?.studiedWords ?? 0;

  const mastery = overall?.averageMastery ?? 0;
  // 今天复习过的词今天不再出现，服务器可能还把它排在现在（刚答错的）：不算到期，和首页、今日复习一致。旧接口只给总数
  const reviewed = reviewedToday(session);
  const dueWordIds = dashboardData?.dueWordIds;
  const due = dueWordIds ? dueWordIds.filter(id => !reviewed.includes(id)).length : dashboardData?.dueReviews ?? 0;
  const today = dashboardData?.todayStats;
  const nextReviewTime = recommendation?.next_review_at ? formatReviewTime(recommendation.next_review_at) : null;
  // 到期的都是今天复习过的：下一次见到是明天（同自评页）。一个到期的都没有时，是取数以后才到期的，照写现在
  const nextReview = nextReviewTime === 'now' && dueWordIds?.length && due === 0 ? 'tomorrow' : nextReviewTime;

  return (
    <Screen nav={<NavBar title="Dashboard" left={<NavButton direction="back" onClick={() => router.push('/')}>Home</NavButton>} />}>
      <main className="flex flex-col gap-6 desk:gap-8 laptop:gap-6 pb-[env(safe-area-inset-bottom)] desk:pb-10">
        {loading && !recommendation && (
          <Card className="py-10 flex flex-col items-center gap-3">
            <Loader2 size={28} className="animate-spin text-ios-secondary" aria-hidden="true" />
            <p className="text-[15px] desk:text-[17px] text-ios-secondary" role="status">Loading your progress…</p>
          </Card>
        )}

        {error && !recommendation && (
          <Card className="p-5 desk:p-6 flex flex-col items-center gap-4">
            <NoticeLine role="alert">{error}</NoticeLine>
            <SecondaryButton onCard className="max-w-xs" onClick={reloadAll}>Try again</SecondaryButton>
          </Card>
        )}

        {/* 暂时没有任务：不显示开始按钮。学完是成就，暖橙色图标 */}
        {recommendation && !recommendation.word_id && (nextReview === 'now' ? (
          // 新词学完了，但有词已经到期：不能说「全部完成」（同自评页）
          <MessageCard title="No new words left">Check today’s review for words that are due.</MessageCard>
        ) : (
          <MessageCard icon={<DoneIcon />} title="You’re all caught up">
            {nextReview ? `Your next review is ${nextReview}.` : 'There are no new words to learn right now.'}
          </MessageCard>
        ))}

        {/* 推荐的下一个词：学什么、为什么、从哪开始要多久，和这一屏唯一的主按钮 */}
        {recommendation?.word_id && (
          <Section title="Up next" icon={BookText}>
            <Card className="p-4 desk:px-5 desk:py-6 laptop:py-5 flex flex-col gap-4 desk:gap-5">
              <div className="flex items-center gap-4 desk:gap-5">
                <WordTile word={recommendation.word ?? ''} data-recommended-word="" />
                <div className="flex-1 min-w-0 flex flex-col gap-0.5 text-[15px] desk:text-[17px] leading-snug text-ios-secondary">
                  <p className="text-[17px] desk:text-xl font-semibold text-ios-label">{getTypeLabel(recommendation.type)}</p>
                  {recommendation.reason && <p>{recommendation.reason}</p>}
                  <p>
                    {/* 新词先做 VKS 自评，从哪一步学由自评决定 */}
                    {recommendation.type === 'new_learning'
                      ? 'Starts with a self\u2011check'
                      : `Starts at ${getModuleLabel(recommendation.recommended_module || recommendation.type)}`}
                    {`, about\u00a0${Math.max(1, Math.floor(recommendation.estimated_time / 60))}\u00a0min`}
                  </p>
                </div>
              </div>
              <PrimaryButton onClick={startRecommendedLearning}>Start now</PrimaryButton>
            </Card>
          </Section>
        )}

        {/* 推荐取到了、只有统计没取到：说一声，能重试（两样都没取到时上面已经有 Try again） */}
        {statsFailed && !dashboardData && !error && !loading && (
          <Card className="p-5 desk:p-6 flex flex-col items-center gap-4">
            {/* 又没取到时重新挂上，读屏器再念一遍 */}
            <NoticeLine key={String(statsLoading)} role={statsLoading ? undefined : 'alert'}>Couldn’t load your progress.</NoticeLine>
            <SecondaryButton onCard className="max-w-xs" loading={statsLoading} onClick={() => void fetchDashboardData(true)}>Try again</SecondaryButton>
          </Card>
        )}

        {today && (
          <Section title="Today" icon={Calendar}>
            <Card className="p-4 desk:px-5 desk:py-6 laptop:py-5 grid grid-cols-2 desk:grid-cols-4 gap-y-4">
              {[
                { value: String(today.wordsReviewed), label: 'Words studied' },
                { value: String(today.exercisesCompleted), label: 'Exercises' },
                { value: String(today.studyTimeMinutes), label: 'Minutes' },
                { value: `${(today.averageAccuracy * 100).toFixed(0)}%`, label: 'Accuracy' },
              ].map(stat => (
                <div key={stat.label} className="flex flex-col gap-0.5" data-stat={stat.label}>
                  <span className="text-[28px] desk:text-[32px] leading-tight font-bold tabular-nums text-ios-label">{stat.value}</span>
                  <span className="text-[15px] desk:text-base text-ios-secondary">{stat.label}</span>
                </div>
              ))}
            </Card>
          </Section>
        )}

        {/* 按所选等级（三级或四级）的词算，和首页一致；旧接口没有这些字段时退回全部词 */}
        {overall && (
          <Section title="Overall" icon={BarChart2}>
            <Card className="p-4 desk:px-5 desk:py-6 laptop:py-5 flex flex-col gap-4 desk:gap-5">
              <ProgressRow
                label={`HSK ${hskLevel} words learned`}
                value={<>{levelStudied}<span className="text-[15px] desk:text-base font-normal text-ios-secondary"> / {levelWords}</span></>}
                ratio={levelWords ? levelStudied / levelWords : 0}
              />
              <ProgressRow label="Average mastery" value={`${(mastery * 100).toFixed(1)}%`} ratio={mastery} />
            </Card>
          </Section>
        )}

        <Card>
          <ListRow
            icon={History}
            label="Today’s review"
            detail={due > 0 ? `${due > 99 ? '99+' : due} due` : undefined}
            onClick={() => {
              // 推荐显示着却去了别处：记为没有采纳
              sendRecommendationFeedback(userId, recommendation?.recommendationId, false, 'today-review');
              router.push('/today-review');
            }}
          />
          <ListRow
            icon={BookText}
            label="Learn a new word"
            onClick={() => {
              sendRecommendationFeedback(userId, recommendation?.recommendationId, false, 'word-learning-entrance');
              router.push('/word-learning-entrance');
            }}
          />
        </Card>
      </main>
    </Screen>
  );
};

// 身份变了（退出、别处登录失效退回访客）整页按新身份重建：旧身份迟到的统计和推荐不会留在新身份的看板上（同首页、自评页）
const LearningDashboard = () => {
  const { userId } = useLearningContext();
  return <LearningDashboardBody key={userId || 'pending'} />;
};

export default LearningDashboard;
