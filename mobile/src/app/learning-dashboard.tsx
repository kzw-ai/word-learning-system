// 源文件：pages/learning-dashboard.tsx（网页版）。RN 版：跳转用 router.replace。
import { router } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import Icon from '@/components/Icon';
import ListRow, { ListCard } from '@/components/ListRow';
import { LoadError } from '@/components/LoadState';
import MessageCard from '@/components/MessageCard';
import NavBar, { NavButton } from '@/components/NavBar';
import PrimaryButton from '@/components/PrimaryButton';
import Screen from '@/components/Screen';
import ScrollArea from '@/components/ScrollArea';
import SectionHeader from '@/components/SectionHeader';
import WordTile from '@/components/WordTile';
import { authenticatedFetch, sendRecommendationFeedback } from '@/lib/authClient';
import { useForegroundRefresh } from '@/hooks/useForegroundRefresh';
import { moduleRouteMap } from '@/hooks/useLearningNavigation';
import { atPosition, atStudyStep, partwayWord, resumePosition, type UnfinishedWord } from '@/lib/resume';
import type { DashboardData, Recommendation } from '@/lib/types';
import { formatReviewTime, laterToday } from '@/lib/reviewTime';
import { todayReviewKey } from '@/lib/reviewDay';
import { useLearningContext } from '@/context/LearningContext';
import { reviewedToday, useLearningSession, useNotStudyingPage } from '@/context/LearningSessionContext';
import { ios, spacing, textStyle, tidyText, warm } from '@/theme';
import { addBackListener } from '@/lib/expiredPrompt';

const MODULE_ROUTES: Record<string, string> = {
  character: '/character-learning',
  word: '/word-learning',
  collocation: '/collocation-learning',
  sentence: '/sentence-learning',
  exercise: '/exercise',
  urgent_review: '/exercise',
  scheduled_review: '/exercise',
  new_learning: '/word-learning',
};

/** 这个词从哪一步开始、大约多久（同网页） */
const planLine = (module: string | null, minutes: number) => {
  const time = `About\u00a0${minutes}\u00a0min`;
  const start: Record<string, string> = {
    entrance: ', starting with a\u00a0self\u2011check',
    character: ', starting with characters',
    word: ', starting with the\u00a0word\u00a0itself',
    collocation: ', starting with phrases',
    sentence: ', starting with sentences',
    exercise: ' for\u00a0this\u00a0word',
  };
  return `${time}${start[module ?? ''] ?? ''}`;
};

const TYPE_LABELS: Record<string, string> = {
  urgent_review: 'Review this first',
  scheduled_review: 'Review due',
  new_learning: 'New word',
  simple_recommendation: 'New word',
  all_caught_up: 'All caught up',
  system_default: 'Suggested',
};

/** 总进度的一行：名字、数字、深色进度条（颜色只表示对错和成就）。有一点进度就至少露出一小段：600 个词学了 1 个，按比例不到 1px，看着像没学过 */
function ProgressRow({ label, value, total, ratio }: { label: string; value: string | undefined; total?: string; ratio: number }) {
  return (
    <View style={styles.progressBlock} accessible accessibilityLabel={value === undefined ? label : `${label}: ${value}${total ? ` of ${total}` : ''}`}>
      <View style={styles.progressRow}>
        <Text style={styles.progressLabel}>{label}</Text>
        {value === undefined ? <Blank width={56} height={20} /> : (
          <Text style={styles.progressValue}>
            {value}
            {total ? <Text style={styles.progressTotal}> of {total}</Text> : null}
          </Text>
        )}
      </View>
      <View style={styles.progressTrack}>
        <View style={[styles.progressFill, { width: `${Math.min(100, ratio * 100)}%`, minWidth: ratio > 0 ? 6 : 0 }]} />
      </View>
    </View>
  );
}

/** 数字还没取到时占着同样大小的位置：下面的行不会等数字到了再往下跳，正要点就跑掉 */
const Blank = ({ width, height }: { width: number; height: number }) => <View style={[styles.blank, { width, height }]} />;

export default function LearningDashboard() {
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
  const continueWord = (word: UnfinishedWord) => {
    if (!atPosition(session, word)) updateSession(resumePosition(word));
    router.replace(moduleRouteMap[word.module] as any);
  };

  const startRecommendedLearning = () => {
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
  const hskLevel = overall?.hskLevel ?? 4;
  const levelProgress = overall?.levels?.[String(hskLevel)];
  const levelWords = levelProgress?.words ?? overall?.totalWords ?? 0;
  const levelStudied = levelProgress?.studied ?? overall?.studiedWords ?? 0;

  const mastery = overall?.averageMastery ?? 0;
  // 今天复习过的词今天不再出现，服务器可能还把它排在现在（刚答错的）：不算到期，和首页、今日复习一致。旧接口只给总数
  const reviewed = reviewedToday(session);
  const dueWordIds = dashboardData?.dueWordIds;
  const due = dueWordIds ? dueWordIds.filter(id => !reviewed.includes(id)).length : dashboardData?.dueReviews ?? 0;
  const nextReviewTime = recommendation?.next_review_at ? formatReviewTime(recommendation.next_review_at) : null;
  // 到期的都是今天复习过的：下一次见到是明天（同自评页）。一个到期的都没有时，是取数以后才到期的，照写现在
  const nextReview = nextReviewTime === 'now' && dueWordIds?.length && due === 0 ? 'tomorrow' : nextReviewTime;

  const statsNotice = statsFailed && !dashboardData && !error && !loading;
  const today = dashboardData?.todayStats;
  const isNewWord = Boolean(recommendation?.word_id) && !['urgent_review', 'scheduled_review'].includes(recommendation?.type ?? '');
  // 一题都没做过时没有正确率可说：写「–」，不写 0%（像是全答错了）
  const todayStats = [
    { value: today && String(today.wordsReviewed), label: today?.wordsReviewed === 1 ? 'Word studied' : 'Words studied' },
    { value: today && String(today.exercisesCompleted), label: today?.exercisesCompleted === 1 ? 'Exercise' : 'Exercises' },
    // 做过题、但还不到一分钟：不写 0
    { value: today && (today.studyTimeMinutes === 0 && today.exercisesCompleted > 0 ? '<1' : String(today.studyTimeMinutes)), label: today?.studyTimeMinutes === 1 ? 'Minute' : 'Minutes' },
    { value: today && (today.exercisesCompleted > 0 ? `${(today.averageAccuracy * 100).toFixed(0)}%` : '–'), label: 'Right first try' },
  ];
  const later = laterToday(dashboardData?.nextReviewAt);
  const reviewDetail = !dashboardData ? undefined
    : due > 0 ? `${due > 99 ? '99+' : due} due`
      : later ? `Next at ${later}`
        : reviewed.length > 0 ? 'All done' : 'None due';

  return (
    <Screen>
      <NavBar title="Progress" left={<NavButton label="Home" direction="back" onPress={() => router.replace('/')} />} />

      <ScrollArea contentContainerStyle={styles.content}>
        {/* 统计取到了、只有推荐没取到：下面的进度好好的，不能说进度没取到 */}
        {error && !recommendation && <LoadError title={statsFailed ? 'Couldn’t load your progress' : 'Couldn’t load your next word'} onRetry={reloadAll} />}

        {/* 暂时没有任务：不显示开始按钮。学完是成就，暖橙色图标 */}
        {recommendation && !recommendation.word_id && (nextReview === 'now' ? (
          // 新词学完了，但有词已经到期：不能说「全部完成」（同自评页）
          <MessageCard title="No new words left">Check today’s review for words that are due.</MessageCard>
        ) : (
          <MessageCard icon={<Icon name="done" size={44} color={warm.icon} />} title="You’re all caught up">
            {nextReview ? `Your next review is ${nextReview}.` : 'There are no new words to learn right now.'}
          </MessageCard>
        ))}

        {/* 推荐的下一个词：学什么、为什么、从哪开始要多久，和这一屏唯一的主按钮。还没取到时占着同样大的位置 */}
        {(recommendation?.word_id || (loading && !recommendation)) && (
          <View style={styles.section}>
            <SectionHeader title="Up next" icon="learn" />
            <View style={styles.card}>
              <View style={styles.recommendTop}>
                <WordTile word={recommendation?.word ?? ''} />
                <View style={styles.recommendInfo}>
                  {recommendation ? (
                    <>
                      <Text style={styles.recommendType}>{partway ? 'Partway through' : TYPE_LABELS[recommendation.type] ?? recommendation.type}</Text>
                      {!partway && recommendation.reason ? <Text style={styles.reason} {...tidyText}>{recommendation.reason}</Text> : null}
                      {/* 新词先做 VKS 自评，从哪一步学由自评决定 */}
                      <Text style={styles.reason} {...tidyText}>
                        {partway ? 'Pick up where you left off' : planLine(
                          recommendation.type === 'new_learning' ? 'entrance' : recommendation.recommended_module,
                          Math.max(1, Math.floor(recommendation.estimated_time / 60))
                        )}
                      </Text>
                    </>
                  ) : (
                    <>
                      <Blank width={96} height={22} />
                      <Blank width={170} height={18} />
                    </>
                  )}
                </View>
              </View>
              <PrimaryButton title={partway ? 'Continue' : 'Start now'} onPress={startRecommendedLearning} disabled={!recommendation} />
            </View>
          </View>
        )}

        {/* 推荐取到了、只有统计没取到：说一声，能重试（两样都没取到时上面已经有 Try again） */}
        {statsNotice && (
          <LoadError
            key={String(statsLoading)}
            title="Couldn’t load your numbers"
            loading={statsLoading}
            onRetry={() => void fetchDashboardData(userId, { retrying: true })}
          />
        )}

        {/* 今日统计：四个数字两行两列，数字黑色、说明灰色 */}
        {(today || !statsFailed) && (
          <View style={styles.section}>
            <SectionHeader title="Today" icon="today" />
            <View style={[styles.card, styles.statGrid]}>
              {todayStats.map(stat => (
                <View key={stat.label} style={styles.statCell} accessible accessibilityLabel={`${stat.label}: ${stat.value ?? 'loading'}`}>
                  {stat.value === undefined ? (
                    <View style={styles.statBlank}><Blank width={40} height={24} /></View>
                  ) : (
                    <Text style={styles.statValue}>{stat.value}</Text>
                  )}
                  <Text style={styles.statLabel}>{stat.label}</Text>
                </View>
              ))}
            </View>
          </View>
        )}

        {/* 按所选等级（三级或四级）的词算，和首页一致；旧接口没有这些字段时退回全部词 */}
        {(overall || !statsFailed) && (
          <View style={styles.section}>
            <SectionHeader title="Overall" icon="progress" />
            <View style={styles.card}>
              <ProgressRow
                label={overall ? `HSK ${hskLevel} words studied` : 'Words studied'}
                value={overall && String(levelStudied)}
                total={String(levelWords)}
                ratio={levelWords ? levelStudied / levelWords : 0}
              />
              {/* 每个词最近 10 题的正确率取平均：叫「掌握度」会让人以为是学会了多少 */}
              <ProgressRow
                label="Recent accuracy"
                value={overall && (overall.studiedWords > 0 ? `${(mastery * 100).toFixed(0)}%` : '–')}
                ratio={mastery}
              />
            </View>
          </View>
        )}

        <ListCard>
          <ListRow
            icon="review"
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
          {!isNewWord && !partway && !(loading && !recommendation) && (
            <ListRow
              icon="learn"
              label={unfinishedWord ? `Continue ${unfinishedWord.word}` : 'Learn a new word'}
              divider
              onPress={() => {
                sendRecommendationFeedback(userId, recommendation?.recommendationId, false, unfinishedWord ? unfinishedWord.module : 'word-learning-entrance');
                if (unfinishedWord) continueWord(unfinishedWord);
                else router.replace('/word-learning-entrance');
              }}
            />
          )}
        </ListCard>
      </ScrollArea>
    </Screen>
  );
}

const styles = StyleSheet.create({
  content: { paddingHorizontal: spacing.xl, paddingVertical: spacing.lg, gap: spacing['2xl'] },
  section: { gap: spacing.sm },
  card: { backgroundColor: ios.surface, borderRadius: 16, padding: spacing.lg, gap: spacing.lg },
  blank: { borderRadius: 6, backgroundColor: ios.fill, marginVertical: 1 },
  recommendTop: { flexDirection: 'row', alignItems: 'center', gap: spacing.lg },
  recommendInfo: { flex: 1, gap: 2 },
  recommendType: { ...textStyle.headline, color: ios.label },
  reason: { ...textStyle.subheadline, color: ios.secondaryLabel },
  statGrid: { flexDirection: 'row', flexWrap: 'wrap', rowGap: spacing.lg, columnGap: 0 },
  statCell: { width: '50%', gap: 2 },
  statBlank: { minHeight: 34, justifyContent: 'center' },
  statValue: { fontSize: 28, lineHeight: 34, fontWeight: '700', color: ios.label, fontVariant: ['tabular-nums'] },
  statLabel: { ...textStyle.subheadline, color: ios.secondaryLabel },
  progressBlock: { gap: spacing.sm },
  progressRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'baseline', gap: spacing.md },
  progressLabel: { ...textStyle.callout, color: ios.label, flexShrink: 1 },
  progressValue: { ...textStyle.headline, color: ios.label, fontVariant: ['tabular-nums'] },
  progressTotal: { ...textStyle.subheadline, fontWeight: '400', color: ios.secondaryLabel },
  progressTrack: { height: 6, borderRadius: 999, backgroundColor: ios.fill, overflow: 'hidden' },
  progressFill: { height: 6, borderRadius: 999, backgroundColor: ios.label },
});
