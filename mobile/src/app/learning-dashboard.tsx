// 源文件：pages/learning-dashboard.tsx（网页版）。RN 版：跳转用 router.replace。
import { router } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { announce } from '@/lib/announce';
import Icon from '@/components/Icon';
import NavBar, { NavButton } from '@/components/NavBar';
import PrimaryButton from '@/components/PrimaryButton';
import SecondaryButton from '@/components/SecondaryButton';
import Screen from '@/components/Screen';
import SectionHeader from '@/components/SectionHeader';
import { authenticatedFetch, sendRecommendationFeedback } from '@/lib/authClient';
import { useForegroundRefresh } from '@/hooks/useForegroundRefresh';
import { useCarriedTapGuard } from '@/hooks/useTapSettle';
import type { DashboardData, Recommendation } from '@/lib/types';
import { formatReviewTime } from '@/lib/reviewTime';
import { todayReviewKey } from '@/lib/reviewDay';
import { useLearningContext } from '@/context/LearningContext';
import { reviewedToday, useLearningSession, useNotStudyingPage } from '@/context/LearningSessionContext';
import { hanzi, ios, spacing, textStyle, warm } from '@/theme';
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

const MODULE_LABELS: Record<string, string> = {
  character: 'Characters',
  word: 'Word',
  collocation: 'Phrases',
  sentence: 'Sentences',
  exercise: 'Practice',
  urgent_review: 'Urgent review',
  scheduled_review: 'Scheduled review',
  new_learning: 'New word',
};

const TYPE_LABELS: Record<string, string> = {
  urgent_review: 'Urgent review',
  scheduled_review: 'Review due',
  new_learning: 'New word',
  simple_recommendation: 'New word',
  all_caught_up: 'All caught up',
  system_default: 'Suggested',
};

export default function LearningDashboard() {
  const { userId } = useLearningContext();
  const { session, updateSession } = useLearningSession();
  // 不在学的页面：刚离开的学习页不用等交接时间，暂存的服务器位置马上按时间比较
  useNotStudyingPage();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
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
        setError(null);
      }
      const response = await authenticatedFetch(`/api/adaptive/recommendation/${requestUser}`);
      const result = await response.json();
      if (!current()) return;
      if (response.ok && result.success) {
        recommendationFailedRef.current = false;
        setError(null);
        recommendationForRef.current = requestUser;
        recommendationDayRef.current = requestedDay;
        setRecommendation(result.data);
      } else {
        recommendationFailedRef.current = true;
        if (!quiet) setError(result.error || 'The service is unavailable');
      }
    } catch {
      if (current()) recommendationFailedRef.current = true;
      if (current() && !quiet) {
        setError('Couldn’t connect. Please try again later.');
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
    setError(null);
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

  const startRecommendedLearning = () => {
    if (!recommendation?.word_id) return;
    if (!recommendationIsCurrent()) {
      // 推荐是昨天取的（停在看板跨过了午夜）：不开始旧的，重新取今天的统计和推荐
      reloadAll();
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

  const learnedRatio = levelWords ? levelStudied / levelWords : 0;
  const mastery = dashboardData?.overallProgress.averageMastery ?? 0;
  // 今天复习过的词今天不再出现，服务器可能还把它排在现在（刚答错的）：不算到期，和首页、今日复习一致。旧接口只给总数
  const reviewed = reviewedToday(session);
  const dueWordIds = dashboardData?.dueWordIds;
  const due = dueWordIds ? dueWordIds.filter(id => !reviewed.includes(id)).length : dashboardData?.dueReviews ?? 0;
  const nextReviewTime = recommendation?.next_review_at ? formatReviewTime(recommendation.next_review_at) : null;
  // 到期的都是今天复习过的：下一次见到是明天（同自评页）。一个到期的都没有时，是取数以后才到期的，照写现在
  const nextReview = nextReviewTime === 'now' && dueWordIds?.length && due === 0 ? 'tomorrow' : nextReviewTime;

  // 没取到时念出来；重试又没取到，再念一遍
  const statsNotice = statsFailed && !dashboardData && !error && !loading;
  useEffect(() => {
    if (error) announce(error);
  }, [error]);
  useEffect(() => {
    if (statsNotice && !statsLoading) announce('Couldn’t load your progress.');
  }, [statsNotice, statsLoading]);

  // 列表的行不是主次按钮：连点的第二下会落到下一页的按钮上，也要记
  const guard = useCarriedTapGuard();

  return (
    <Screen>
      <NavBar title="Dashboard" left={<NavButton label="Home" direction="back" onPress={() => router.replace('/')} />} />

      <ScrollView style={styles.flex} contentContainerStyle={styles.content}>
        {loading && !recommendation && (
          <View style={[styles.card, styles.centerCard]}>
            <ActivityIndicator color={ios.secondaryLabel} />
            <Text style={styles.muted}>Loading your progress…</Text>
          </View>
        )}

        {error && !recommendation && (
          <View style={styles.card} accessibilityRole="alert">
            <View style={styles.errorRow}>
              <Icon name="warning" size={17} color={ios.red} />
              <Text style={styles.errorText}>{error}</Text>
            </View>
            <SecondaryButton title="Reload" onCard onPress={reloadAll} />
          </View>
        )}

        {/* 暂时没有任务：学完是成就，暖橙色图标 */}
        {recommendation && !recommendation.word_id && (nextReview === 'now' ? (
          // 新词学完了，但有词已经到期：不能说「全部完成」（同自评页）
          <View style={[styles.card, styles.centerCard]}>
            <Text style={styles.caughtUpTitle}>No new words left</Text>
            <Text style={styles.caughtUpText}>Check today’s review for words that are due.</Text>
          </View>
        ) : (
          <View style={[styles.card, styles.centerCard]}>
            <Icon name="done" size={40} color={warm.icon} />
            <Text style={styles.caughtUpTitle}>You’re all caught up</Text>
            <Text style={styles.caughtUpText}>
              {nextReview ? `Your next review is ${nextReview}.` : 'There are no new words to learn right now.'}
            </Text>
          </View>
        ))}

        {/* 推荐的下一个词：词放在浅灰字格里（同单词页的字块），这一屏唯一的主按钮 */}
        {recommendation?.word_id && (
          <View style={styles.section}>
            <SectionHeader title="Up next" icon="learn" />
            <View style={styles.card}>
              <View style={styles.recommendTop}>
                <View style={styles.tile}>
                  <Text style={styles.tileText} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.5}>
                    {recommendation.word}
                  </Text>
                </View>
                <View style={styles.recommendInfo}>
                  <Text style={styles.recommendType}>{TYPE_LABELS[recommendation.type] ?? recommendation.type}</Text>
                  {recommendation.reason ? <Text style={styles.reason}>{recommendation.reason}</Text> : null}
                  <Text style={styles.meta}>
                    {recommendation.type === 'new_learning'
                      ? 'Starts with a self\u2011check'
                      : `Starts at ${MODULE_LABELS[recommendation.recommended_module || recommendation.type] ?? 'Word'}`}
                    {`, about\u00a0${Math.max(1, Math.floor(recommendation.estimated_time / 60))}\u00a0min`}
                  </Text>
                </View>
              </View>
              <PrimaryButton title="Start now" onPress={startRecommendedLearning} />
            </View>
          </View>
        )}

        {/* 推荐取到了、只有统计没取到：说一声，能重试（两样都没取到时上面已经有 Reload） */}
        {statsNotice && (
          <View style={styles.card} accessibilityRole="alert">
            <View style={styles.errorRow}>
              <Icon name="warning" size={17} color={ios.red} />
              <Text style={styles.errorText}>Couldn’t load your progress.</Text>
            </View>
            <SecondaryButton title="Try again" onCard loading={statsLoading} onPress={() => void fetchDashboardData(userId, { retrying: true })} />
          </View>
        )}

        {/* 今日统计：四个数字两行两列，数字黑色、说明灰色 */}
        {dashboardData && (
          <View style={styles.section}>
            <SectionHeader title="Today" icon="today" />
            <View style={[styles.card, styles.statGrid]}>
              {[
                { value: String(dashboardData.todayStats.wordsReviewed), label: 'Words studied' },
                { value: String(dashboardData.todayStats.exercisesCompleted), label: 'Exercises' },
                { value: String(dashboardData.todayStats.studyTimeMinutes), label: 'Minutes' },
                { value: `${(dashboardData.todayStats.averageAccuracy * 100).toFixed(0)}%`, label: 'Accuracy' },
              ].map(stat => (
                <View key={stat.label} style={styles.statCell} accessible accessibilityLabel={`${stat.label}: ${stat.value}`}>
                  <Text style={styles.statValue}>{stat.value}</Text>
                  <Text style={styles.statLabel}>{stat.label}</Text>
                </View>
              ))}
            </View>
          </View>
        )}

        {/* 整体进度：进度条用中性深色（颜色只表示对错和成就） */}
        {dashboardData && (
          <View style={styles.section}>
            <SectionHeader title="Overall" icon="progress" />
            <View style={styles.card}>
              <View style={styles.progressBlock} accessible accessibilityLabel={`HSK ${hskLevel} words learned: ${levelStudied} of ${levelWords}`}>
                <View style={styles.progressRow}>
                  <Text style={styles.progressLabel}>HSK {hskLevel} words learned</Text>
                  <Text style={styles.progressValue}>
                    {levelStudied}
                    <Text style={styles.progressTotal}> / {levelWords}</Text>
                  </Text>
                </View>
                <View style={styles.progressTrack}>
                  {/* 学过就至少露出一小段：1 / 600 时按比例不到 1px，看着像没进度 */}
                  <View style={[styles.progressFill, { width: `${Math.min(100, learnedRatio * 100)}%`, minWidth: levelStudied > 0 ? 6 : 0 }]} />
                </View>
              </View>
              <View style={styles.progressBlock} accessible accessibilityLabel={`Average mastery: ${(mastery * 100).toFixed(1)} percent`}>
                <View style={styles.progressRow}>
                  <Text style={styles.progressLabel}>Average mastery</Text>
                  <Text style={styles.progressValue}>{(mastery * 100).toFixed(1)}%</Text>
                </View>
                <View style={styles.progressTrack}>
                  <View style={[styles.progressFill, { width: `${Math.min(100, mastery * 100)}%`, minWidth: mastery > 0 ? 6 : 0 }]} />
                </View>
              </View>
            </View>
          </View>
        )}

        {/* 去别处：iOS 分组列表，灰色图标、右边说明文字和「›」 */}
        <View style={styles.list}>
          <Pressable
            style={({ pressed }) => [styles.listRow, pressed && styles.listRowPressed]}
            onPress={guard(() => {
              sendRecommendationFeedback(userId, recommendation?.recommendationId, false, 'today-review');
              router.replace('/today-review');
            })}
            accessibilityRole="button"
            accessibilityLabel={due > 0 ? `Today’s review, ${due} due` : 'Today’s review'}
          >
            <View style={styles.listIcon}>
              <Icon name="review" size={15} color={ios.secondaryLabel} />
            </View>
            <Text style={styles.listLabel}>Today’s review</Text>
            {due > 0 && <Text style={styles.listDetail}>{due > 99 ? '99+' : due} due</Text>}
            <Icon name="forward" size={14} color={ios.tertiaryLabel} />
          </Pressable>
          <Pressable
            style={({ pressed }) => [styles.listRow, styles.listRowDivider, pressed && styles.listRowPressed]}
            onPress={guard(() => {
              sendRecommendationFeedback(userId, recommendation?.recommendationId, false, 'word-learning-entrance');
              router.replace('/word-learning-entrance');
            })}
            accessibilityRole="button"
          >
            <View style={styles.listIcon}>
              <Icon name="learn" size={15} color={ios.secondaryLabel} />
            </View>
            <Text style={styles.listLabel}>Learn a new word</Text>
            <Icon name="forward" size={14} color={ios.tertiaryLabel} />
          </Pressable>
        </View>
      </ScrollView>
    </Screen>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  content: { paddingHorizontal: spacing.xl, paddingTop: spacing.md, paddingBottom: spacing['2xl'], gap: spacing['2xl'] },
  section: { gap: spacing.sm },
  card: { backgroundColor: ios.surface, borderRadius: 16, padding: spacing.lg, gap: spacing.lg },
  centerCard: { alignItems: 'center', gap: spacing.sm, paddingVertical: spacing['2xl'] },
  muted: { ...textStyle.subheadline, color: ios.secondaryLabel, textAlign: 'center' },
  errorRow: { flexDirection: 'row', alignItems: 'flex-start', gap: spacing.sm, paddingHorizontal: spacing.xs },
  errorText: { ...textStyle.subheadline, color: ios.red, flex: 1 },
  caughtUpTitle: { ...textStyle.title3, color: ios.label },
  caughtUpText: { ...textStyle.subheadline, color: ios.secondaryLabel, textAlign: 'center' },
  recommendTop: { flexDirection: 'row', alignItems: 'center', gap: spacing.lg },
  tile: {
    width: 76,
    height: 76,
    borderRadius: 16,
    backgroundColor: ios.groupedBg,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 6,
  },
  tileText: { fontSize: 30, color: ios.label, ...hanzi },
  recommendInfo: { flex: 1, gap: 2 },
  recommendType: { ...textStyle.headline, color: ios.label },
  reason: { ...textStyle.subheadline, color: ios.secondaryLabel },
  meta: { ...textStyle.subheadline, color: ios.secondaryLabel },
  statGrid: { flexDirection: 'row', flexWrap: 'wrap', rowGap: spacing.lg, columnGap: 0 },
  statCell: { width: '50%', gap: 2 },
  statValue: { fontSize: 28, fontWeight: '700', color: ios.label, fontVariant: ['tabular-nums'] },
  statLabel: { ...textStyle.subheadline, color: ios.secondaryLabel },
  progressBlock: { gap: spacing.sm },
  progressRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'baseline', gap: spacing.md },
  progressLabel: { ...textStyle.callout, color: ios.label, flexShrink: 1 },
  progressValue: { ...textStyle.headline, color: ios.label, fontVariant: ['tabular-nums'] },
  progressTotal: { ...textStyle.subheadline, fontWeight: '400', color: ios.secondaryLabel },
  progressTrack: { height: 6, borderRadius: 999, backgroundColor: ios.fill, overflow: 'hidden' },
  progressFill: { height: 6, borderRadius: 999, backgroundColor: ios.label },
  list: { backgroundColor: ios.surface, borderRadius: 16, overflow: 'hidden' },
  listRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, minHeight: 52, paddingHorizontal: spacing.lg },
  listRowDivider: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: ios.separator },
  listRowPressed: { backgroundColor: ios.fill },
  listIcon: { width: 28, height: 28, borderRadius: 7, backgroundColor: ios.fill, alignItems: 'center', justifyContent: 'center' },
  listLabel: { ...textStyle.body, color: ios.label, flex: 1 },
  listDetail: { ...textStyle.body, color: ios.secondaryLabel, fontVariant: ['tabular-nums'] },
});
