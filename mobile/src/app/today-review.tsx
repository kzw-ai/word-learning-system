// 源文件：pages/today-review.tsx（网页版）。RN 版：跳转用 router.replace。
import { router, useLocalSearchParams } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import Icon from '@/components/Icon';
import { LoadError, Loading } from '@/components/LoadState';
import MessageCard from '@/components/MessageCard';
import NavBar, { NavButton, NavNote } from '@/components/NavBar';
import PrimaryButton from '@/components/PrimaryButton';
import Screen from '@/components/Screen';
import ScrollArea from '@/components/ScrollArea';
import { authenticatedFetch } from '@/lib/authClient';
import { useForegroundRefresh } from '@/hooks/useForegroundRefresh';
import { moduleRouteMap } from '@/hooks/useLearningNavigation';
import { partwayWord, resumePosition, type UnfinishedWord } from '@/lib/resume';
import { formatReviewTime, laterToday } from '@/lib/reviewTime';
import type { ReviewItem } from '@/lib/types';
import { useLearningContext } from '@/context/LearningContext';
import { reviewedToday, todayReviewKey, useLearningSession, useNotStudyingPage } from '@/context/LearningSessionContext';
import { useCarriedTapGuard } from '@/hooks/useTapSettle';
import { hanzi, ios, pinyinColor, spacing, textStyle, tidyText, warm } from '@/theme';
import { addBackListener } from '@/lib/expiredPrompt';

const MODULE_ROUTES: Record<string, string> = {
  character: '/character-learning',
  word: '/word-learning',
  collocation: '/collocation-learning',
  sentence: '/sentence-learning',
  exercise: '/exercise',
};

/** 卡片第二行：练过几次、还要复习几次。次数是有作答的节数，刚学过一次也算 1，所以写 Practiced 不写 Reviewed */
const reviewNote = ({ review_count: practiced = 0, reviews_remaining: remaining, missed_last_time: missed }: ReviewItem) => [
  practiced > 0 ? `Practiced ${practiced} ${practiced === 1 ? 'time' : 'times'}` : null,
  remaining === undefined ? null
    // 次数都够了、上次却答错了，才又排回来的：不能写「Mastered」
    : remaining <= 0 && missed ? 'Missed last time'
    : remaining > 0 ? `${remaining}\u00a0more\u00a0planned` : 'Mastered, keeping it fresh',
].filter(Boolean).join(' · ');

export default function TodayReview() {
  const { userId } = useLearningContext();
  const { session, hydrated, updateSession } = useLearningSession();
  // 不在学的页面：刚离开的学习页不用等交接时间，暂存的服务器位置马上按时间比较
  useNotStudyingPage();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  // 还没到期的词里最早的那个什么时候到（UTC 字符串）
  const [nextReviewAt, setNextReviewAt] = useState<string | null>(null);
  const [dueReviews, setReviews] = useState<ReviewItem[]>([]);
  // 学到一半的词：复习完了接着学它，不另开一个新词（见 lib/resume.ts）
  const [currentWord, setCurrentWord] = useState<{ wordId: number; practiced: boolean } | null>(null);
  const [unfinished, setUnfinished] = useState<UnfinishedWord | null>(null);
  const positionRef = useRef(session.wordId ?? null);
  positionRef.current = session.wordId ?? null;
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
        setError(false);
        setLoadedFor(null);
        setReviews([]);
        loadedDayRef.current = null;
      }
      // 列表算哪天的按发请求这一刻：午夜前查、午夜后才回来的空列表是昨天的
      const requestedDay = todayReviewKey();
      // limit 取足：前端还要再滤掉今天复习过的词，后端只给前 N 个的话，排在后面的到期词会被挡住
      const at = positionRef.current;
      const response = await authenticatedFetch(`/api/review/user/${requestUser}/due?limit=200${at ? `&current=${at}` : ''}`);
      const result = await response.json();
      if (!current()) return;
      if (response.ok && result.success) {
        refreshFailedRef.current = false;
        loadedDayRef.current = requestedDay;
        setError(false);
        setReviews(result.data);
        setNextReviewAt(result.nextReviewAt ?? null);
        setCurrentWord(result.current ?? null);
        setUnfinished(result.unfinished ?? null);
        setLoadedFor(requestUser);
      } else {
        refreshFailedRef.current = true;
        if (!quiet || shownCountRef.current === 0) {
          // 静默重取失败、显示的是空列表：不能接着说「复习完了」（可能是昨天的），报错让学习者重试
          setError(true);
        }
      }
    } catch {
      if (current()) refreshFailedRef.current = true;
      if (current() && (!quiet || shownCountRef.current === 0)) {
        setError(true);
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

  const partway = partwayWord(session, currentWord, unfinished);
  // 今天晚些时候还有要复习的：只说现在没有，不说今天的都做完了（首页、看板这时写的是「Next at 8:25 PM」）
  const later = laterToday(nextReviewAt);
  const guard = useCarriedTapGuard();
  const leaveReview = () => {
    updateSession({ reviewMode: null });
    router.replace('/');
  };

  // 首页的「Review 3 words」、小结的「Continue reviewing」带着 next=1 过来：取到列表就直接开始第一个，
  // 不用每个词都在列表上再点一次。只在进来的这一次；没有到期的就停在这页
  const wantsNext = useLocalSearchParams<{ next?: string }>().next === '1';
  const autoStartRef = useRef(false);
  const [autoStartOver, setAutoStartOver] = useState(false);
  const listReady = !loading && loadedFor === userId && !error;
  const starting = wantsNext && !autoStartOver && (!listReady || reviews.length > 0) && !error;
  useEffect(() => {
    if (!wantsNext || !listReady || !hydrated || autoStartRef.current) return;
    if (reviews.length === 0) {
      autoStartRef.current = true;
      setAutoStartOver(true);
      return;
    }
    // 列表刚取到就过了午夜：startReview 只是去重取，等新的一份回来再开始。先记成「已经开始过」的话，会一直停在加载中
    autoStartRef.current = loadedDayRef.current === todayReviewKey();
    startReview(reviews[0]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wantsNext, listReady, hydrated, reviews.length]);

  if (loading || starting) {
    return (
      <Screen>
        {/* 弱网下可能要等很久：加载中也能回首页（iOS 关了边缘右滑返回） */}
        <NavBar title="Review" left={<NavButton label="Home" direction="back" onPress={leaveReview} />} />
        <View style={styles.pane}>
          <Loading>Loading your reviews…</Loading>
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

      <ScrollArea contentContainerStyle={styles.content}>
        {error && reviews.length === 0 && (
          <LoadError title="Couldn’t load your reviews" onRetry={() => void fetchDueReviews()} />
        )}

        {/* 今天真复习过、都做完了才是成就：暖橙色图标。一个词都没复习过的人看到「复习完了」加徽章，说的不是事实 */}
        {!error && reviews.length === 0 && (reviewed.length > 0 && later ? (
          <MessageCard title="Done for now">{`Your next review is today at ${later}.`}</MessageCard>
        ) : reviewed.length > 0 ? (
          <MessageCard icon={<Icon name="done" size={44} color={warm.icon} />} title="Reviews done for today">
            {nextReviewAt ? `Your next review is ${formatReviewTime(nextReviewAt)}.` : 'Come back tomorrow, or learn a new word now.'}
          </MessageCard>
        ) : (
          <MessageCard title="Nothing to review yet">
            {nextReviewAt
              ? `Words you learn come back here. Your next review is ${formatReviewTime(nextReviewAt)}.`
              : 'Words you learn come back here for review, just before you’d forget them.'}
          </MessageCard>
        ))}

        {/* 列表已按「最该复习」排好，只说一句为什么这样排 */}
        {reviews.length > 1 && (
          <Text style={styles.hint} {...tidyText}>The words you’re most likely to forget come first.</Text>
        )}

        {/* 每个到期的词一张卡，整张可点：词和拼音，练过几次、还剩几次。不写掌握度和逾期几天：看着泄气，也不影响要做什么 */}
        {reviews.map((review, index) => {
          const note = reviewNote(review);
          const pinyin = review.pinyin && review.pinyin !== review.word ? review.pinyin : null;
          return (
            <Pressable
              key={`${review.word_id}-${index}`}
              style={({ pressed }) => [styles.card, pressed && styles.cardPressed]}
              onPress={guard(() => startReview(review))}
              accessibilityRole="button"
              accessibilityLabel={[`Review ${review.word}`, pinyin, note].filter(Boolean).join(', ')}
            >
              <View style={styles.flex}>
                <View style={styles.wordBlock}>
                  <Text style={styles.wordText}>{review.word}</Text>
                  {pinyin ? <Text style={styles.pinyin}>{pinyin}</Text> : null}
                </View>
                <Text style={styles.meta}>{note}</Text>
              </View>
              <Icon name="forward" size={16} color={ios.tertiaryLabel} />
            </Pressable>
          );
        })}
      </ScrollArea>

      <View style={styles.footer}>
        {reviews.length > 0 ? (
          <PrimaryButton
            title={session.reviewMode ? 'Continue reviewing' : 'Start reviewing'}
            onPress={() => reviews[0] && startReview(reviews[0])}
          />
        ) : !error ? (
          <PrimaryButton
            title={partway ? `Continue ${partway.word}` : 'Learn a new word'}
            loading={refreshing}
            onPress={() => {
              if (loadedDayRef.current !== todayReviewKey()) {
                // 跨了午夜：先重取（照常加载，清掉昨天的列表），取回来还是空的再点就去学新词
                void fetchDueReviews();
                return;
              }
              if (partway) {
                leavingRef.current = true;
                updateSession(resumePosition(partway));
                router.replace(moduleRouteMap[partway.module] as any);
              } else {
                router.replace('/word-learning-entrance');
              }
            }}
          />
        ) : null}
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  pane: { paddingHorizontal: spacing.xl, paddingTop: spacing.lg },
  content: { paddingHorizontal: spacing.xl, paddingVertical: spacing.lg, gap: spacing.md },
  hint: { ...textStyle.subheadline, color: ios.secondaryLabel, paddingHorizontal: spacing.xs },
  card: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, backgroundColor: ios.surface, borderRadius: 16, paddingHorizontal: spacing.lg, paddingVertical: spacing.md },
  cardPressed: { backgroundColor: ios.fill },
  wordBlock: { flexDirection: 'row', alignItems: 'baseline', flexWrap: 'wrap', columnGap: spacing.md },
  wordText: { fontSize: 26, color: ios.label, ...hanzi },
  pinyin: { fontSize: 17, fontWeight: '500', color: pinyinColor },
  meta: { ...textStyle.subheadline, color: ios.secondaryLabel },
  footer: { paddingHorizontal: spacing.xl, paddingVertical: spacing.sm },
});
