// 源文件：pages/learning-dashboard.tsx（网页版）。RN 版：跳转用 router.replace。
import { router } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import BigCount from '@/components/BigCount';
import Calendar, { CalendarLegend, weeksTo } from '@/components/Calendar';
import Icon from '@/components/Icon';
import ListRow, { ListCard } from '@/components/ListRow';
import { LoadError } from '@/components/LoadState';
import MessageCard from '@/components/MessageCard';
import Meter, { Stat } from '@/components/Meter';
import NavBar from '@/components/NavBar';
import NoticeLine from '@/components/NoticeLine';
import PageTitle from '@/components/PageTitle';
import Panel, { Section } from '@/components/Panel';
import PrimaryButton from '@/components/PrimaryButton';
import Screen from '@/components/Screen';
import TabPage from '@/components/TabPage';
import Text from '@/components/Text';
import WordTiles from '@/components/WordTiles';
import { authenticatedFetch, sendRecommendationFeedback } from '@/lib/authClient';
import { useForegroundRefresh } from '@/hooks/useForegroundRefresh';
import { finishedTitle, LEVEL_NOT_SAVED, startLevelLabel, useLevelUp } from '@/hooks/useHskLevel';
import { moduleRouteMap } from '@/hooks/useLearningNavigation';
import { useRoundProgress } from '@/hooks/useRoundProgress';
import { atPosition, atStudyStep, partwayWord, resumePosition, type UnfinishedWord } from '@/lib/resume';
import type { DashboardData, Level, Recommendation } from '@/lib/types';
import { levelSaved } from '@/lib/levelStore';
import { formatReviewTime, laterToday } from '@/lib/reviewTime';
import { todayReviewKey } from '@/lib/reviewDay';
import { calendarDates, weekLabel } from '@/lib/studyCalendar';
import { useLearningContext } from '@/context/LearningContext';
import { useLearningSession, useNotStudyingPage } from '@/context/LearningSessionContext';
import { ios, textStyle, tidyText, useScreenClass, warm } from '@/theme';
import { addBackListener } from '@/lib/expiredPrompt';

const MODULE_ROUTES: Record<string, string> = {
  character: '/character-learning',
  word: '/word-learning',
  collocation: '/collocation-learning',
  sentence: '/sentence-learning',
  exercise: '/exercise',
  new_learning: '/word-learning',
};

/** 这个词从哪一步开始（同网页）。不写要几分钟：后端的时长是固定的估计，和学习者实际用的对不上 */
const PLAN: Record<string, string> = {
  entrance: 'Starts with a\u00a0self\u2011check',
  character: 'Starts with characters',
  word: 'Starts with the\u00a0word\u00a0itself',
  collocation: 'Starts with phrases',
  sentence: 'Starts with sentences',
  exercise: 'Straight to practice',
};
const planLine = (module: string | null) => PLAN[module ?? ''] ?? '';

/** 练习题的三种题型，叫法同学习页的步骤。一、二级的字形题多半是选部件，不用动手写，叫 Characters（同小结） */
const questionsAt = (level?: Level) => [
  { type: 'definition', label: 'Meaning' },
  { type: 'collocation', label: 'Phrases' },
  { type: 'fill_word', label: level !== undefined && level <= 2 ? 'Characters' : 'Writing' },
];

const percent = (ratio: number) => `${(ratio * 100).toFixed(0)}%`;

const TYPE_LABELS: Record<string, string> = {
  urgent_review: 'Review this first',
  scheduled_review: 'Review due',
  new_learning: 'New word',
  simple_recommendation: 'New word',
  all_caught_up: 'All caught up',
  system_default: 'Suggested',
};

/** 数字还没取到时占着同样大小的位置：下面的行不会等数字到了再往下跳，正要点就跑掉 */
const Blank = ({ onBrand = false, style }: { onBrand?: boolean; style: StyleProp<ViewStyle> }) => (
  <View style={[styles.blank, onBrand && styles.blankOnBrand, style]} />
);

/** 推荐的词一格多大 */
const TILE = 64;

function LearningDashboard() {
  const { userId } = useLearningContext();
  const { session, updateSession } = useLearningSession();
  // 不在学的页面：刚离开的学习页不用等交接时间，暂存的服务器位置马上按时间比较
  useNotStudyingPage();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [dashboardData, setDashboardData] = useState<DashboardData | null>(null);
  // 统计没取到（屏幕上也没有上次的）：说一声，能重试
  const [statsFailed, setStatsFailed] = useState(false);
  const [statsLoading, setStatsLoading] = useState(false);
  const [recommendation, setRecommendation] = useState<Recommendation | null>(null);
  const currentUserRef = useRef(userId);
  currentUserRef.current = userId;
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  // 请求序号：重取（回到前台、点重试）时旧请求晚到的结果不覆盖新的
  const dashboardSeqRef = useRef(0);
  const recommendationSeqRef = useRef(0);
  // 推荐是给哪个身份取到的：回前台重取时只有这个身份取到过才静默（换号和回前台挤在同一帧时，
  // 渲染里的 recommendation 还是上一个身份的）
  const recommendationForRef = useRef<string | null>(null);
  // 推荐是哪天（本机日期）发的请求：停在看板跨过午夜、或第二天回来静默重取失败时，留着的是昨天的推荐
  const recommendationDayRef = useRef<string | null>(null);
  // 统计是哪天取的：「Today」的数字换了一天就不是今天的，重取时先撤掉（取不到时不能把昨天的当今天的显示）
  const dashboardDayRef = useRef<string | null>(null);
  // 最近一次统计请求是哪天发的：统计还在路上时拿它跟推荐比（请求在午夜前发、推荐在午夜后回来，不能算同一天）
  const dashboardRequestDayRef = useRef<string | null>(null);
  // 上次取统计、推荐失败了（静默重取失败时推荐照常显示）：回前台时接着重取
  const dashboardFailedRef = useRef(false);
  const recommendationFailedRef = useRef(false);
  const recommendationIsCurrent = () =>
    recommendationForRef.current === userId && recommendationDayRef.current === todayReviewKey();

  /** retrying：点提示卡上的 Try again 发起的，提示留着、按钮转圈，取到了才撤（先撤的话下半页要空白好一会儿） */
  const fetchDashboardData = async (requestUser = userId, { retrying = false }: { retrying?: boolean } = {}) => {
    if (!requestUser) return;
    // 刚在设置页换了等级就点到这里：等它存完再取，不然看到的、推荐的还是上一级的（没存上也照取）
    await levelSaved(requestUser);
    if (currentUserRef.current !== requestUser) return;
    const seq = ++dashboardSeqRef.current;
    const requestedDay = todayReviewKey();
    dashboardRequestDayRef.current = requestedDay;
    if (dashboardDayRef.current !== requestedDay) {
      dashboardDayRef.current = null;
      setDashboardData(null);
    }
    if (!retrying) setStatsFailed(false);
    setStatsLoading(true);
    try {
      // 带上本地时区偏移：「今天」的数字按用户的本地日期算（后端默认按 UTC，同网页）
      const response = await authenticatedFetch(`/api/analytics/user/${requestUser}/dashboard?tzOffset=${new Date().getTimezoneOffset()}`);
      const result = await response.json();
      if (currentUserRef.current !== requestUser || dashboardSeqRef.current !== seq) return;
      if (response.ok && result.success) {
        dashboardFailedRef.current = false;
        dashboardDayRef.current = requestedDay;
        setStatsFailed(false);
        setDashboardData(result.data);
      } else {
        dashboardFailedRef.current = true;
        setStatsFailed(true);
      }
    } catch {
      /* 看板数据取不到不阻塞推荐 */
      if (currentUserRef.current === requestUser && dashboardSeqRef.current === seq) {
        dashboardFailedRef.current = true;
        setStatsFailed(true);
      }
    } finally {
      if (currentUserRef.current === requestUser && dashboardSeqRef.current === seq) setStatsLoading(false);
    }
  };

  /** quiet：回到前台时的静默重取，推荐照常显示、不转圈；取不到就留着原来的 */
  const fetchRecommendation = async (requestUser = userId, { quiet = false }: { quiet?: boolean } = {}) => {
    if (!requestUser) return;
    await levelSaved(requestUser);
    if (currentUserRef.current !== requestUser) return;
    const seq = ++recommendationSeqRef.current;
    const current = () => currentUserRef.current === requestUser && recommendationSeqRef.current === seq;
    const requestedDay = todayReviewKey();
    try {
      if (!quiet) {
        // 照常加载：先撤掉旧推荐（只有初次、重试、旧推荐不是今天的才会走这里），转圈；失败给 Reload
        recommendationForRef.current = null;
        recommendationDayRef.current = null;
        setRecommendation(null);
        setLoading(true);
        setError(false);
      }
      const response = await authenticatedFetch(`/api/adaptive/recommendation/${requestUser}`);
      const result = await response.json();
      if (!current()) return;
      if (response.ok && result.success) {
        recommendationFailedRef.current = false;
        setError(false);
        recommendationForRef.current = requestUser;
        recommendationDayRef.current = requestedDay;
        setRecommendation(result.data);
      } else {
        recommendationFailedRef.current = true;
        if (!quiet) setError(true);
      }
    } catch {
      if (current()) recommendationFailedRef.current = true;
      if (current() && !quiet) {
        setError(true);
      }
    } finally {
      if (current()) {
        setLoading(false);
      }
    }
  };

  const reloadAll = () => {
    fetchDashboardData();
    fetchRecommendation();
  };

  useEffect(() => {
    if (!userId) return;
    setDashboardData(null);
    dashboardDayRef.current = null;
    dashboardRequestDayRef.current = null;
    recommendationForRef.current = null;
    recommendationDayRef.current = null;
    // 上一个身份的失败不算到新身份头上
    dashboardFailedRef.current = false;
    recommendationFailedRef.current = false;
    setRecommendation(null);
    setError(false);
    fetchDashboardData(userId);
    fetchRecommendation(userId);
  }, [userId]);

  // 常驻后台久了再回来：统计和推荐静默重取（第二天回来不能还是昨天的）
  // 按推荐是哪天取的判断：跨日后点 Start now 已经重新加载过，短暂切出去回来不再重取一遍
  // 统计、推荐上次有一样没取到，或者两样不是同一天的（恰好隔着午夜）：下次回来接着重取。
  // 统计还在路上时按它发出的日期比：同一天发的就等它回来，免得短暂切出去回来把它作废、重发一遍
  const refreshKey = useForegroundRefresh(undefined, () =>
    recommendationFailedRef.current ||
    dashboardFailedRef.current ||
    (dashboardDayRef.current ?? dashboardRequestDayRef.current) !== recommendationDayRef.current
      ? null
      : recommendationDayRef.current);
  useEffect(() => {
    if (refreshKey === 0 || !userId) return;
    void fetchDashboardData(userId);
    // 还没成功取到过推荐、或推荐不是今天取的：照常加载（有转圈、失败给 Reload）；今天取到过才静默重取
    void fetchRecommendation(userId, { quiet: recommendationIsCurrent() });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshKey]);

  // 安卓返回键回首页
  useEffect(() => {
    const sub = addBackListener(() => {
      router.replace('/');
      return true;
    });
    return () => sub.remove();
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
    router.replace(moduleRouteMap[word.module] as any);
  };

  const startRecommendedLearning = () => {
    if (openRound) {
      sendRecommendationFeedback(userId, recommendation?.recommendationId, isReview, 'review');
      router.replace('/review');
      return;
    }
    if (!recommendation?.word_id) return;
    if (!recommendationIsCurrent()) {
      // 推荐是昨天取的（停在看板跨过了午夜）：不开始旧的，重新取今天的统计和推荐
      reloadAll();
      return;
    }
    if (partway && unfinishedWord) {
      continueWord(unfinishedWord);
      return;
    }
    // 新词先做 VKS 自评，入口页沿用这条推荐的词
    if (recommendation.type === 'new_learning') {
      updateSession({
        wordId: recommendation.word_id,
        word: recommendation.word,
        module: null,
        entryModule: null,
        vksLevel: undefined,
        recommendationId: recommendation.recommendationId ?? null,
        reviewMode: null,
        lastUpdated: new Date().toISOString(),
      });
      router.replace({ pathname: '/word-learning-entrance', params: { wordId: String(recommendation.word_id) } });
      return;
    }

    sendRecommendationFeedback(userId, recommendation.recommendationId, true, `${recommendation.recommended_module}:${recommendation.word_id}`);
    // 到期的几个词一轮，混着复习：最该复习的（就是推荐的这个）排在前面
    if (isReview) {
      router.replace('/review');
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
      lastUpdated: new Date().toISOString(),
    });
    const route = MODULE_ROUTES[recommendation.recommended_module ?? ''] || MODULE_ROUTES[recommendation.type] || '/word-learning';
    router.replace(route as any);
  };

  const overall = dashboardData?.overallProgress;
  // 旧接口没有等级：不当成四级，照全部的词写
  const hskLevel = overall?.hskLevel;
  const levelProgress = overall?.levels?.[String(hskLevel)];
  const levelWords = levelProgress?.words ?? overall?.totalWords ?? 0;
  const levelStudied = levelProgress?.studied ?? overall?.studiedWords ?? 0;
  const overviewTitle = hskLevel ? `HSK ${hskLevel} words studied` : 'Words studied';

  // 这一级学完了：下面不放「Learn a new word」，直接带到下一级。存着的时候离开了这页、换了账号，就不再带过去
  const finished = overall?.finishedLevel ?? null;
  const { levelUp, saving: levelSaving, failed: levelFailed } = useLevelUp(userId);
  const startingNextRef = useRef(false);
  const startNextLevel = async () => {
    if (!finished || startingNextRef.current) return;
    startingNextRef.current = true;
    const saved = await levelUp(finished);
    startingNextRef.current = false;
    if (saved && mountedRef.current && currentUserRef.current === userId) router.replace('/word-learning-entrance');
  };

  // 上面推荐的就是「Start HSK 2」；没存上的提示写在按下的那个按钮旁边
  const offersNextLevel = Boolean(finished && recommendation && !recommendation.word_id && !openRound);
  const notSaved = finished && levelFailed ? <NoticeLine style={styles.notice}>{LEVEL_NOT_SAVED}</NoticeLine> : null;

  const mastery = overall?.averageMastery ?? 0;
  // 旧接口只给总数
  const dueWordIds = dashboardData?.dueWordIds;
  const due = dueWordIds ? stillDue(dueWordIds).length : dashboardData?.dueReviews ?? 0;
  const nextReviewTime = recommendation?.next_review_at ? formatReviewTime(recommendation.next_review_at) : null;
  // 到期的都是今天复习过的：下一次见到是明天（同自评页）。一个到期的都没有时，是取数以后才到期的，照写现在
  const nextReview = nextReviewTime === 'now' && dueWordIds?.length && due === 0 ? 'tomorrow' : nextReviewTime;

  const statsNotice = statsFailed && !dashboardData && !error && !loading;
  const today = dashboardData?.todayStats;
  // 主卡就是在推荐新词
  const isNewWord = Boolean(recommendation?.word_id) && !['urgent_review', 'scheduled_review'].includes(recommendation?.type ?? '') && !openRound;
  // 一题都没做过时没有正确率可说：写「–」，不写 0%（像是全答错了）
  const todayStats = [
    { key: 'words', value: today && String(today.wordsReviewed), label: today?.wordsReviewed === 1 ? 'word studied' : 'words studied' },
    { key: 'exercises', value: today && String(today.exercisesCompleted), label: today?.exercisesCompleted === 1 ? 'exercise' : 'exercises' },
    // 做过题、但还不到一分钟：不写 0
    { key: 'minutes', value: today && (today.studyTimeMinutes === 0 && today.exercisesCompleted > 0 ? '<1' : String(today.studyTimeMinutes)), label: today?.studyTimeMinutes === 1 ? 'minute' : 'minutes' },
    { key: 'accuracy', value: today && (today.exercisesCompleted > 0 ? percent(today.averageAccuracy) : '–'), label: 'right first try' },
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
  const questionTypes = questionsAt(hskLevel).flatMap(({ type, label }) => {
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
    next: [...(dueWordIds?.length && due === 0 ? [tomorrow] : []), ...days.next].filter(day => thisWeek(day) && day >= tomorrow),
  };

  const { narrow } = useScreenClass();
  // 三四个字的词，格子占满一行，文字在下面：收成一行，不用滚就看得到按钮
  const wide = Array.from(recommendation?.word ?? '').length > 2;

  return (
    <Screen nav={<NavBar />} style={styles.content}>
      <PageTitle sub={overall && studied === 0 ? 'Your numbers show up here after\u00a0your\u00a0first\u00a0practice.' : undefined}>Your progress</PageTitle>

      {/* 统计取到了、只有推荐没取到：下面的进度好好的，不能说进度没取到 */}
      {error && !recommendation && statsFailed && <LoadError title="Couldn’t load your progress" onRetry={reloadAll} />}
      {/* 推荐取到了、只有统计没取到：说一声，能重试（两样都没取到时上面已经有 Try again） */}
      {statsNotice && (
        <LoadError
          key={String(statsLoading)}
          title="Couldn’t load your numbers"
          loading={statsLoading}
          onRetry={() => void fetchDashboardData(userId, { retrying: true })}
        />
      )}

      {/* 总览：所选等级的词学过几个，和首页一致；旧接口没有这些字段时退回全部词 */}
      {(overall || !statsFailed) && (
        <Panel style={styles.card}>
          <View accessible accessibilityLabel={overall ? `${overviewTitle}: ${levelStudied} of ${levelWords}` : 'Words studied: loading'}>
            <Text style={styles.overviewTitle}>{overviewTitle}</Text>
            {overall ? (
              <Text style={styles.overview}><Text style={styles.overviewCount}>{String(levelStudied)}</Text> of {levelWords}</Text>
            ) : <Blank style={styles.overviewBlank} />}
            <Meter value={levelStudied} max={levelWords} style={styles.overviewMeter} />
          </View>
          {(!overall || studied > 0) && (
            <>
              <View style={styles.stats}>
                <Stat value={overall ? String(overall.masteredWords) : <Blank style={styles.statBlank} />}>you know well</Stat>
                <Stat value={overall ? percent(mastery) : <Blank style={[styles.statBlank, styles.statBlankWide]} />}>right first try</Stat>
              </View>
              {/* 「know well」是最近 10 题第一次就答对八成以上，不叫 mastered：今日复习里的 Mastered 是计划的次数都做完了，两回事 */}
              {outsideLevel > 0 && (
                <Text style={styles.outside} {...tidyText}>
                  {`These also count your ${outsideLevel} ${outsideLevel === 1 ? 'word' : 'words'} outside HSK\u00a0${hskLevel}.`}
                </Text>
              )}
            </>
          )}
        </Panel>
      )}

      {(dashboardData || !statsFailed) && (
        <Section title="This week" action={<CalendarLegend studied={week.studied.length > 0} next={week.next.length > 0} />}>
          <Panel style={[styles.week, narrow && styles.weekNarrow]}>
            {dashboardData ? (
              <Calendar today={now} studied={week.studied} next={week.next} label={weekLabel(week, now)} />
            ) : <Blank style={[styles.weekBlank, narrow && styles.weekBlankNarrow]} />}
          </Panel>
        </Section>
      )}

      <Section title="Up next">
        {error && !recommendation && !statsFailed && <LoadError title="Couldn’t load your next word" onRetry={reloadAll} />}

        {/* 暂时没有任务：不显示开始按钮。学完是成就，暖橙色图标 */}
        {offersNextLevel && finished && (
          <>
            <MessageCard icon={<Icon name="done" size={48} color={warm.icon} />} title={finishedTitle(finished)}>
              {nextReview === 'now' ? 'Some words are due for review today.' : nextReview ? `Your next review is ${nextReview}.` : 'They’ll come back in your reviews.'}
            </MessageCard>
            <PrimaryButton title={startLevelLabel(finished)} loading={levelSaving} onPress={() => void startNextLevel()} />
            {notSaved}
          </>
        )}
        {recommendation && !recommendation.word_id && !openRound && !finished && (nextReview === 'now' ? (
          // 新词学完了，但有词已经到期：不能说「全部完成」（同自评页）
          <MessageCard title="No new words left">Check today’s review for words that are due.</MessageCard>
        ) : (
          <MessageCard icon={<Icon name="done" size={48} color={warm.icon} />} title="You’re all caught up">
            {nextReview ? `Your next review is ${nextReview}.` : 'There are no new words to learn right now.'}
          </MessageCard>
        ))}

        {/* 推荐的下一个词：学什么、为什么、从哪开始，和这一屏唯一的主按钮。还没取到时占着同样大的位置 */}
        {(openRound || recommendation?.word_id || (loading && !recommendation)) && (
          <Panel tone="brand" style={styles.next}>
            {openRound ? (
              <View style={styles.round} accessible accessibilityLabel={`${openRound.questionsLeft} ${openRound.questionsLeft === 1 ? 'question' : 'questions'} left in the review you started`}>
                <BigCount size={60}>{openRound.questionsLeft}</BigCount>
                <View style={styles.roundText}>
                  <Text style={styles.roundTitle}>{openRound.questionsLeft === 1 ? 'question left' : 'questions left'}</Text>
                  <Text style={styles.roundNote}>In the review you started</Text>
                </View>
              </View>
            ) : (
              <>
                {recommendation?.word ? <WordTiles word={recommendation.word} max={TILE} style={styles.nextWord} /> : <Blank onBrand style={styles.nextBlank} />}
                <View style={[styles.nextInfo, wide && styles.nextInfoWide]}>
                  {recommendation ? (
                    <>
                      <Text style={styles.nextType}>{partway ? 'Partway through' : TYPE_LABELS[recommendation.type] ?? recommendation.type}</Text>
                      {!partway && recommendation.reason ? <Text style={styles.nextLine} {...tidyText}>{recommendation.reason}</Text> : null}
                      {/* 新词先做 VKS 自评，从哪一步学由自评决定 */}
                      <Text style={styles.nextLine} {...tidyText}>
                        {partway ? 'Pick up where you left off'
                          : isReview && due > 1 ? `One of ${due} words due`
                            : planLine(recommendation.type === 'new_learning' ? 'entrance' : recommendation.recommended_module)}
                      </Text>
                    </>
                  ) : (
                    <>
                      <Blank onBrand style={styles.typeBlank} />
                      <Blank onBrand style={styles.lineBlank} />
                    </>
                  )}
                </View>
              </>
            )}
            <PrimaryButton
              onBrand
              title={openRound ? 'Continue your review' : partway ? 'Continue' : 'Start now'}
              onPress={startRecommendedLearning}
              disabled={!recommendation && !openRound}
              style={styles.nextButton}
            />
          </Panel>
        )}

        <ListCard>
          <ListRow
            icon="today"
            label="Today’s review"
            detail={reviewDetail}
            onPress={() => {
              // 推荐显示着却去了别处：记为没有采纳
              sendRecommendationFeedback(userId, recommendation?.recommendationId, false, 'today-review');
              router.replace('/today-review');
            }}
          />
          {/* 上面推荐的就是新词、就是学到一半的词时不再放一个「学新词」：两个按钮去的是同一个地方。
              上面推荐的是复习、又有学到一半的词：这里是接着学它，不另开一个新词 */}
          {!isNewWord && (!partway || openRound) && !(loading && !recommendation) && !offersNextLevel && (
            <ListRow
              icon="learn"
              label={unfinishedWord ? `Continue ${unfinishedWord.word}` : finished ? startLevelLabel(finished) : 'Learn a new word'}
              disabled={levelSaving}
              onPress={() => {
                sendRecommendationFeedback(userId, recommendation?.recommendationId, false, unfinishedWord ? unfinishedWord.module : 'word-learning-entrance');
                if (unfinishedWord) continueWord(unfinishedWord);
                else if (finished) void startNextLevel();
                else router.replace('/word-learning-entrance');
              }}
            />
          )}
        </ListCard>
        {!offersNextLevel && notSaved}
      </Section>

      {questionTypes.length > 0 && (
        <Section title="Accuracy by question">
          <Panel style={[styles.card, styles.accuracy]}>
            {questionTypes.map(({ label, accuracy }) => (
              <View key={label} accessible accessibilityLabel={`${label}: ${percent(accuracy)} right`}>
                <View style={styles.accuracyRow}>
                  <Text style={styles.accuracyLabel}>{label}</Text>
                  <Text style={styles.accuracyValue}>{percent(accuracy)}</Text>
                </View>
                <Meter value={accuracy} max={1} style={styles.accuracyMeter} />
              </View>
            ))}
            <Text style={styles.note} {...tidyText}>All your answers from the last 30 days, second tries too.</Text>
          </Panel>
        </Section>
      )}

      {/* 一个词都没学过的人：上面已经说了练过以后才有数 */}
      {(today ? activeToday || studied > 0 : !statsFailed) && (
        <Section title="Today">
          <Panel style={styles.card}>
            {activeToday ? (
              <View style={styles.today}>
                {[todayStats.slice(0, 2), todayStats.slice(2)].map((row, i) => (
                  <View key={i} style={styles.statRow}>
                    {row.map(stat => <Stat key={stat.key} value={stat.value ?? <Blank style={styles.statBlank} />}>{stat.label}</Stat>)}
                  </View>
                ))}
              </View>
            ) : <Text style={styles.quiet}>No practice yet today.</Text>}
          </Panel>
        </Section>
      )}
    </Screen>
  );
}

export default function ProgressTab() {
  return <TabPage name="learning-dashboard"><LearningDashboard /></TabPage>;
}

const styles = StyleSheet.create({
  content: { gap: 24 },
  card: { padding: 20 },
  blank: { borderRadius: 6, backgroundColor: ios.fill },
  blankOnBrand: { backgroundColor: 'rgba(255, 255, 255, 0.25)' },
  overviewTitle: { ...textStyle.note, fontWeight: '600', color: ios.secondary },
  overview: { ...textStyle.body, lineHeight: textStyle.display.lineHeight, color: ios.secondary, marginTop: 2 },
  overviewCount: { ...textStyle.display, color: ios.label },
  overviewBlank: { width: 112, height: 32, marginTop: 5, marginBottom: 3 },
  overviewMeter: { marginTop: 12 },
  stats: { flexDirection: 'row', gap: 16, marginTop: 20 },
  statBlank: { width: 32, height: 27, marginVertical: 1 },
  statBlankWide: { width: 48 },
  outside: { ...textStyle.note, color: ios.secondary, marginTop: 12 },
  week: { paddingHorizontal: 12, paddingVertical: 16 },
  weekNarrow: { paddingHorizontal: 8 },
  weekBlank: { height: 66 },
  weekBlankNarrow: { height: 60 },
  next: { padding: 20, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 16, rowGap: 12 },
  nextWord: { justifyContent: 'flex-start' },
  nextBlank: { width: TILE * 2 + 5, height: TILE },
  // 至少这么宽，放不下就整块换到格子下面
  nextInfo: { flexGrow: 1, flexShrink: 1, flexBasis: 150, minWidth: 150 },
  nextInfoWide: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'baseline', columnGap: 10 },
  nextType: { ...textStyle.lead, fontWeight: '600', color: ios.surface },
  nextLine: { ...textStyle.note, color: ios.surface },
  typeBlank: { width: 96, height: 20, marginVertical: 3 },
  lineBlank: { width: 144, height: 16, marginTop: 5 },
  nextButton: { width: '100%', marginTop: 4 },
  round: { width: '100%', flexDirection: 'row', alignItems: 'center', gap: 16 },
  roundText: { flex: 1, minWidth: 0 },
  roundTitle: { ...textStyle.headline, color: ios.surface },
  roundNote: { ...textStyle.note, color: ios.surface, marginTop: 2 },
  accuracy: { gap: 16 },
  accuracyRow: { flexDirection: 'row', justifyContent: 'space-between', gap: 12 },
  accuracyLabel: { ...textStyle.body, flexShrink: 1 },
  accuracyValue: { ...textStyle.body, color: ios.secondary },
  accuracyMeter: { marginTop: 8 },
  note: { ...textStyle.note, color: ios.secondary },
  today: { gap: 16 },
  statRow: { flexDirection: 'row', gap: 16 },
  quiet: { ...textStyle.body, color: ios.secondary },
  notice: { paddingHorizontal: 4 },
});
