// 源文件：pages/today-review.tsx（网页版）。RN 版：跳转用 router.replace。
import { router, useLocalSearchParams } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import BigCount from '@/components/BigCount';
import Calendar, { weeksTo } from '@/components/Calendar';
import Icon from '@/components/Icon';
import ListRow, { ListCard } from '@/components/ListRow';
import { LoadError, Loading } from '@/components/LoadState';
import NavBar from '@/components/NavBar';
import PageTitle from '@/components/PageTitle';
import Panel, { Section } from '@/components/Panel';
import PrimaryButton from '@/components/PrimaryButton';
import Screen from '@/components/Screen';
import TabPage from '@/components/TabPage';
import Text from '@/components/Text';
import { authenticatedFetch } from '@/lib/authClient';
import { useForegroundRefresh } from '@/hooks/useForegroundRefresh';
import { moduleRouteMap } from '@/hooks/useLearningNavigation';
import { questionsLeftText, useRoundProgress } from '@/hooks/useRoundProgress';
import { roundsOff } from '@/lib/reviewRound';
import { partwayWord, resumePosition, type UnfinishedWord } from '@/lib/resume';
import { formatReviewTime, laterToday, reviewMillis } from '@/lib/reviewTime';
import { calendarDates, type StudyCalendar } from '@/lib/studyCalendar';
import type { ReviewItem } from '@/lib/types';
import { useLearningContext } from '@/context/LearningContext';
import { todayReviewKey, useLearningSession, useNotStudyingPage } from '@/context/LearningSessionContext';
import { ios, MAX_SCALE, textStyle, tidyText, useScreenClass, warm } from '@/theme';
import { addBackListener } from '@/lib/expiredPrompt';

const MODULE_ROUTES: Record<string, string> = {
  character: '/character-learning',
  word: '/word-learning',
  collocation: '/collocation-learning',
  sentence: '/sentence-learning',
  exercise: '/exercise',
};

/** 词右边的小灰字：还要复习几次。不写拼音和意思：复习之前先看到，等于先给了答案 */
const reviewNote = ({ reviews_remaining: remaining, missed_last_time: missed }: ReviewItem) => (
  remaining === undefined ? undefined
    : remaining > 0 ? `${remaining} ${remaining === 1 ? 'review' : 'reviews'} left`
      // 次数都够了、上次却答错了，才又排回来的：不能写「Mastered」
      : missed ? 'Missed last time' : 'Mastered'
);

/** 今天学一个词，第几天回来复习：同后端的 LEARNING_PHASE_INTERVALS 和开头说明的图。次数按自评和第一次练习定，2 到 6 次 */
const PLAN_DAYS = [1, 3, 5, 8, 11, 14];

/**
 * 今天要复习的词（同网页）。复习在 /review 做，几个词一轮（见 app/review.tsx）；进不了混合轮的词（第一次练习还没做完、
 * 混合复习关着、服务器还没有这个接口）由那边带着 word=<词号> 送回来，从这里进学习页、练习页逐词做，做完再接着下一个
 * （学习位置里的 reviewMode）
 */
function TodayReview() {
  const { userId } = useLearningContext();
  const { session, hydrated, updateSession } = useLearningSession();
  // 不在学的页面：刚离开的学习页不用等交接时间，暂存的服务器位置马上按时间比较
  useNotStudyingPage();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  // 还没到期的词里最早的那个什么时候到（UTC 字符串）
  const [nextReviewAt, setNextReviewAt] = useState<string | null>(null);
  const [dueReviews, setReviews] = useState<ReviewItem[]>([]);
  // 往后四周哪些时候有要复习的，画在日历上；旧接口没有
  const [calendar, setCalendar] = useState<StudyCalendar | null>(null);
  // 每个学过的词下次什么时候复习：没有到期的词时，日历下面写哪天有几个（日历接口的时间不重复，数不出个数）
  const [schedule, setSchedule] = useState<{ userId: string; words: { wordId: number; at: number }[] } | null>(null);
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
  // 今天已经复习完的词不再列出；没做完的那一轮里剩下的排在最前（答过题的已经不在服务器的到期列表上）
  const { openRound, reviewed, stillDue } = useRoundProgress(userId, session);
  const reviews = stillDue(dueReviews.map(({ word_id: id }) => id)).map(id => {
    const started = openRound?.words.find(({ wordId }) => wordId === id);
    const item = dueReviews.find(({ word_id: wordId }) => wordId === id);
    return { id, word: started?.word ?? item?.word ?? '', note: started ? 'Started' : item && reviewNote(item) };
  });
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
        setCalendar(result.calendar ?? null);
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

  const nothingDue = loadedFor === userId && !loading && !error && reviews.length === 0;
  const scheduled = Boolean(calendar?.upcoming.length) || dueReviews.length > 0;
  useEffect(() => {
    if (!userId || !nothingDue || !scheduled) return;
    let alive = true;
    const save = (words: { wordId: number; at: number }[] | null) => {
      if (alive) setSchedule(words && { userId, words });
    };
    authenticatedFetch(`/api/analytics/user/${userId}/progress`)
      .then(response => response.json())
      .then((result: { success?: boolean; data?: { wordId: number; nextReview?: string | null }[] }) => {
        save(result.success && Array.isArray(result.data)
          ? result.data.flatMap(({ wordId, nextReview }) => {
            const at = reviewMillis(nextReview);
            return at === null ? [] : [{ wordId, at }];
          })
          : null);
      })
      // 取不到就不写个数：上次的可能已经不对了
      .catch(() => save(null));
    return () => {
      alive = false;
    };
    // calendar 每次重取列表都是新的：列表重取了，个数也重取
  }, [userId, nothingDue, scheduled, calendar]);

  /** 去混合复习：不给词就从到期的里挑一轮，有没做完的一轮就接着做；点了单个词只复习它 */
  const startRound = (wordId?: number) => {
    // 列表不是今天（或不是这个身份）取的：一直停在这页过了午夜，昨天的列表里可能有昨天复习过的词（今天的过滤不再藏它们）、
    // 也没有今天新到期的。先照常重取，学习者看到今天的列表再点
    if (loadedFor !== userId || loadedDayRef.current !== todayReviewKey()) {
      void fetchDueReviews();
      return;
    }
    // 现在做不了混合复习：直接逐词开始
    const oneByOne = !openRound && roundsOff() ? dueReviews.find(item => item.word_id === (wordId ?? reviews[0]?.id)) : undefined;
    if (oneByOne) {
      startOneByOne(oneByOne);
      return;
    }
    leavingRef.current = true;
    router.replace(wordId === undefined ? '/review' : { pathname: '/review', params: { words: String(wordId) } });
  };

  /** 逐词复习这一个：从该看的那一步开始 */
  const startOneByOne = (review: ReviewItem) => {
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
  const { short, narrow } = useScreenClass();

  // 从别处直接过来的，都只在进来的这一次；列表上没有这个词就停在列表上。
  // word=12：/review 送回来逐词复习的词，取到列表就开始；next=1：逐词做完一个词，接着复习（下一个能不能进混合轮由 /review 看）。
  // 进来时看一次就从地址里去掉：标签栏的页面地址一直留着，不去掉的话之后点「Review」标签又会自己开始
  const params = useLocalSearchParams<{ next?: string; word?: string }>();
  const [wanted] = useState(() => ({ next: params.next === '1', word: Number(params.word) || null }));
  useEffect(() => {
    if (params.next || params.word) router.setParams({ next: undefined, word: undefined });
  }, [params.next, params.word]);
  const autoStartRef = useRef(false);
  const [autoStartOver, setAutoStartOver] = useState(false);
  const listReady = !loading && loadedFor === userId && !error;
  const starting = (wanted.next || wanted.word !== null) && !autoStartOver && !error;
  useEffect(() => {
    if (!starting || !hydrated || autoStartRef.current) return;
    // 现在做不了混合复习的，等列表取到直接逐词开始下一个
    if (wanted.word === null && (openRound || !roundsOff())) {
      autoStartRef.current = true;
      leavingRef.current = true;
      router.replace('/review');
      return;
    }
    if (!listReady) return;
    // 列表刚取到就过了午夜：重取，等新的一份回来再开始
    if (loadedDayRef.current !== todayReviewKey()) {
      void fetchDueReviews();
      return;
    }
    autoStartRef.current = true;
    const review = dueReviews.find(item => item.word_id === (wanted.word ?? reviews[0]?.id));
    if (review) startOneByOne(review);
    else setAutoStartOver(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [starting, wanted, listReady, hydrated]);

  if (loading || starting) {
    return (
      <Screen nav={<NavBar />} style={styles.loading} scroll={{ scrollEnabled: false }}>
        <Loading>Loading your reviews…</Loading>
      </Screen>
    );
  }

  const today = new Date();
  const tomorrow = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1);
  // 今天复习过、答错了的词服务器排在现在，今天不再出现：下一次见到它是明天（同看板）
  const backTomorrow = dueReviews.some(item => reviewed.includes(item.word_id));
  const comingUp = [...(backTomorrow ? [tomorrow] : []), ...calendarDates(calendar).next.filter(day => day >= tomorrow)];
  const comingUpNames = Array.from(new Set(comingUp.map(day => day.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }))));
  // 有到期的词时画两周，要不要第三周看最晚的在哪；没有时画三周。最早的在三周以后，就画到看得见它为止
  const weeks = comingUp.length === 0 ? 0
    : Math.max(reviews.length > 0 ? 2 : 3, Math.min(3, weeksTo(comingUp[comingUp.length - 1], today)), weeksTo(comingUp[0], today));
  const nextTime = backTomorrow && !later ? 'tomorrow' : nextReviewAt ? formatReviewTime(nextReviewAt) : null;
  const doneToday = reviews.length === 0 && reviewed.length > 0;
  // 最近三个要复习的日子各有几个词。今天复习过的词今天不再出现，服务器还排在今天的算明天；只写日历上看得到的日子
  const upcomingDays: { day: Date; words: number }[] = [];
  if (reviews.length === 0 && schedule?.userId === userId) {
    const byDay = new Map<string, { day: Date; words: number }>();
    schedule.words.forEach(({ wordId, at }) => {
      const day = at < tomorrow.getTime() && reviewed.includes(wordId) ? tomorrow : new Date(at);
      if (day <= today || weeksTo(day, today) > weeks) return;
      const key = day.toDateString();
      byDay.set(key, { day: byDay.get(key)?.day ?? day, words: (byDay.get(key)?.words ?? 0) + 1 });
    });
    upcomingDays.push(...Array.from(byDay.values()).sort((a, b) => a.day.getTime() - b.day.getTime()).slice(0, 3));
  }
  const dayName = (day: Date) => (day.toDateString() === today.toDateString() ? 'Later today'
    : day.toDateString() === tomorrow.toDateString() ? 'Tomorrow'
      : day.toLocaleDateString('en-US', { weekday: 'long', month: 'short', day: 'numeric' }));
  const calendarPad = [styles.calendar, narrow && styles.calendarNarrow];
  const comingUpPanel = (
    <Panel style={styles.comingUp}>
      <View style={calendarPad}>
        <Calendar weeks={weeks} today={today} next={comingUp} label={`Reviews coming up: ${comingUpNames.join(', ')}`} />
      </View>
      {upcomingDays.length > 0 && (
        <View style={styles.days}>
          {upcomingDays.map(({ day, words }) => (
            <View key={day.toDateString()} style={styles.day} accessible>
              <Text style={styles.dayName}>{dayName(day)}</Text>
              <Text style={styles.dayWords}>{words} {words === 1 ? 'word' : 'words'}</Text>
            </View>
          ))}
        </View>
      )}
    </Panel>
  );

  const footer = reviews.length > 0 ? (
    <PrimaryButton title={openRound ? 'Continue your review' : 'Start reviewing'} onPress={() => startRound()} />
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
  ) : null;

  const below = { marginTop: short ? 12 : 20 };
  const dueText = reviews.length === 1 ? 'word is due' : 'words are due';
  const dueNote = openRound ? questionsLeftText(openRound) : reviews.length < 2 ? null : reviews.length === 2 ? 'Hardest one first.' : 'Hardest ones first.';
  // 三位数放不下这么大的字
  const count = reviews.length > 99 ? 52 : narrow ? 60 : short ? 68 : 84;
  // 两句话各占一行，放不下时从句号后面换行
  const comesBack = 'Words you learn come back here.';

  return (
    <Screen nav={<NavBar />} footer={footer}>
      {error && reviews.length === 0 ? (
        <>
          <PageTitle style={{ marginBottom: short ? 12 : 20 }}>Review</PageTitle>
          <LoadError title="Couldn’t load your reviews" onRetry={() => void fetchDueReviews()} />
        </>
      ) : reviews.length > 0 ? (
        <>
          <PageTitle>Review</PageTitle>
          {/* 列表已按「最该复习」排好（近期正确率低、拖得久、最近连错的在前）。不给每个词贴高中低标签：
              到期的词都要复习，标签改变不了要做的事。只说一句为什么这样排 */}
          <Panel
            tone="brand"
            style={[styles.due, short && styles.dueShort, narrow && styles.dueNarrow]}
            accessible
            accessibilityLabel={[`${reviews.length} ${dueText}.`, dueNote].filter(Boolean).join(' ')}
          >
            <BigCount size={count}>{reviews.length}</BigCount>
            <View style={styles.dueText}>
              <Text style={styles.dueTitle} maxFontSizeMultiplier={MAX_SCALE.button}>{dueText}</Text>
              {dueNote && <Text style={styles.dueNote} {...tidyText}>{dueNote}</Text>}
            </View>
          </Panel>
          {/* 每个到期的词一行，整行可点。不写掌握度和逾期几天：看着泄气，也不影响要做什么 */}
          <View style={styles.list}>
            <ListCard>
              {reviews.map(review => (
                <ListRow
                  key={review.id}
                  label={review.word}
                  labelStyle={[styles.word, narrow && styles.wordNarrow]}
                  detail={review.note}
                  accessibilityLabel={[`Review ${review.word}`, review.note].filter(Boolean).join(', ')}
                  onPress={() => startRound(review.id)}
                />
              ))}
            </ListCard>
          </View>
        </>
      ) : (
        <>
          {/* 今天真复习过、都做完了才是成就：暖橙色图标。一个词都没复习过的人看到「复习完了」加徽章，说的不是事实 */}
          <PageTitle
            sub={later && doneToday ? `Your next review is today at\u00a0${later}.`
              : doneToday ? (nextTime ? `Your next review is ${nextTime}.` : 'Come back tomorrow, or learn a\u00a0new\u00a0word\u00a0now.')
                : nextTime ? `${comesBack}\nYour next review is ${nextTime}.`
                  : 'Words you learn come back here for\u00a0review, just before you’d forget them.'}
          >
            {!doneToday ? 'Nothing to review yet' : later ? 'Done for now' : 'Reviews done for today'}
          </PageTitle>
          {doneToday ? (
            <Panel style={[styles.done, short && styles.doneShort, below]}>
              {later ? <Icon name="clock" size={40} weight="regular" color={ios.secondary} /> : <Icon name="done" size={48} color={warm.icon} />}
              <Text style={styles.doneText} {...tidyText}>{reviewed.length === 1 ? '1 word reviewed today' : `${reviewed.length} words reviewed today`}</Text>
            </Panel>
          ) : comingUp.length > 0 ? <View style={below}>{comingUpPanel}</View> : !nextTime && (
            // 还没学过词的：画出今天学一个词，之后哪几天回来
            <Panel style={[styles.plan, below]}>
              <View style={calendarPad}>
                <Calendar
                  weeks={3}
                  today={today}
                  next={PLAN_DAYS.map(day => new Date(today.getFullYear(), today.getMonth(), today.getDate() + day))}
                  label="Today, then up to six review days over the next two weeks"
                />
              </View>
              <Text style={[styles.planText, short && styles.planTextShort]} {...tidyText}>Learn a word today and it comes back tomorrow, then a few more times over two weeks.</Text>
            </Panel>
          )}
        </>
      )}

      {comingUp.length > 0 && !error && (reviews.length > 0 || doneToday) && (
        <View style={{ marginTop: short ? 20 : 28 }}>
          <Section title="Coming up">{comingUpPanel}</Section>
        </View>
      )}
    </Screen>
  );
}

export default function ReviewTab() {
  return <TabPage name="today-review"><TodayReview /></TabPage>;
}

const styles = StyleSheet.create({
  loading: { flexGrow: 1 },
  due: { marginTop: 16, paddingHorizontal: 24, paddingVertical: 24, flexDirection: 'row', alignItems: 'center', gap: 16 },
  dueShort: { marginTop: 12, paddingVertical: 20 },
  dueNarrow: { paddingHorizontal: 20, gap: 12 },
  dueText: { flex: 1, minWidth: 0 },
  dueTitle: { ...textStyle.headline, color: ios.surface },
  dueNote: { ...textStyle.note, color: ios.surface, marginTop: 2 },
  list: { marginTop: 12 },
  word: { fontSize: 28, lineHeight: 39, fontWeight: '500' },
  wordNarrow: { fontSize: 24, lineHeight: 35 },
  done: { paddingHorizontal: 20, paddingVertical: 24, flexDirection: 'row', alignItems: 'center', gap: 16 },
  doneShort: { paddingVertical: 20 },
  doneText: { ...textStyle.lead, fontWeight: '700', flexShrink: 1 },
  calendar: { paddingHorizontal: 12 },
  calendarNarrow: { paddingHorizontal: 8 },
  comingUp: { paddingVertical: 16 },
  days: { marginTop: 16, marginBottom: -8, paddingLeft: 20 },
  day: { minHeight: 48, paddingRight: 20, paddingVertical: 8, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12, borderTopWidth: 1, borderTopColor: ios.separator },
  dayName: { ...textStyle.body, flexShrink: 1 },
  dayWords: { ...textStyle.note, color: ios.secondary },
  plan: { paddingVertical: 20 },
  planText: { ...textStyle.body, color: ios.secondary, textAlign: 'center', marginTop: 20, paddingHorizontal: 28 },
  planTextShort: { marginTop: 16 },
});
