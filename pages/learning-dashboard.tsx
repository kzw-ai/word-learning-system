import React, { useState, useEffect, useRef } from 'react';
import { useRouter } from 'next/router';
import { BarChart2, BookText, Calendar, History } from 'lucide-react';
import NavBar, { NavButton } from '@/components/app/NavBar';
import { PrimaryButton } from '@/components/app/PillButton';
import { Key, KeyHint } from '@/components/app/KeyHint';
import { LoadError } from '@/components/app/LoadState';
import Screen from '@/components/app/Screen';
import WordTile from '@/components/app/WordTile';
import { Card, ListRow, MessageCard, Section } from '@/components/app/Section';
import { DoneIcon } from '@/components/app/icons';
import { authenticatedFetch, sendRecommendationFeedback } from '@/src/lib/authClient';
import { useLearningContext } from '@/src/context/LearningContext';
import { reviewedToday, todayReviewKey, useLearningSession, useNotStudyingPage } from '@/src/context/LearningSessionContext';
import { shownDay, useForegroundRefresh, type FetchState } from '@/src/hooks/useForegroundRefresh';
import { useAnswerKeys } from '@/src/hooks/useAnswerKeys';
import { moduleRouteMap } from '@/src/hooks/useLearningNavigation';
import { atPosition, atStudyStep, partwayWord, resumePosition, type UnfinishedWord } from '@/src/lib/resume';
import { formatReviewTime, laterToday } from '@/src/lib/reviewTime';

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

/** 数字还没取到时占着同样大小的位置：下面的行不会等数字到了再往下跳，正要点就跑掉 */
const Blank = ({ className }: { className: string }) => <span className={`block rounded-md bg-ios-fill ${className}`} aria-hidden="true" />;

/** 这个词从哪一步开始、大约多久 */
const planLine = (module: string | null, minutes: number) => {
  const time = `About\u00a0${minutes}\u00a0min`;
  const start: Record<string, string> = {
    entrance: ', starting with a\u00a0self\u2011check',
    character: ', starting with characters',
    word: ', starting with the\u00a0word\u00a0itself',
    collocation: ', starting with phrases',
    sentence: ', starting with sentences',
    exercise: ' for\u00a0this\u00a0word'
  };
  return `${time}${start[module ?? ''] ?? ''}`;
};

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
  /** 学到一半的词（推荐的可能就是它，也可能先推到期的复习） */
  unfinished?: UnfinishedWord | null;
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
  /** 还没到期的词里最早的那个什么时候到（UTC 字符串）；旧接口没有 */
  nextReviewAt?: string | null;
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
  const [error, setError] = useState(false);
  const [dashboardData, setDashboardData] = useState<DashboardData | null>(null);
  const [recommendation, setRecommendation] = useState<Recommendation | null>(null);

  // 统计取不到（推荐照常显示）
  const [statsFailed, setStatsFailed] = useState(false);
  const [statsLoading, setStatsLoading] = useState(false);
  // 请求序号：重取（回到页面、点 Try again）时，旧请求晚到的结果不覆盖新的；离开以后也不再改状态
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

  /** 今天取到过推荐的，重取时照常显示、不转圈，取不到就留着；否则撤掉旧的、转圈，失败给 Try again */
  const fetchRecommendation = async (): Promise<void> => {
    const seq = ++recommendationSeqRef.current;
    const requestedDay = todayReviewKey();
    const quiet = recommendationDayRef.current === requestedDay;
    fetchStateRef.current.recommendation = 'pending';
    if (!quiet) {
      recommendationDayRef.current = null;
      setRecommendation(null);
      setError(false);
      setLoading(true);
    }
    let failed = false;
    try {
      const response = await authenticatedFetch(`/api/adaptive/recommendation/${userId}`);
      const result = await response.json();
      if (recommendationSeqRef.current !== seq) return;
      if (response.ok && result.success) {
        if (requestedDay !== todayReviewKey()) return fetchRecommendation();
        recommendationDayRef.current = requestedDay;
        setRecommendation(result.data);
        setError(false);
      } else {
        failed = true;
      }
    } catch (err) {
      if (recommendationSeqRef.current !== seq) return;
      failed = true;
    }
    fetchStateRef.current.recommendation = failed ? 'failed' : 'done';
    if (failed && !quiet) setError(true);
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

  // 学到一半的词（同首页的「Continue」）：学习位置停在它上面的以学习位置为准，否则用服务器从学习记录里推出来的。
  // 推荐的新词就停在这台设备的学习位置上、服务器还没收到学习记录的，也算
  const unfinished = recommendation?.unfinished ?? null;
  const hereNow = atStudyStep(session)
    && (unfinished?.wordId === session.wordId || (recommendation?.type === 'new_learning' && recommendation.word_id === session.wordId));
  const unfinishedWord = partwayWord(session, session.wordId ? { wordId: session.wordId, practiced: !hereNow } : null, unfinished);
  // 推荐的就是它（该学新词了，或者它练到一半已经到期）：主卡写接着学，不从自评重来
  const partway = unfinishedWord !== null && unfinishedWord.wordId === recommendation?.word_id;
  const continueWord = (word: UnfinishedWord) => {
    if (!atPosition(session, word)) updateSession(resumePosition(word));
    router.push(moduleRouteMap[word.module]).catch(() => false);
  };

  const startRecommendedLearning = () => {
    if (!recommendation?.word_id) return;
    // 推荐是昨天取的（页面一直开着过了午夜，还没来得及重取）：不开始旧的，重新取今天的
    if (recommendationDayRef.current !== todayReviewKey()) {
      reloadAll();
      return;
    }

    if (partway && unfinishedWord) {
      continueWord(unfinishedWord);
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

  const getTypeLabel = (type: string) => {
    const labels: Record<string, string> = {
      urgent_review: 'Review this first',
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

  const isNewWord = Boolean(recommendation?.word_id) && !['urgent_review', 'scheduled_review'].includes(recommendation?.type ?? '');
  // 一题都没做过时没有正确率可说：写「–」，不写 0%（像是全答错了）
  const todayStats = [
    { key: 'Words studied', value: today && String(today.wordsReviewed), label: today?.wordsReviewed === 1 ? 'Word studied' : 'Words studied' },
    { key: 'Exercises', value: today && String(today.exercisesCompleted), label: today?.exercisesCompleted === 1 ? 'Exercise' : 'Exercises' },
    // 做过题、但还不到一分钟：不写 0
    { key: 'Minutes', value: today && (today.studyTimeMinutes === 0 && today.exercisesCompleted > 0 ? '<1' : String(today.studyTimeMinutes)), label: today?.studyTimeMinutes === 1 ? 'Minute' : 'Minutes' },
    { key: 'Accuracy', value: today && (today.exercisesCompleted > 0 ? `${(today.averageAccuracy * 100).toFixed(0)}%` : '–'), label: 'Right first try' }
  ];
  const later = laterToday(dashboardData?.nextReviewAt);
  const reviewDetail = !dashboardData ? undefined
    : due > 0 ? `${due > 99 ? '99+' : due} due`
      : later ? `Next at ${later}`
        : reviewed.length > 0 ? 'All done' : 'None due';

  // 电脑上回车等于点主按钮
  const startButton = useRef<HTMLButtonElement>(null);
  const noAudio = useRef<HTMLElement>(null);
  useAnswerKeys({ optionCount: 0, onChoose: () => undefined, primary: startButton, audio: noAudio });

  return (
    <Screen nav={<NavBar title="Progress" left={<NavButton direction="back" onClick={() => router.push('/')}>Home</NavButton>} />}>
      <main className="flex flex-col gap-6 desk:gap-8 laptop:gap-6 pb-[env(safe-area-inset-bottom)] desk:pb-10">
        {loading && !recommendation && <p className="sr-only" role="status">Loading your progress…</p>}

        {/* 统计取到了、只有推荐没取到：下面的进度好好的，不能说进度没取到 */}
        {error && !recommendation && <LoadError title={statsFailed ? 'Couldn’t load your progress' : 'Couldn’t load your next word'} onRetry={reloadAll} />}

        {/* 暂时没有任务：不显示开始按钮。学完是成就，暖橙色图标 */}
        {recommendation && !recommendation.word_id && (nextReview === 'now' ? (
          // 新词学完了，但有词已经到期：不能说「全部完成」（同自评页）
          <MessageCard title="No new words left">Check today’s review for words that are due.</MessageCard>
        ) : (
          <MessageCard icon={<DoneIcon />} title="You’re all caught up">
            {nextReview ? `Your next review is ${nextReview}.` : 'There are no new words to learn right now.'}
          </MessageCard>
        ))}

        {/* 推荐的下一个词：学什么、为什么、从哪开始要多久，和这一屏唯一的主按钮。还没取到时占着同样大的位置 */}
        {(recommendation?.word_id || (loading && !recommendation)) && (
          <Section title="Up next" icon={BookText}>
            <Card className="p-4 desk:px-5 desk:py-6 laptop:py-5 flex flex-col gap-4 desk:gap-5">
              <div className="flex items-center gap-4 desk:gap-5">
                <WordTile word={recommendation?.word ?? ''} data-recommended-word="" />
                <div className="flex-1 min-w-0 flex flex-col gap-0.5 text-[15px] desk:text-[17px] leading-snug text-ios-secondary">
                  {recommendation ? (
                    <>
                      <p className="text-[17px] desk:text-xl font-semibold text-ios-label">{partway ? 'Partway through' : getTypeLabel(recommendation.type)}</p>
                      {!partway && recommendation.reason && <p className="text-balance">{recommendation.reason}</p>}
                      {/* 新词先做 VKS 自评，从哪一步学由自评决定 */}
                      <p className="text-balance">{partway ? 'Pick up where you left off' : planLine(recommendation.type === 'new_learning' ? 'entrance' : recommendation.recommended_module, Math.max(1, Math.floor(recommendation.estimated_time / 60)))}</p>
                    </>
                  ) : (
                    <>
                      <Blank className="w-24 h-6" />
                      <Blank className="mt-1 w-44 max-w-full h-5" />
                    </>
                  )}
                </div>
              </div>
              <div>
                <PrimaryButton ref={startButton} disabled={!recommendation} onClick={startRecommendedLearning}>{partway ? 'Continue' : 'Start now'}</PrimaryButton>
                <KeyHint onCard><Key>Enter</Key> to {partway ? 'continue' : 'start'}</KeyHint>
              </div>
            </Card>
          </Section>
        )}

        {/* 推荐取到了、只有统计没取到：说一声，能重试（两样都没取到时上面已经有 Try again） */}
        {statsFailed && !dashboardData && !error && !loading && (
          // 又没取到时重新挂上，读屏器再念一遍
          <LoadError key={String(statsLoading)} title="Couldn’t load your numbers" loading={statsLoading} onRetry={() => void fetchDashboardData(true)} />
        )}

        {(today || !statsFailed) && (
          <Section title="Today" icon={Calendar}>
            <Card className="p-4 desk:px-5 desk:py-6 laptop:py-5 grid grid-cols-2 desk:grid-cols-4 gap-y-4">
              {todayStats.map(stat => (
                <div key={stat.key} className="flex flex-col gap-0.5" data-stat={stat.key}>
                  <span className="h-[35px] desk:h-10 flex items-center text-[28px] desk:text-[32px] leading-none font-bold tabular-nums text-ios-label">
                    {stat.value ?? <Blank className="w-10 h-6" />}
                  </span>
                  <span className="text-[15px] desk:text-base text-ios-secondary">{stat.label}</span>
                </div>
              ))}
            </Card>
          </Section>
        )}

        {/* 按所选等级（三级或四级）的词算，和首页一致；旧接口没有这些字段时退回全部词 */}
        {(overall || !statsFailed) && (
          <Section title="Overall" icon={BarChart2}>
            <Card className="p-4 desk:px-5 desk:py-6 laptop:py-5 flex flex-col gap-4 desk:gap-5">
              <ProgressRow
                label={overall ? `HSK ${hskLevel} words studied` : 'Words studied'}
                value={overall ? <>{levelStudied}<span className="text-[15px] desk:text-base font-normal text-ios-secondary"> of {levelWords}</span></> : <Blank className="w-14 h-5" />}
                ratio={levelWords ? levelStudied / levelWords : 0}
              />
              {/* 每个词最近 10 题的正确率取平均：叫「掌握度」会让人以为是学会了多少 */}
              <ProgressRow
                label="Recent accuracy"
                value={!overall ? <Blank className="w-10 h-5" /> : overall.studiedWords > 0 ? `${(mastery * 100).toFixed(0)}%` : '–'}
                ratio={mastery}
              />
            </Card>
          </Section>
        )}

        <Card>
          <ListRow
            icon={History}
            label="Today’s review"
            detail={reviewDetail}
            onClick={() => {
              // 推荐显示着却去了别处：记为没有采纳
              sendRecommendationFeedback(userId, recommendation?.recommendationId, false, 'today-review');
              router.push('/today-review');
            }}
          />
          {/* 上面推荐的就是新词、就是学到一半的词时不再放一个「学新词」：两个按钮去的是同一个地方。
              上面推荐的是复习、又有学到一半的词：这里是接着学它，不另开一个新词 */}
          {!isNewWord && !partway && !(loading && !recommendation) && (
            <ListRow
              icon={BookText}
              label={unfinishedWord ? <>Continue <span lang="zh-CN">{unfinishedWord.word}</span></> : 'Learn a new word'}
              onClick={() => {
                sendRecommendationFeedback(userId, recommendation?.recommendationId, false, unfinishedWord ? unfinishedWord.module : 'word-learning-entrance');
                if (unfinishedWord) continueWord(unfinishedWord);
                else router.push('/word-learning-entrance');
              }}
            />
          )}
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
