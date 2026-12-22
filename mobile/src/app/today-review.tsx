// 源文件：pages/today-review.tsx（网页版）。RN 版：跳转用 router.replace。
import { router } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import Icon from '@/components/Icon';
import NavBar, { NavButton, NavNote } from '@/components/NavBar';
import PrimaryButton from '@/components/PrimaryButton';
import Screen from '@/components/Screen';
import SecondaryButton from '@/components/SecondaryButton';
import { authenticatedFetch } from '@/lib/authClient';
import { useForegroundRefresh } from '@/hooks/useForegroundRefresh';
import type { ReviewItem } from '@/lib/types';
import { useLearningContext } from '@/context/LearningContext';
import { reviewedToday, todayReviewKey, useLearningSession, useNotStudyingPage } from '@/context/LearningSessionContext';
import { hanzi, ios, pinyinColor, spacing, textStyle, warm } from '@/theme';
import { addBackListener } from '@/lib/expiredPrompt';

const REVIEW_TYPE_LABELS: Record<string, string> = {
  definition: 'meaning',
  collocation: 'phrases',
  // 窄屏不折行，用连字符
  fill_word: 'fill\u2011in',
};

const MODULE_ROUTES: Record<string, string> = {
  character: '/character-learning',
  word: '/word-learning',
  collocation: '/collocation-learning',
  sentence: '/sentence-learning',
  exercise: '/exercise',
};

const MODULE_LABELS: Record<string, string> = {
  character: 'Characters',
  word: 'Word',
  collocation: 'Phrases',
  sentence: 'Sentences',
  exercise: 'Practice',
};

export default function TodayReview() {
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
  // 隐藏今天已经复习完的词（当天有效；中途退出的词不隐藏）
  const reviewed = reviewedToday(session);
  const reviews = dueReviews.filter(r => !reviewed.includes(r.word_id));
  // 正在静默重取（回到前台）：显示的还是上次的列表。上次是空的（「复习完了」）时，新词按钮等它回来再放开：
  // 第二天回来，上次的空列表是昨天的，直接去学新词会跳过今天到期的复习
  const [refreshing, setRefreshing] = useState(false);
  // 静默重取失败时看显示的是不是空列表（闭包里的 reviews 是发请求时的）
  const shownCountRef = useRef(0);
  shownCountRef.current = reviews.length;
  // 列表是哪天取到的：一直停在前台过了午夜，点新词按钮时先重取（昨天的空列表不含今天到期的）
  const loadedDayRef = useRef<string | null>(null);
  // 上次取列表失败了（静默重取失败时列表照常显示，loadedDayRef 不动）：回前台时接着重取
  const refreshFailedRef = useRef(false);

  // 请求序号：重取（回到前台、点重试）时旧请求晚到的结果不覆盖新的
  const requestSeqRef = useRef(0);
  /** quiet：回到前台时的静默重取，列表照常显示、不转圈；取不到就留着原来的 */
  const fetchDueReviews = async ({ quiet = false }: { quiet?: boolean } = {}) => {
    const requestUser = userId;
    if (!requestUser) return;
    const seq = ++requestSeqRef.current;
    const current = () => currentUserRef.current === requestUser && requestSeqRef.current === seq;
    try {
      setRefreshing(quiet);
      if (!quiet) {
        setLoading(true);
        setError(null);
        setLoadedFor(null);
        setReviews([]);
        loadedDayRef.current = null;
      }
      // 列表算哪天的按发请求这一刻：午夜前查、午夜后才回来的空列表是昨天的
      const requestedDay = todayReviewKey();
      // limit 取足：前端还要再滤掉今天复习过的词，后端只给前 N 个的话，排在后面的到期词会被挡住
      const response = await authenticatedFetch(`/api/review/user/${requestUser}/due?limit=200`);
      const result = await response.json();
      if (!current()) return;
      if (response.ok && result.success) {
        refreshFailedRef.current = false;
        loadedDayRef.current = requestedDay;
        setError(null);
        setReviews(result.data);
        setLoadedFor(requestUser);
      } else {
        refreshFailedRef.current = true;
        if (!quiet || shownCountRef.current === 0) {
          // 静默重取失败、显示的是空列表：不能接着说「复习完了」（可能是昨天的），报错让学习者重试
          setError(result.error || 'The service is unavailable');
        }
      }
    } catch {
      if (current()) refreshFailedRef.current = true;
      if (current() && (!quiet || shownCountRef.current === 0)) {
        setError('Couldn’t connect. Please try again later.');
      }
    } finally {
      if (current()) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  };

  useEffect(() => {
    refreshFailedRef.current = false;  // 上一个身份的失败不算到新身份头上
    fetchDueReviews();
  }, [userId]);

  // 常驻后台久了再回来：到期列表静默重取（第二天回来不能还是昨天的）
  // 按列表是哪天取的判断：跨日后点按钮已经重新加载过，短暂切出去回来不再重取；回前台重取失败了，下次回来接着重取
  const refreshKey = useForegroundRefresh(undefined, () => (refreshFailedRef.current ? null : loadedDayRef.current));
  useEffect(() => {
    // 还没成功取到过（首次加载还在路上或失败了）：照常加载，有转圈、失败报错；取到过才静默重取。
    // 列表是别的日子取的（过了午夜）也照常加载：昨天的列表已经过时，按今天过滤还会把昨天复习过的词放出来
    if (refreshKey > 0) {
      void fetchDueReviews({ quiet: loadedFor === userId && loadedDayRef.current === todayReviewKey() });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshKey]);

  // 安卓返回键离开本轮复习、回首页
  useEffect(() => {
    const sub = addBackListener(() => {
      updateSession({ reviewMode: null });
      router.replace('/');
      return true;
    });
    return () => sub.remove();
  }, [updateSession]);

  // 复习清空后退出复习模式，之后学完的词照常去学习看板。只退出模式、保留今天的已复习记录。
  useEffect(() => {
    if (hydrated && loadedFor === userId && reviews.length === 0 && session.reviewMode && !leavingRef.current) {
      updateSession({ reviewMode: null });
    }
  }, [hydrated, loadedFor, userId, reviews.length, session.reviewMode, updateSession]);

  const startReview = (review: ReviewItem) => {
    // 列表不是今天（或不是这个身份）取的：一直停在这页过了午夜，昨天的列表里可能有昨天复习过的词（今天的过滤不再藏它们）、
    // 也没有今天新到期的。先照常重取，学习者看到今天的列表再点
    if (loadedFor !== userId || loadedDayRef.current !== todayReviewKey()) {
      void fetchDueReviews();
      return;
    }
    leavingRef.current = true;
    updateSession({
      wordId: review.word_id,
      word: review.word,
      module: review.recommended_module,
      entryModule: review.recommended_module,
      vksLevel: undefined,
      recommendationId: null,
      reviewMode: true,
      lastUpdated: new Date().toISOString(),
    });
    const route = MODULE_ROUTES[review.recommended_module] || '/word-learning';
    router.replace(route as any);
  };

  const leaveReview = () => {
    updateSession({ reviewMode: null });
    router.replace('/');
  };

  if (loading) {
    return (
      <Screen>
        {/* 弱网下可能要等很久：加载中也能回首页（iOS 关了边缘右滑返回） */}
        <NavBar title="Review" left={<NavButton label="Home" direction="back" onPress={leaveReview} />} />
        <View style={styles.centerPane}>
          <ActivityIndicator color={ios.secondaryLabel} />
          <Text style={styles.muted}>Loading reviews…</Text>
        </View>
      </Screen>
    );
  }

  return (
    <Screen>
      <NavBar
        title="Review"
        left={<NavButton label="Home" direction="back" onPress={leaveReview} />}
        right={reviews.length > 0 ? <NavNote accessibilityLabel={`${reviews.length} due`}>{reviews.length} due</NavNote> : null}
      />

      <ScrollView style={styles.flex} contentContainerStyle={styles.content}>
        {error && (
          <View style={styles.errorBlock} accessibilityRole="alert">
            <View style={styles.errorRow}>
              <Icon name="warning" size={17} color={ios.red} />
              <Text style={styles.errorText}>{error}</Text>
            </View>
            <SecondaryButton title="Reload" onPress={fetchDueReviews} />
          </View>
        )}

        {/* 复习清空是成就：暖橙色图标 */}
        {!error && reviews.length === 0 && (
          <View style={styles.doneCard}>
            <Icon name="done" size={44} color={warm.icon} />
            <Text style={styles.doneTitle}>All reviews done</Text>
            <Text style={styles.doneText}>You’ve completed all your reviews for today.</Text>
          </View>
        )}

        {!error && reviews.length > 1 && (
          <Text style={styles.hint}>{"Start at the top — these are the words you're most likely to forget."}</Text>
        )}

        {/* 每个到期的词一张卡，整张可点（右边「›」）：词和拼音、复习进度、掌握度 */}
        {reviews.map((review, index) => {
          const remaining = review.reviews_remaining;
          const types = (review.review_types ?? []).map(t => REVIEW_TYPE_LABELS[t] ?? t).join(', ');
          return (
            <Pressable
              key={`${review.word_id}-${index}`}
              style={({ pressed }) => [styles.card, pressed && styles.cardPressed]}
              onPress={() => startReview(review)}
              accessibilityRole="button"
              accessibilityLabel={`Review ${review.word}`}
            >
              <View style={styles.cardTop}>
                <View style={styles.wordBlock}>
                  <Text style={styles.wordText}>{review.word}</Text>
                  {review.pinyin && review.pinyin !== review.word ? <Text style={styles.pinyin}>{review.pinyin}</Text> : null}
                </View>
                <Icon name="forward" size={16} color={ios.tertiaryLabel} />
              </View>

              <Text style={styles.meta}>
                Reviewed {review.review_count ?? 0} {(review.review_count ?? 0) === 1 ? 'time' : 'times'}
                {review.days_overdue > 0
                  ? ` · ${review.days_overdue} ${review.days_overdue === 1 ? 'day' : 'days'} overdue`
                  : ''}
              </Text>
              {remaining !== undefined && (
                <Text style={styles.meta}>
                  {remaining > 0
                    ? `${remaining} more ${remaining === 1 ? 'review' : 'reviews'}${types ? ` · ${types}` : ''}`
                    : 'Mastered · keeping it fresh'}
                </Text>
              )}

              {/* 掌握度：中性深色进度条（红绿只表示对错，不拿来分档） */}
              <View style={styles.masteryRow} accessible accessibilityLabel={`Mastery ${(review.mastery_level * 100).toFixed(0)} percent`}>
                <Text style={styles.masteryLabel}>Mastery</Text>
                <View style={styles.masteryTrack}>
                  <View style={[styles.masteryFill, { width: `${Math.min(100, review.mastery_level * 100)}%` }]} />
                </View>
                <Text style={styles.masteryValue}>{(review.mastery_level * 100).toFixed(0)}%</Text>
              </View>

              <Text style={styles.startsAt}>Starts at {MODULE_LABELS[review.recommended_module] ?? 'Word'}</Text>
            </Pressable>
          );
        })}
      </ScrollView>

      <View style={styles.footer}>
        {reviews.length > 0 ? (
          <PrimaryButton
            title={session.reviewMode ? `Continue review (${reviews.length} left)` : 'Start first review'}
            onPress={() => reviews[0] && startReview(reviews[0])}
          />
        ) : !error ? (
          <PrimaryButton
            title="Learn a new word"
            loading={refreshing}
            disabled={refreshing}
            onPress={() => {
              if (loadedDayRef.current !== todayReviewKey()) {
                // 跨了午夜：先重取（照常加载，清掉昨天的列表），取回来还是空的再点就去学新词
                void fetchDueReviews();
                return;
              }
              router.replace('/word-learning-entrance');
            }}
          />
        ) : null}
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  centerPane: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: spacing.md },
  muted: { ...textStyle.subheadline, color: ios.secondaryLabel },
  content: { paddingHorizontal: spacing.xl, paddingTop: spacing.md, paddingBottom: spacing.xl, gap: spacing.md },
  errorBlock: { gap: spacing.md },
  errorRow: { flexDirection: 'row', alignItems: 'flex-start', gap: spacing.sm, paddingHorizontal: spacing.xs },
  errorText: { ...textStyle.subheadline, color: ios.red, flex: 1 },
  doneCard: {
    backgroundColor: ios.surface,
    borderRadius: 22,
    padding: spacing['2xl'],
    alignItems: 'center',
    gap: spacing.sm,
  },
  doneTitle: { ...textStyle.title2, color: ios.label, marginTop: spacing.xs },
  doneText: { ...textStyle.body, color: ios.secondaryLabel, textAlign: 'center' },
  hint: { ...textStyle.subheadline, color: ios.secondaryLabel, paddingHorizontal: spacing.xs },
  card: { backgroundColor: ios.surface, borderRadius: 16, padding: spacing.lg, gap: 4 },
  cardPressed: { backgroundColor: ios.fill },
  cardTop: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, marginBottom: 2 },
  wordBlock: { flex: 1, flexDirection: 'row', alignItems: 'baseline', flexWrap: 'wrap', columnGap: spacing.md },
  wordText: { fontSize: 26, color: ios.label, ...hanzi },
  pinyin: { fontSize: 17, fontWeight: '500', color: pinyinColor },
  meta: { ...textStyle.subheadline, color: ios.secondaryLabel },
  masteryRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, marginTop: spacing.sm },
  masteryLabel: { ...textStyle.subheadline, color: ios.secondaryLabel },
  masteryTrack: { flex: 1, height: 6, borderRadius: 999, backgroundColor: ios.fill, overflow: 'hidden' },
  masteryFill: { height: 6, borderRadius: 999, backgroundColor: ios.label },
  masteryValue: { ...textStyle.subheadline, fontWeight: '600', color: ios.label, fontVariant: ['tabular-nums'], minWidth: 40, textAlign: 'right' },
  startsAt: { ...textStyle.subheadline, color: ios.secondaryLabel, marginTop: spacing.xs },
  footer: { paddingHorizontal: spacing.xl, paddingVertical: spacing.sm },
});
