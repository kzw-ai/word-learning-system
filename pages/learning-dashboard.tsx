import React, { useState, useEffect, useRef } from 'react';
import { useRouter } from 'next/router';
import { BookOpen, CalendarCheck } from 'lucide-react';
import Calendar, { CalendarLegend, weeksTo } from '@/components/app/Calendar';
import { Meter, Stat } from '@/components/app/Meter';
import NavBar from '@/components/app/NavBar';
import { PageTitle, Zh } from '@/components/app/PageTitle';
import { PrimaryButton } from '@/components/app/PillButton';
import { Key, KeyHint } from '@/components/app/KeyHint';
import { LoadError } from '@/components/app/LoadState';
import Screen from '@/components/app/Screen';
import { ListRow, MessageCard, Panel, Section } from '@/components/app/Section';
import { DoneIcon, NoticeLine } from '@/components/app/icons';
import WordTiles from '@/components/learning/WordTiles';
import { authenticatedFetch, sendRecommendationFeedback } from '@/src/lib/authClient';
import { useLearningContext } from '@/src/context/LearningContext';
import { todayReviewKey, useLearningSession, useNotStudyingPage } from '@/src/context/LearningSessionContext';
import { shownDay, useForegroundRefresh, type FetchState } from '@/src/hooks/useForegroundRefresh';
import { useAnswerKeys } from '@/src/hooks/useAnswerKeys';
import { finishedTitle, LEVEL_NOT_SAVED, startLevel, useLevelUp, type FinishedLevel } from '@/src/hooks/useHskLevel';
import { MAX_LEVEL, type Level } from '@/src/lib/levels';
import { moduleRouteMap } from '@/src/hooks/useLearningNavigation';
import { useRoundProgress } from '@/src/hooks/useRoundProgress';
import { atPosition, atStudyStep, partwayWord, resumePosition, type UnfinishedWord } from '@/src/lib/resume';
import { formatReviewTime, laterToday } from '@/src/lib/reviewTime';
import { calendarDates, weekLabel, type StudyCalendar } from '@/src/lib/studyCalendar';

/** 数字还没取到时占着同样大小的位置：下面的行不会等数字到了再往下跳，正要点就跑掉 */
const Blank = ({ className, onBrand = false }: { className: string; onBrand?: boolean }) => <span className={`block rounded-md ${onBrand ? 'bg-white/25' : 'bg-ios-fill'} ${className}`} aria-hidden="true" />;

/** 这个词从哪一步开始。不写要几分钟：后端的时长是固定的估计，和学习者实际用的对不上 */
const PLAN: Record<string, string> = {
  entrance: 'Starts with a\u00a0self\u2011check',
  character: 'Starts with characters',
  word: 'Starts with the\u00a0word\u00a0itself',
  collocation: 'Starts with phrases',
  sentence: 'Starts with sentences',
  exercise: 'Straight to practice'
};
const planLine = (module: string | null) => PLAN[module ?? ''] ?? '';

/** 练习题的三种题型，叫法同学习页的步骤。一、二级的字形题多半是选部件，不用动手写，叫 Characters（同小结） */
const questionsAt = (level?: number) => [
  { type: 'definition', label: 'Meaning' },
  { type: 'collocation', label: 'Phrases' },
  { type: 'fill_word', label: level !== undefined && level <= 2 ? 'Characters' : 'Writing' }
];

const percent = (ratio: number) => `${(ratio * 100).toFixed(0)}%`;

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
    /** 学习者选的等级，各级的词一共几个、学过几个；和首页的进度条同一口径（一二级的易混淆词不算） */
    hskLevel?: Level;
    /** 这一级学完、没有新词了才有 */
    finishedLevel?: FinishedLevel;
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
  /** 旧接口没有 */
  calendar?: StudyCalendar;
  /** 最近 30 天各题型的正确率，再练的那几次也算 */
  accuracyByType?: { questionType: string; accuracy: number; totalAttempts: number }[];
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
      const response = await authenticatedFetch(`/api/analytics/user/${userId}/dashboard?maxLevel=${MAX_LEVEL}&tzOffset=${new Date().getTimezoneOffset()}`);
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
      const response = await authenticatedFetch(`/api/adaptive/recommendation/${userId}?maxLevel=${MAX_LEVEL}`);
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
  const statsRefresh = useForegroundRefresh(() => shownDay(statsDayRef.current, fetchStateRef.current.stats), dashboardData?.nextReviewAt);
  const recommendationRefresh = useForegroundRefresh(() => shownDay(recommendationDayRef.current, fetchStateRef.current.recommendation), dashboardData?.nextReviewAt);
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
  const isReview = !partway && ['urgent_review', 'scheduled_review'].includes(recommendation?.type ?? '');
  // 今天复习过的词今天不再出现，服务器可能还把它排在现在（刚答错的）：不算到期，和首页、今日复习一致。
  // 本机有没做完的一轮时，主卡先说它：这几个词服务器多半已经不算到期，推荐里看不到
  const { openRound, reviewed, stillDue } = useRoundProgress(userId, session);
  const continueWord = (word: UnfinishedWord) => {
    if (!atPosition(session, word)) updateSession(resumePosition(word));
    router.push(moduleRouteMap[word.module]).catch(() => false);
  };

  const startRecommendedLearning = () => {
    if (openRound) {
      sendRecommendationFeedback(userId, recommendation?.recommendationId, isReview, 'review');
      router.push('/review').catch(() => false);
      return;
    }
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

    // 到期的几个词一轮，混着复习：最该复习的（就是推荐的这个）排在前面
    if (isReview) {
      router.push('/review').catch(() => false);
      return;
    }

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

  // 这一级学完了：下面不放「Learn a new word」，直接带到下一级
  const finished = overall?.finishedLevel ?? null;
  const { levelUp, saving: levelSaving, failed: levelFailed } = useLevelUp(userId);
  const startNextLevel = async () => {
    if (finished && !levelSaving && await levelUp(finished)) router.push('/word-learning-entrance').catch(() => false);
  };

  // 上面推荐的就是「Start HSK 2」；没存上的提示写在按下的那个按钮旁边
  const offersNextLevel = Boolean(finished && recommendation && !recommendation.word_id && !openRound);
  const notSaved = levelFailed && <NoticeLine role="alert" className="px-1">{LEVEL_NOT_SAVED}</NoticeLine>;

  const mastery = overall?.averageMastery ?? 0;
  // 旧接口只给总数
  const dueWordIds = dashboardData?.dueWordIds;
  const due = dueWordIds ? stillDue(dueWordIds).length : dashboardData?.dueReviews ?? 0;
  const today = dashboardData?.todayStats;
  const nextReviewTime = recommendation?.next_review_at ? formatReviewTime(recommendation.next_review_at) : null;
  // 到期的都是今天复习过的：下一次见到是明天（同自评页）。一个到期的都没有时，是取数以后才到期的，照写现在
  const nextReview = nextReviewTime === 'now' && dueWordIds?.length && due === 0 ? 'tomorrow' : nextReviewTime;

  // 主卡就是在推荐新词
  const isNewWord = Boolean(recommendation?.word_id) && !['urgent_review', 'scheduled_review'].includes(recommendation?.type ?? '') && !openRound;
  // 一题都没做过时没有正确率可说：写「–」，不写 0%（像是全答错了）
  const todayStats = [
    { key: 'Words studied', value: today && String(today.wordsReviewed), label: today?.wordsReviewed === 1 ? 'word studied' : 'words studied' },
    { key: 'Exercises', value: today && String(today.exercisesCompleted), label: today?.exercisesCompleted === 1 ? 'exercise' : 'exercises' },
    // 做过题、但还不到一分钟：不写 0
    { key: 'Minutes', value: today && (today.studyTimeMinutes === 0 && today.exercisesCompleted > 0 ? '<1' : String(today.studyTimeMinutes)), label: today?.studyTimeMinutes === 1 ? 'minute' : 'minutes' },
    { key: 'Accuracy', value: today && (today.exercisesCompleted > 0 ? percent(today.averageAccuracy) : '–'), label: 'right first try' }
  ];
  const activeToday = !today || today.wordsReviewed > 0 || today.exercisesCompleted > 0 || today.studyTimeMinutes > 0;
  const later = laterToday(dashboardData?.nextReviewAt);
  const reviewDetail = !dashboardData ? undefined
    : due > 0 ? `${due > 99 ? '99+' : due} due`
      : later ? `Next at ${later}`
        : reviewed.length > 0 ? 'All done' : 'None due';

  // 掌握和正确率按学过的所有词算，学过的词数只算所选等级：别的等级学过的说一声，两边的数才对得上
  const studied = overall?.studiedWords ?? 0;
  const outsideLevel = Math.max(0, studied - levelStudied);
  const questionTypes = questionsAt(overall?.hskLevel).flatMap(({ type, label }) => {
    const answers = dashboardData?.accuracyByType?.find(row => row.questionType === type);
    return answers && answers.totalAttempts > 0 ? [{ label, accuracy: answers.accuracy }] : [];
  });

  // 这一周：哪天练过、哪天要复习。今天复习过、服务器还排在现在的词，下次是明天
  const now = new Date();
  const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  const days = calendarDates(dashboardData?.calendar);
  const thisWeek = (day: Date) => weeksTo(day, now) === 1;
  const week = {
    studied: days.studied.filter(day => thisWeek(day) && day.toDateString() !== now.toDateString()),
    next: [...(dueWordIds?.length && due === 0 ? [tomorrow] : []), ...days.next].filter(day => thisWeek(day) && day >= tomorrow)
  };

  // 电脑上回车等于点主按钮
  const startButton = useRef<HTMLButtonElement>(null);
  const noAudio = useRef<HTMLElement>(null);
  useAnswerKeys({ optionCount: 0, onChoose: () => undefined, primary: startButton, audio: noAudio });

  return (
    <Screen tab="progress" wide nav={<div className="flat:hidden"><NavBar /></div>}>
      <main className="flex-1 flex flex-col gap-6">
        {loading && !recommendation && <p className="sr-only" role="status">Loading your progress…</p>}
        <PageTitle sub={overall && studied === 0 && 'Your numbers show up here after your first practice.'}>Your progress</PageTitle>

        {/* 统计取到了、只有推荐没取到：下面的进度好好的，不能说进度没取到 */}
        {error && !recommendation && statsFailed && <LoadError title="Couldn’t load your progress" onRetry={reloadAll} />}
        {/* 推荐取到了、只有统计没取到：说一声，能重试（两样都没取到时上面已经有 Try again） */}
        {statsFailed && !dashboardData && !error && !loading && (
          // 又没取到时重新挂上，读屏器再念一遍
          <LoadError key={String(statsLoading)} title="Couldn’t load your numbers" loading={statsLoading} onRetry={() => void fetchDashboardData(true)} />
        )}

        {/* 总览：所选等级（三级或四级）的词学过几个，和首页一致；旧接口没有这些字段时退回全部词 */}
        {(overall || !statsFailed) && (
          <Panel className="p-5">
            <p className="text-note font-semibold text-ios-secondary">{overall ? `HSK ${hskLevel} words studied` : 'Words studied'}</p>
            <p className="mt-0.5 text-body tabular-nums text-ios-secondary">
              {overall ? <><span className="text-display text-ios-label">{levelStudied}</span> of {levelWords}</> : <Blank className="my-[3px] w-28 h-8" />}
            </p>
            <Meter className="mt-3" value={levelStudied} max={levelWords} label={`${levelStudied} of ${levelWords} HSK ${hskLevel} words studied`} />
            {(!overall || studied > 0) && (
              <>
                <div className="mt-5 flex gap-4">
                  <Stat value={overall ? overall.masteredWords : <Blank className="my-0.5 w-8 h-7" />}>you know well</Stat>
                  <Stat value={overall ? percent(mastery) : <Blank className="my-0.5 w-12 h-7" />}>right first try</Stat>
                </div>
                {/* 「know well」是最近 10 题第一次就答对八成以上，不叫 mastered：今日复习里的 Mastered 是计划的次数都做完了，两回事 */}
                {outsideLevel > 0 && (
                  <p className="mt-3 text-note text-tidy text-ios-secondary">
                    {`These also count your ${outsideLevel} ${outsideLevel === 1 ? 'word' : 'words'} outside HSK\u00a0${hskLevel}.`}
                  </p>
                )}
              </>
            )}
          </Panel>
        )}

        {(dashboardData || !statsFailed) && (
          <Section title="This week" action={<CalendarLegend studied={week.studied.length > 0} next={week.next.length > 0} />}>
            <Panel className="px-3 narrow:px-2 py-4">
              {dashboardData ? (
                <Calendar today={now} studied={week.studied} next={week.next} label={weekLabel(week, now)} />
              ) : <Blank className="h-[66px] narrow:h-[60px]" />}
            </Panel>
          </Section>
        )}

        <Section title="Up next">
          {error && !recommendation && !statsFailed && <LoadError title="Couldn’t load your next word" onRetry={reloadAll} />}

          {/* 暂时没有任务：不显示开始按钮。学完是成就，暖橙色图标 */}
          {offersNextLevel && finished && (
            <>
              <MessageCard icon={<DoneIcon />} title={finishedTitle(finished)}>
                {nextReview === 'now' ? 'Some words are due for review today.' : nextReview ? `Your next review is ${nextReview}.` : 'They’ll come back in your reviews.'}
              </MessageCard>
              <PrimaryButton ref={startButton} loading={levelSaving} onClick={startNextLevel}>{startLevel(finished)}</PrimaryButton>
              {notSaved}
            </>
          )}
          {recommendation && !recommendation.word_id && !openRound && !finished && (nextReview === 'now' ? (
            // 新词学完了，但有词已经到期：不能说「全部完成」（同自评页）
            <MessageCard title="No new words left">Check today’s review for words that are due.</MessageCard>
          ) : (
            <MessageCard icon={<DoneIcon />} title="You’re all caught up">
              {nextReview ? `Your next review is ${nextReview}.` : 'There are no new words to learn right now.'}
            </MessageCard>
          ))}

          {/* 推荐的下一个词：学什么、为什么、从哪开始，和这一屏唯一的主按钮。还没取到时占着同样大的位置 */}
          {(openRound || recommendation?.word_id || (loading && !recommendation)) && (
            // 快捷键说明跟着上面的按钮，离下面的列表远一点
            <div className="mouse:mb-2">
              <Panel tone="brand" className="p-5 flex flex-wrap items-center gap-x-4 gap-y-3" data-open-round={openRound ? '' : undefined}>
                {openRound ? (
                  <>
                    <span className="shrink-0 text-[60px] leading-[0.8] font-bold tabular-nums tracking-[-0.03em]">{openRound.questionsLeft}</span>
                    <p className="flex-1 min-w-0">
                      <span className="block text-headline narrow:text-lead">{openRound.questionsLeft === 1 ? 'question left' : 'questions left'}</span>
                      <span className="mt-0.5 block text-note text-balance">In the review you started</span>
                    </p>
                  </>
                ) : (
                  <>
                <span className="shrink-0 max-w-full" style={{ width: Array.from(recommendation?.word ?? '--').length * 69 - 5 }} data-recommended-word="">
                  {recommendation?.word ? <WordTiles word={recommendation.word} max={64} /> : <Blank onBrand className="h-16" />}
                </span>
                {/* 三四个字的词，格子占满一行，文字在下面：收成一行，390×844 的手机上按钮不用滚就露全 */}
                <div className={`flex-1 min-w-[150px] text-note ${Array.from(recommendation?.word ?? '').length > 2 ? 'flex flex-wrap items-baseline gap-x-2.5' : ''}`}>
                  {recommendation ? (
                    <>
                      <p className="text-lead font-semibold">{partway ? 'Partway through' : getTypeLabel(recommendation.type)}</p>
                      {!partway && recommendation.reason && <p className="text-balance">{recommendation.reason}</p>}
                      {/* 新词先做 VKS 自评，从哪一步学由自评决定 */}
                      <p className="text-balance">{partway ? 'Pick up where you left off' : isReview && due > 1 ? `One of ${due} words due` : planLine(recommendation.type === 'new_learning' ? 'entrance' : recommendation.recommended_module)}</p>
                    </>
                  ) : (
                    <>
                      <Blank onBrand className="w-24 h-5" />
                      <Blank onBrand className="mt-2 w-36 max-w-full h-4" />
                    </>
                  )}
                </div>
                  </>
                )}
                <PrimaryButton ref={startButton} onBrand className="mt-1" disabled={!recommendation && !openRound} onClick={startRecommendedLearning}>{openRound ? 'Continue your review' : partway ? 'Continue' : 'Start now'}</PrimaryButton>
              </Panel>
              <KeyHint><Key>Enter</Key> to {openRound || partway ? 'continue' : 'start'}</KeyHint>
            </div>
          )}

          <Panel>
            <ListRow
              icon={CalendarCheck}
              // 320 宽的手机上小一号，和右边的「None due」放得进一行
              label={<span className="block narrow:text-note">Today’s review</span>}
              detail={reviewDetail && <span className="text-note">{reviewDetail}</span>}
              onClick={() => {
                // 推荐显示着却去了别处：记为没有采纳
                sendRecommendationFeedback(userId, recommendation?.recommendationId, false, 'today-review');
                router.push('/today-review');
              }}
            />
            {/* 上面推荐的就是新词、就是学到一半的词时不再放一个「学新词」：两个按钮去的是同一个地方。
                上面推荐的是复习、又有学到一半的词：这里是接着学它，不另开一个新词 */}
            {!isNewWord && (!partway || openRound) && !(loading && !recommendation) && !offersNextLevel && (
              <ListRow
                icon={BookOpen}
                label={<span className="block narrow:text-note">{unfinishedWord ? <>Continue <Zh>{unfinishedWord.word}</Zh></> : finished ? startLevel(finished) : 'Learn a new word'}</span>}
                aria-busy={levelSaving}
                onClick={() => {
                  sendRecommendationFeedback(userId, recommendation?.recommendationId, false, unfinishedWord ? unfinishedWord.module : 'word-learning-entrance');
                  if (unfinishedWord) continueWord(unfinishedWord);
                  else if (finished) void startNextLevel();
                  else router.push('/word-learning-entrance');
                }}
              />
            )}
          </Panel>
          {!offersNextLevel && notSaved}
        </Section>

        {questionTypes.length > 0 && (
          <Section title="Accuracy by question">
            <Panel className="p-5 flex flex-col gap-4">
              {questionTypes.map(({ label, accuracy }) => (
                <div key={label}>
                  <div className="flex justify-between text-body"><span>{label}</span><span className="text-ios-secondary tabular-nums">{percent(accuracy)}</span></div>
                  <Meter className="mt-2" value={accuracy} max={1} label={`${label}: ${percent(accuracy)} right`} />
                </div>
              ))}
              <p className="text-note text-tidy text-ios-secondary">All your answers from the last 30 days, second tries too.</p>
            </Panel>
          </Section>
        )}

        {/* 一个词都没学过的人：上面已经说了练过以后才有数 */}
        {(today ? activeToday || studied > 0 : !statsFailed) && (
          <Section title="Today">
            <Panel className="p-5">
              {activeToday ? (
                <div className="grid grid-cols-2 gap-x-4 gap-y-4">
                  {todayStats.map(stat => (
                    <div key={stat.key} data-stat={stat.key}>
                      <Stat value={stat.value ?? <Blank className="my-0.5 w-10 h-7" />}>{stat.label}</Stat>
                    </div>
                  ))}
                </div>
              ) : <p className="text-body text-ios-secondary">No practice yet today.</p>}
            </Panel>
          </Section>
        )}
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
