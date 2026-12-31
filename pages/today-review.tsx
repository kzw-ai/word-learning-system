import React, { useState, useEffect, useRef } from 'react';
import { useRouter } from 'next/router';
import { Clock } from 'lucide-react';
import Calendar, { weeksTo } from '@/components/app/Calendar';
import NavBar, { NavIconButton } from '@/components/app/NavBar';
import { PageTitle, Zh } from '@/components/app/PageTitle';
import { PrimaryButton } from '@/components/app/PillButton';
import { Key, KeyHint } from '@/components/app/KeyHint';
import { LoadError, Loading } from '@/components/app/LoadState';
import Screen from '@/components/app/Screen';
import { ListRow, Panel, Section } from '@/components/app/Section';
import { DoneIcon } from '@/components/app/icons';
import { authenticatedFetch } from '@/src/lib/authClient';
import { useLearningContext } from '@/src/context/LearningContext';
import { todayReviewKey, useLearningSession, useNotStudyingPage } from '@/src/context/LearningSessionContext';
import { useAnswerKeys } from '@/src/hooks/useAnswerKeys';
import { shownDay, useForegroundRefresh, type FetchState } from '@/src/hooks/useForegroundRefresh';
import { moduleRouteMap } from '@/src/hooks/useLearningNavigation';
import { questionsLeftText, useRoundProgress } from '@/src/hooks/useRoundProgress';
import { partwayWord, resumePosition, type UnfinishedWord } from '@/src/lib/resume';
import { formatReviewTime, laterToday, reviewMillis } from '@/src/lib/reviewTime';
import { calendarDates, type StudyCalendar } from '@/src/lib/studyCalendar';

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
  /** 最近一次作答是错的 */
  missed_last_time?: boolean;
}

/** 词右边的小灰字：还要复习几次。不写拼音和意思：复习之前先看到，等于先给了答案 */
const reviewNote = ({ reviews_remaining: remaining, missed_last_time: missed }: ReviewItem) => (
  remaining === undefined ? undefined
    : remaining > 0 ? `${remaining} ${remaining === 1 ? 'review' : 'reviews'} left`
      // 次数都够了、上次却答错了，才又排回来的：不能写「Mastered」
      : missed ? 'Missed last time' : 'Mastered'
);

/** 今天学一个词，第几天回来复习：同后端的 LEARNING_PHASE_INTERVALS 和开头说明第 3 页的图。次数按自评和第一次练习定，2 到 6 次 */
const PLAN_DAYS = [1, 3, 5, 8, 11, 14];

/** 去这三页就是主动结束逐词复习（底部标签栏）；去学习页是开始复习，不算 */
const OTHER_TABS = ['/', '/learning-dashboard', '/settings'];

/**
 * 今天要复习的词。复习在 /review 做，几个词一轮（见 pages/review.tsx）；进不了混合轮的词（第一次练习还没做完、混合复习关着）
 * 由那边带着 ?word=<词号> 送回来，从这里进学习页、练习页逐词做，做完再接着下一个（学习位置里的 reviewMode）
 */
const TodayReview = () => {
  const router = useRouter();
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
  // 学到一半的词：复习完了接着学它，不另开一个新词（见 src/lib/resume.ts）
  const [currentWord, setCurrentWord] = useState<{ wordId: number; practiced: boolean } | null>(null);
  const [unfinished, setUnfinished] = useState<UnfinishedWord | null>(null);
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

  // 列表是哪天（本机日期）发的请求取到的；还没取到、重新加载中是 null
  const loadedDayRef = useRef<string | null>(null);
  const fetchStateRef = useRef<FetchState>('pending');
  const positionRef = useRef(session.wordId ?? null);
  positionRef.current = session.wordId ?? null;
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
      setError(false);
    }
    let failed = false;
    try {
      // limit 取足：前端还要再滤掉今天复习过的词，后端只给前 N 个的话，
      // 排在后面的到期词会被这批挡住、永远轮不到（词库目前约 70 个词）
      const at = positionRef.current;
      const response = await authenticatedFetch(`/api/review/user/${requestUser}/due?limit=200${at ? `&current=${at}` : ''}`);
      const result = await response.json();
      if (!current()) return;
      if (response.ok && result.success) {
        // 午夜前查、午夜后才回来：是昨天的列表（空的也不能当成今天复习完了），不用，重新取
        if (requestedDay !== todayReviewKey()) return fetchDueReviews();
        loadedDayRef.current = requestedDay;
        setReviews(result.data);
        setNextReviewAt(result.nextReviewAt ?? null);
        setCalendar(result.calendar ?? null);
        setCurrentWord(result.current ?? null);
        setUnfinished(result.unfinished ?? null);
        setLoadedFor(requestUser);
        setError(false);
      } else {
        failed = true;
      }
    } catch (err) {
      // 换了身份、又重取以后才失败的旧请求：不给现在的页面报错
      if (!current()) return;
      failed = true;
    }
    fetchStateRef.current = failed ? 'failed' : 'done';
    // 静默重取失败、显示着列表：照常用。显示的是空的就报错，不能接着说「没有要复习的」（可能又有到期的了）
    if (failed && (!quiet || shownCountRef.current === 0)) setError(true);
    setLoading(false);
    setRefreshing(false);
  };

  // 离开久了再回来、页面开着过了夜：到期列表重取
  const refreshKey = useForegroundRefresh(() => shownDay(loadedDayRef.current, fetchStateRef.current), nextReviewAt);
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

  const nothingDue = loadedFor === userId && !loading && !error && reviews.length === 0;
  const scheduled = Boolean(calendar?.upcoming.length) || dueReviews.length > 0;
  useEffect(() => {
    if (!userId || !nothingDue || !scheduled) return;
    let current = true;
    const save = (words: { wordId: number; at: number }[] | null) => {
      if (current) setSchedule(words && { userId, words });
    };
    void authenticatedFetch(`/api/analytics/user/${userId}/progress`, { cache: 'no-store' })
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
    return () => { current = false; };
    // calendar 每次重取列表都是新的：列表重取了，个数也重取
  }, [userId, nothingDue, scheduled, calendar]);

  /** 去混合复习：不给词就从到期的里挑一轮，有没做完的一轮就接着做；点了单个词只复习它 */
  const startRound = (wordId?: number) => {
    // 本机没做完的题不依赖到期列表。断网取不到列表时，也能接着做整轮或其中一个词。
    const mine = openRound !== null && (wordId === undefined || openRound.words.some(word => word.wordId === wordId));
    if (!mine && reloadIfOutdated()) return;
    void router.push(wordId === undefined ? '/review' : `/review?words=${wordId}`).catch(() => false);
  };

  /** 逐词复习这一个：从该看的那一步开始 */
  const startOneByOne = (review: ReviewItem) => {
    leavingRef.current = true;
    // reviewMode：做完这个词以后接着复习，不去看板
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
    return router.replace(route).catch(() => false);
  };

  const partway = partwayWord(session, currentWord, unfinished);
  const learnNext = () => {
    if (reloadIfOutdated()) return;
    if (!partway) {
      router.push('/word-learning-entrance');
      return;
    }
    leavingRef.current = true;
    updateSession(resumePosition(partway));
    router.push(moduleRouteMap[partway.module]).catch(() => false).then(moved => {
      if (!moved) leavingRef.current = false;
    });
  };
  // 今天晚些时候还有要复习的：只说现在没有，不说今天的都做完了（首页、看板这时写的是「Next at 8:25 PM」）
  const later = laterToday(nextReviewAt);

  // 从别处直接过来的，都只在进来的这一次，用 replace：浏览器后退不会回到这里又被带走。跳不成、列表上没有这个词就停在列表上。
  // ?word=12：/review 送回来逐词复习的词，取到列表就开始；?next=1：逐词做完一个词，接着复习（下一个能不能进混合轮由 /review 看）
  const wantedWord = router.isReady ? Number(router.query.word) || null : null;
  const wantsNext = router.isReady && router.query.next === '1';
  const autoStartRef = useRef(false);
  // 转圈时点了左上角的退出：列表这时才到也不开始复习
  const quitRef = useRef(false);
  const [autoStartOver, setAutoStartOver] = useState(false);
  const listReady = !loading && loadedFor === userId && !error;
  const starting = (wantsNext || wantedWord !== null) && !autoStartOver && !error;
  useEffect(() => {
    if (!starting || !hydrated || autoStartRef.current || (wantedWord !== null && !listReady)) return;
    autoStartRef.current = true;
    const review = dueReviews.find(item => item.word_id === wantedWord);
    const moving = wantedWord === null ? router.replace('/review').catch(() => false) : review ? startOneByOne(review) : Promise.resolve(false);
    void moving.then(moved => {
      if (moved || quitRef.current) return;
      leavingRef.current = false;
      setAutoStartOver(true);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [starting, wantedWord, listReady, hydrated]);

  const quitStarting = () => {
    quitRef.current = true;
    autoStartRef.current = true;
    leavingRef.current = false;
    void router.push('/').catch(() => false).then(moved => {
      if (moved) return;
      quitRef.current = false;
      setAutoStartOver(true);
    });
  };

  // 电脑上回车等于点主按钮
  const primaryButton = useRef<HTMLButtonElement>(null);
  const noAudio = useRef<HTMLElement>(null);
  useAnswerKeys({ optionCount: 0, onChoose: () => undefined, primary: primaryButton, audio: noAudio });

  // 主动离开即结束本轮复习，下次进来重新开始
  useEffect(() => {
    const onLeave = (url: string) => {
      if (!leavingRef.current && OTHER_TABS.includes(url.split(/[?#]/)[0])) updateSession({ reviewMode: null });
    };
    router.events.on('routeChangeStart', onLeave);
    return () => router.events.off('routeChangeStart', onLeave);
  }, [router.events, updateSession]);

  if (starting) {
    // 马上就进学习页了，和学习页一样：左上角退出，没有标签栏。标签栏和上一页的主按钮在同一处，连点的第二下会落在标签上，复习就断了
    return (
      <Screen nav={<NavBar left={<NavIconButton kind="close" label="Back to home" onClick={quitStarting} />} />}>
        <Loading>Loading your reviews…</Loading>
      </Screen>
    );
  }
  if (loading) {
    return (
      <Screen tab="review" wide nav={<div className="flat:hidden"><NavBar /></div>}>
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
  // 时间刚到、列表还没重取的那一下是 now：不说「No reviews due today」，也不说「Your next review is now」
  const nextWhen = nextTime === 'now' ? null : nextTime;
  const doneToday = reviews.length === 0 && reviewed.length > 0;
  // 最近三个要复习的日子各有几个词。今天复习过的词今天不再出现，服务器还排在今天的算明天；只写日历上看得到的日子
  const upcomingDays: { day: Date; words: number }[] = [];
  if (reviews.length === 0 && schedule?.userId === userId) {
    const days = new Map<string, { day: Date; words: number }>();
    schedule.words.forEach(({ wordId, at }) => {
      const day = at < tomorrow.getTime() && reviewed.includes(wordId) ? tomorrow : new Date(at);
      if (day <= today || weeksTo(day, today) > weeks) return;
      const key = day.toDateString();
      days.set(key, { day: days.get(key)?.day ?? day, words: (days.get(key)?.words ?? 0) + 1 });
    });
    upcomingDays.push(...Array.from(days.values()).sort((a, b) => a.day.getTime() - b.day.getTime()).slice(0, 3));
  }
  const dayName = (day: Date) => (day.toDateString() === today.toDateString() ? 'Later today'
    : day.toDateString() === tomorrow.toDateString() ? 'Tomorrow'
      : day.toLocaleDateString('en-US', { weekday: 'long', month: 'short', day: 'numeric' }));
  const comingUpPanel = (
    <Panel className="py-4">
      <div className="px-3 narrow:px-2">
        <Calendar weeks={weeks} today={today} next={comingUp} label={`Reviews coming up: ${comingUpNames.join(', ')}`} />
      </div>
      {upcomingDays.length > 0 && (
        <ul className="mt-4 -mb-2 pl-5">
          {upcomingDays.map(({ day, words }) => (
            <li key={day.toDateString()} className="min-h-[48px] pr-5 flex items-center justify-between gap-3 border-t border-ios-separator">
              <span className="text-body">{dayName(day)}</span>
              <span className="text-note tabular-nums text-ios-secondary">{words} {words === 1 ? 'word' : 'words'}</span>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );

  return (
    <Screen
      tab="review"
      wide
      nav={<div className="flat:hidden"><NavBar /></div>}
      footer={reviews.length > 0 ? (
        <>
          <PrimaryButton ref={primaryButton} onClick={() => startRound()}>{openRound ? 'Continue your review' : 'Start reviewing'}</PrimaryButton>
          <KeyHint><Key>Enter</Key> to {openRound ? 'continue' : 'start'}</KeyHint>
        </>
      ) : !error ? (
        <>
          <PrimaryButton
            ref={primaryButton}
            loading={refreshing}
            onClick={learnNext}
          >
            {partway ? <>Continue <Zh>{partway.word}</Zh></> : 'Learn a new word'}
          </PrimaryButton>
          <KeyHint><Key>Enter</Key> to {partway ? 'continue' : 'start'}</KeyHint>
        </>
      ) : undefined}
    >
      <main className="flex-1 flex flex-col">
        {error && reviews.length === 0 ? (
          <>
            <PageTitle className="mb-5 short:mb-3">Review</PageTitle>
            <LoadError title="Couldn’t load your reviews" onRetry={() => void fetchDueReviews()} />
          </>
        ) : reviews.length > 0 ? (
          <>
            <PageTitle>Review</PageTitle>
            {/* 列表已按「最该复习」排好（近期正确率低、拖得久、最近连错的在前）。不给每个词贴高中低标签：
                到期的词都要复习，标签改变不了要做的事。只说一句为什么这样排 */}
            <Panel tone="brand" className="mt-4 short:mt-3 px-6 narrow:px-5 py-6 short:py-5 flex items-center gap-4 narrow:gap-3">
              <span className={`shrink-0 leading-[0.8] font-bold tabular-nums tracking-[-0.03em] ${reviews.length > 99 ? 'text-[52px]' : 'text-[84px] short:text-[68px] narrow:text-[60px]'}`}>{reviews.length}</span>
              <p className="min-w-0">
                <span className="block text-headline narrow:text-lead">{reviews.length === 1 ? 'word is due' : 'words are due'}</span>
                {openRound ? <span className="mt-0.5 block text-note text-balance">{questionsLeftText(openRound)}</span>
                  : reviews.length > 1 && <span className="mt-0.5 block text-note text-balance">{reviews.length === 2 ? 'Hardest one first.' : 'Hardest ones first.'}</span>}
              </p>
            </Panel>
            {/* 每个到期的词一行，整行可点。不写掌握度和逾期几天：看着泄气，也不影响要做什么 */}
            <Panel className="mt-3">
              {reviews.map(review => (
                <ListRow
                  key={review.id}
                  label={<span lang="zh-CN" className="block py-1 font-zh font-medium text-[28px] narrow:text-[24px] leading-tight whitespace-nowrap"><Zh className="text-[1em]">{review.word}</Zh></span>}
                  detail={review.note && <span className="text-note">{review.note}</span>}
                  onClick={() => startRound(review.id)}
                  data-review-word={review.word}
                />
              ))}
            </Panel>
          </>
        ) : (
          <>
            {/* 今天真复习过、都做完了才是成就：暖橙色图标。一个词都没复习过的人看到「复习完了」加徽章，说的不是事实 */}
            <PageTitle
              sub={later && doneToday ? `Your next review is today at ${later}.`
                : doneToday ? (nextWhen ? `Your next review is ${nextWhen}.` : 'Come back tomorrow, or learn a new word now.')
                  : nextWhen ? `Words you learn come back here. Your next review is ${nextWhen}.`
                    : 'Words you learn come back here for review, just before you’d forget them.'}
            >
              {!doneToday ? (nextWhen && !later ? 'No reviews due today' : 'Nothing to review yet') : later ? 'Done for now' : 'Reviews done for today'}
            </PageTitle>
            {doneToday ? (
              <Panel className="mt-5 short:mt-3 px-5 py-6 short:py-5 flex items-center gap-4">
                {later ? <Clock size={40} strokeWidth={2} className="shrink-0 text-ios-secondary" aria-hidden="true" /> : <DoneIcon />}
                <p className="text-lead font-bold text-balance">{reviewed.length === 1 ? '1 word reviewed today' : `${reviewed.length} words reviewed today`}</p>
              </Panel>
            ) : comingUp.length > 0 ? <div className="mt-5 short:mt-3">{comingUpPanel}</div> : !nextTime && (
              // 还没学过词的：画出今天学一个词，之后哪几天回来
              <Panel className="mt-5 short:mt-3 px-3 narrow:px-2 py-5">
                <Calendar
                  weeks={3}
                  today={today}
                  next={PLAN_DAYS.map(day => new Date(today.getFullYear(), today.getMonth(), today.getDate() + day))}
                  label="Today, then up to six review days over the next two weeks"
                />
                <p className="mt-5 short:mt-4 px-4 narrow:px-2 text-center text-body text-balance text-ios-secondary">Learn a word today and it comes back tomorrow, then a few more times over two weeks.</p>
              </Panel>
            )}
          </>
        )}

        {comingUp.length > 0 && !error && (reviews.length > 0 || doneToday) && (
          <Section title="Coming up" className="mt-7 short:mt-5">{comingUpPanel}</Section>
        )}
      </main>
    </Screen>
  );
};

export default TodayReview;
