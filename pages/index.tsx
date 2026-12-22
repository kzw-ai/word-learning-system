import React, { useEffect, useReducer, useRef, useState } from 'react';
import { useRouter } from 'next/router';
import { Button } from "@/components/ui/button";
import { BookOpen, ArrowRight, BarChart2, Gauge, CalendarClock, Scale, ChevronRight, ChevronDown, Check, CircleUserRound, LogOut, Trash2 } from 'lucide-react';
import { fetchJson, saveHskLevel } from '@/src/lib/apiClient';
import { isIdentityCurrent, useLearningContext } from '@/src/context/LearningContext';
import { isGuestId } from '@/src/lib/guestIdentity';
import { getLoginItem } from '@/src/lib/loginStore';
import { reviewedToday, todayReviewKey, useLearningSession, useNotStudyingPage } from '@/src/context/LearningSessionContext';
import { shownDay, useForegroundRefresh, type FetchState, type ShownDay } from '@/src/hooks/useForegroundRefresh';
import { Onboarding, onboardingSeen } from '@/components/Onboarding';

// 首页分两版：第一次来的人看到「这是什么、好在哪」（示例词卡和三条做法），先选学三级词还是四级词；
// 学过的人直接看到「今天」：到期几个、所选等级的词学了多少，一个按钮开始。顶栏的等级按钮可以随时换。
// 不在首页取推荐的下一个词：推荐接口每调一次就记一条推荐，首页打开得多，会堆出大量没有反馈的记录

/** 示例词卡：田字格里的字（练字本的格子，学中文的人一眼认得） */
const GridCell = ({ char, small = false }: { char: string; small?: boolean }) => (
  <span className={`relative inline-flex items-center justify-center rounded-lg bg-white border border-rose-200 font-bold text-slate-900 leading-none ${
    small ? 'w-11 h-11 text-[26px]' : 'w-14 h-14 short:w-12 short:h-12 text-[34px] short:text-[30px]'}`} lang="zh-CN">
    <span className="absolute inset-x-0 top-1/2 border-t border-dashed border-rose-200" aria-hidden="true" />
    <span className="absolute inset-y-0 left-1/2 border-l border-dashed border-rose-200" aria-hidden="true" />
    <span className="relative">{char}</span>
  </span>
);

const POINTS = [
  { icon: Gauge, title: 'Starts at your level', text: 'Rate each new word first and skip what you already know.' },
  { icon: CalendarClock, title: 'Reviews before you forget', text: 'Each word comes back a few days apart, until it sticks.' },
  { icon: Scale, title: 'Tells confusable words apart', text: 'Pairs like 突然 and 忽然, with sentences to choose between.' },
];

type Level = 3 | 4;

interface HomeStats {
  /** 学过几个词；统计还没取回、只是先记下点选的等级时没有 */
  studiedWords?: number;
  hskLevel: Level;
  /** 三级、四级词各一共几个、学过几个（键是 "3"、"4"） */
  levels: Record<string, { words: number; studied: number }>;
}

/** 两个等级：词表的词数（汉办新 HSK）和首页示例词卡（学习页上的真实内容） */
const LEVELS: { level: Level; words: number; example: { chars: string; pinyin: string; meaning: string; sentence: string } }[] = [
  { level: 3, words: 300, example: { chars: '礼物', pinyin: 'lǐwù', meaning: 'gift; present', sentence: '那我的礼物呢？' } },
  { level: 4, words: 600, example: { chars: '师傅', pinyin: 'shīfu', meaning: 'master; qualified worker', sentence: '我师傅教我怎么用这个机器。' } },
];

/**
 * 等级的保存状态，按身份分开、整个页面运行期间都在（不跟着首页挂载）：离开首页再回来，新首页接着用旧首页
 * 没存完的那次保存（显示的等级、开始按钮要等的保存、存不上时的提示都一致）。
 * 同一身份的写入排成一条队：连着点 3、4、3 时几个请求可能在服务器上乱序完成，最后存下的不一定是最后点的那个。
 * 不同身份各排各的，换了身份不用等上一个身份没存完的请求
 */
type LevelSaves = {
  chain: Promise<unknown>;
  // 最后点的那次保存，存完（成功或失败）以前不为空
  latest: Promise<void> | null;
  // 最后点的、还没存完的等级：取回的统计里是旧等级，以点的为准
  chosen: Level | null;
  // 服务器上确认存着的等级：保存成功、或者读的期间没有保存成功过的统计。连点几次都失败时退回它，不退回中间那次没存上的。
  // undefined：还不知道；null：服务器上没选过（按四级）
  confirmed: Level | null | undefined;
  // 保存成功的次数：统计是在某次成功之前开始读的，就可能是存之前的旧值
  saved: number;
  // 读服务器等级（首页统计、保存失败后的重读）按开始的先后编号；readAdopted 是最近被采用的那次。
  // 更早开始的读回来晚了（旧首页的重读、慢的统计）不再盖掉更新的
  reads: number;
  readAdopted: number;
  // 正在进行的重读（保存失败后的）：又点了等级时中止它，新的保存不用干等
  stopReadBack: (() => void) | null;
  // 这一串点击之前界面上显示的等级：都失败、又还不知道服务器上是哪级时先退回它，统计取回后以统计为准
  shownBefore: Level;
  fallback: Level | null;
  // 最后点的那次每存完一次加一，lastSaved 是那次存上没有：首页渲染以后、订阅以前存完的，订阅时补上通知
  settled: number;
  lastSaved: boolean | null;
  listeners: Set<(saved: boolean) => void>;
};
const levelSaves = new Map<string, LevelSaves>();
const levelSavesFor = (userId: string): LevelSaves => {
  let saves = levelSaves.get(userId);
  if (!saves) {
    saves = {
      chain: Promise.resolve(), latest: null, chosen: null, confirmed: undefined, saved: 0, reads: 0, readAdopted: 0, stopReadBack: null,
      shownBefore: 4, fallback: null, settled: 0, lastSaved: null, listeners: new Set(),
    };
    levelSaves.set(userId, saves);
  }
  return saves;
};
const shownLevel = (saves: LevelSaves | null, fromStats: Level | null | undefined): Level => {
  if (saves?.chosen) return saves.chosen;
  if (saves && saves.confirmed !== undefined) return saves.confirmed ?? 4;
  return saves?.fallback ?? fromStats ?? 4;
};
// 保存失败后重读等级最多等这么久：重读排在保存队列里，等太久后面点的等级、开始按钮都跟着等
const READ_BACK_TIMEOUT_MS = 8_000;

// 服务器上现在存的等级（null：没选过）；取不到、被中止时 undefined
const readServerLevel = (userId: string, signal: AbortSignal): Promise<Level | null | undefined> =>
  fetchJson<{ success: boolean; data: { overallProgress: HomeStats } }>(`/api/analytics/user/${userId}/dashboard`, { cache: 'no-store', signal })
    .then(result => (result.success ? result.data.overallProgress.hskLevel ?? null : undefined))
    .catch(() => undefined);

const saveLevel = (userId: string, next: Level, shownNow: Level) => {
  const saves = levelSavesFor(userId);
  if (!saves.latest) saves.shownBefore = shownNow;
  saves.chosen = next;
  // 上一次的重读还没回来：以这次点的为准，不用等它
  saves.stopReadBack?.();
  const saving: Promise<void> = saves.chain.then(async () => {
    // 排队等的时候又点了别的等级：不用再发，以最后点的为准（慢网下连点几次不用一个个等超时）
    if (saves.latest !== saving) return;
    // 排队等的时候换了身份（本页或别的标签页）：不再拿新身份的凭证替旧身份发
    if (!isIdentityCurrent(userId)) throw new Error('identity changed');
    try {
      await saveHskLevel(userId, next);
    } catch (error) {
      // 没存上，或者不知道存没存上（超时、断网、响应在路上丢了，服务器可能已经存了）。最后点的这次就重读一遍
      // 服务器上的等级，以它为准；之后再点的排在这次后面，不会被读回的值盖掉
      if (saves.latest !== saving || !isIdentityCurrent(userId)) throw error;
      const readNo = ++saves.reads;
      const reading = new AbortController();
      const timer = setTimeout(() => reading.abort(), READ_BACK_TIMEOUT_MS);
      const stop = () => reading.abort();
      saves.stopReadBack = stop;
      const onServer = await readServerLevel(userId, reading.signal);
      clearTimeout(timer);
      if (saves.stopReadBack === stop) saves.stopReadBack = null;
      // 这次排在队里，读的期间没有别的保存；比它晚开始的读（新首页的统计）已经被采用的话以那次为准
      if (onServer !== undefined && readNo > saves.readAdopted) {
        saves.confirmed = onServer;
        saves.readAdopted = readNo;
      }
      // 这次没读到、期间也没有更新的读：不知道服务器上是哪级，按没存上算
      if (saves.readAdopted < readNo) throw error;
      if (saves.confirmed !== next) throw error;
      return;
    }
    saves.confirmed = next;
    saves.saved += 1;
  });
  saves.chain = saving.catch(() => undefined);
  saves.latest = saving;
  saving.then(() => true, () => false).then(saved => {
    // 之后又点了别的等级：以后点的为准，这次的结果不改界面
    if (saves.latest !== saving) return;
    saves.latest = null;
    saves.chosen = null;
    saves.settled += 1;
    saves.lastSaved = saved;
    if (!saved) saves.fallback = saves.shownBefore;
    saves.listeners.forEach(listener => listener(saved));
  });
};

const HomeBody = () => {
  const router = useRouter();
  const { userId, signOut } = useLearningContext();
  // 右上角：访客显示 Sign in；登录了显示账号按钮，菜单里有当前账号、登出和删除账号。
  // 登录与否和全站的学习身份同一个来源（LearningContext），不另用 useAuth：两套各自判断时，
  // 登录过期会出现首页显示 Sign in、请求却还以账号身份发出而被拒
  const signedIn = Boolean(userId) && !isGuestId(userId);
  const [accountName, setAccountName] = useState<string | null>(null);
  useEffect(() => {
    setAccountName(signedIn ? getLoginItem('username') : null);
  }, [signedIn]);
  const [accountMenuOpen, setAccountMenuOpen] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const [signOutFailed, setSignOutFailed] = useState(false);
  const accountButtonRef = useRef<HTMLButtonElement>(null);
  const firstMenuItemRef = useRef<HTMLButtonElement>(null);
  const closeAccountMenu = (restoreFocus: boolean) => {
    setAccountMenuOpen(false);
    setSignOutFailed(false);
    if (restoreFocus) accountButtonRef.current?.focus();
  };
  // 菜单打开时把焦点放进去，键盘用户可以直接选
  useEffect(() => {
    if (accountMenuOpen) firstMenuItemRef.current?.focus();
  }, [accountMenuOpen]);
  const handleSignOut = async () => {
    if (signingOut) return;
    // 开始按钮还在等等级存完：退出了就不再跳（退出请求回来以前身份还是这个账号，核对身份拦不住）
    startRef.current += 1;
    setSigningOut(true);
    setSignOutFailed(false);
    // 服务器确认退出才算退出；成功后身份换成访客，外层按 userId 重建首页，旧账号的等级、到期数都不会留下
    const ok = await signOut();
    setSigningOut(false);
    // 成功时身份一般已变，外层会换一个新的首页；但等的时候别的标签页又登录了同一个账号，
    // 身份没变、首页不重建，这里要把菜单复位，否则一直停在「Signing out…」
    if (ok) {
      setAccountMenuOpen(false);
      return;
    }
    // 等待期间菜单可能被收起（点外面、Esc）：重新打开，失败提示才看得到
    setAccountMenuOpen(true);
    setSignOutFailed(true);
  };
  const { session, hydrated, serverStateLoaded, updateSession } = useLearningSession();
  // 不在学的页面：刚离开的学习页不用等交接时间，暂存的服务器位置马上按时间比较
  useNotStudyingPage();
  // null = 加载中，加载失败按 0 处理（不阻塞主流程）
  const [dueIds, setDueIds] = useState<number[] | null>(null);
  // 到期列表是为哪个身份成功取回的（失败也会把 dueIds 置为空，不能据此判断是新用户；
  // 记身份而不是布尔，切换身份后不会沿用上一个身份的结果）
  const [dueLoadedFor, setDueLoadedFor] = useState<string | null>(null);
  const dueLoaded = Boolean(userId) && dueLoadedFor === userId;
  // 到期列表没取到（断网、服务器出错）：和「确实没有到期」分开，不能说成复习都做完了
  const [dueFailed, setDueFailed] = useState(false);
  const [dueReload, setDueReload] = useState(0);
  // 屏幕上的到期列表是哪天（本机日期）发的请求取到的；正在取时是 undefined，没取到是 null
  const dueDayRef = useRef<ShownDay>(undefined);
  // 正在重取（离开久了回来）：显示的还是上次的，点主按钮先去复习页，不按上次的「没有到期」去学新词
  const [dueStale, setDueStale] = useState(false);
  // 离开久了再回来、页面开着过了夜：到期数、本级进度重取（各看各的：一样没取到时，回来只补那一样）
  const dueRefresh = useForegroundRefresh(() => dueDayRef.current);
  const statsDayRef = useRef<string | null>(null);
  const statsStateRef = useRef<FetchState>('pending');
  const statsRefresh = useForegroundRefresh(() => shownDay(statsDayRef.current, statsStateRef.current));
  const [statsReload, setStatsReload] = useState(0);
  const [stats, setStats] = useState<HomeStats | null>(null);
  // 这一页取到了自己的统计（等级以服务器上的为准了）
  const statsLoadedHere = useRef(false);
  const levelSavesHere = userId ? levelSavesFor(userId) : null;
  // 等级：在存的以点的为准，否则是服务器上存的（没选过按四级）；还没取回时新访客页先按四级显示
  const level: Level = shownLevel(levelSavesHere, stats?.hskLevel);
  const levelInfo = LEVELS.find(l => l.level === level) ?? LEVELS[1];
  const [levelMenuOpen, setLevelMenuOpen] = useState(false);
  const [levelError, setLevelError] = useState(false);
  // 等级存完（这一页或之前的首页点的）：按存的结果重新显示，没存上就提示
  const [, levelSettled] = useReducer((n: number) => n + 1, 0);
  // 这次渲染时看到的存完次数：渲染以后、订阅以前存完的（离开首页又马上回来时可能），订阅时补上
  const seenSettled = useRef(0);
  seenSettled.current = levelSavesHere?.settled ?? 0;
  useEffect(() => {
    if (!userId) return;
    const saves = levelSavesFor(userId);
    const onSettled = (saved: boolean) => {
      // 存上了：这一页显示的就是服务器上的等级了，再点同一级不用再存
      if (saved) statsLoadedHere.current = true;
      setLevelError(!saved);
      levelSettled();
    };
    saves.listeners.add(onSettled);
    if (saves.settled !== seenSettled.current && saves.lastSaved !== null) onSettled(saves.lastSaved);
    return () => {
      saves.listeners.delete(onSettled);
    };
  }, [userId]);
  // 开始按钮要等等级存完：每次点记一个编号，等的时候开始了别的跳转（点了看板、登录）、离开了首页就作废，等完不再跳
  const startRef = useRef(0);
  useEffect(() => {
    const leave = () => {
      startRef.current += 1;
    };
    router.events.on('routeChangeStart', leave);
    return () => {
      router.events.off('routeChangeStart', leave);
      leave();
    };
  }, [router.events]);

  const chooseLevel = (next: Level) => {
    setLevelMenuOpen(false);
    if (!userId) return;
    // 点的就是显示着的等级：一般不用存（正在存的更不用）。但这一页还没取到自己的统计时，显示的可能是之前首页留下的
    // （别的设备随后可能改过）；上次没存上（提示还在）时显示的可能也不准：学习者明确点了就照存
    if (next === level && (levelSavesFor(userId).latest || (statsLoadedHere.current && !levelError))) return;
    setLevelError(false);
    // 存不上时退回服务器上确认存着的等级（期间取回的统计留着）；还不知道服务器上是哪级时让之后取回的统计来定
    saveLevel(userId, next, level);
    setStats(s => s ?? { levels: {}, hskLevel: next });
    levelSettled();
  };
  // 今天已复习过的词不算到期，与复习列表的过滤口径一致
  const reviewed = reviewedToday(session);
  const dueCount = dueIds === null ? null : dueIds.filter(id => !reviewed.includes(id)).length;

  // 新用户引导：既没看过引导、也还没有学习记录时自动弹出一次。要等服务器上的学习状态
  // 和到期列表都成功取回：老用户换设备登录时本地是空的，学习位置要从服务器取回才知道
  const [showOnboarding, setShowOnboarding] = useState(false);
  const [autoOpened, setAutoOpened] = useState(false);
  // 也要看学过几个词：在别的设备上把到期的都复习完了、这里又没有学习位置的老用户，到期列表也是空的
  const isNewLearner = serverStateLoaded && dueLoaded && !session.wordId && (dueIds?.length ?? 0) === 0 && stats?.studiedWords === 0;
  useEffect(() => {
    if (isNewLearner && !onboardingSeen()) {
      setShowOnboarding(true);
      setAutoOpened(true);
    }
  }, [isNewLearner]);
  // 自动弹出后才发现有学习记录（服务器状态稍后才合并进来）：收起，不记为看过
  useEffect(() => {
    if (autoOpened && session.wordId) {
      setShowOnboarding(false);
      setAutoOpened(false);
    }
  }, [autoOpened, session.wordId]);

  // 回到首页即结束复习：中途离开复习（浏览器返回、看板「返回主页」等）后，
  // 之后再开始的普通学习不能还带着复习模式
  useEffect(() => {
    if (hydrated && session.reviewMode) {
      updateSession({ reviewMode: null });
    }
  }, [hydrated, session.reviewMode, updateSession]);

  useEffect(() => {
    if (!userId) return;
    let cancelled = false;
    setDueFailed(false);
    // 列表算哪天的按发请求这一刻：午夜前查、午夜后才回来的空列表是昨天的
    const requestedDay = todayReviewKey();
    if (dueDayRef.current === requestedDay) {
      // 今天取到过，静默重取：先照常显示上次的
      setDueStale(true);
    } else {
      // 重试、或者屏幕上的是昨天取的：回到「加载中」。上次失败留下的空列表会被当成没有到期，等待期间显示「All reviews done」
      dueDayRef.current = undefined;
      setDueIds(null);
      // 取回来以前不知道有没有到期的：不能按「没有到期」当成新用户弹引导
      setDueLoadedFor(null);
    }
    fetchJson<{ success: boolean; data: { word_id: number }[] }>(`/api/review/user/${userId}/due?limit=200`)
      .then(result => {
        if (cancelled) return;
        const ok = result.success && Array.isArray(result.data);
        // 午夜前查、午夜后才回来：是昨天的列表，不用，重新取
        if (ok && requestedDay !== todayReviewKey()) {
          dueDayRef.current = undefined;
          setDueReload(n => n + 1);
          return;
        }
        dueDayRef.current = ok ? requestedDay : null;
        setDueStale(false);
        setDueIds(ok ? result.data.map(r => r.word_id) : []);
        setDueLoadedFor(ok ? userId : null);
        setDueFailed(!ok);
      })
      .catch(() => {
        if (cancelled) return;
        dueDayRef.current = null;
        setDueStale(false);
        setDueIds([]);
        setDueLoadedFor(null);
        setDueFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [userId, dueReload, dueRefresh]);

  useEffect(() => {
    if (!userId) return;
    let cancelled = false;
    const saves = levelSavesFor(userId);
    const savedBefore = saves.saved;
    const requestedDay = todayReviewKey();
    statsStateRef.current = 'pending';
    // 屏幕上的是昨天的：照常显示（学过几个词是累计的），但不再算作「有昨天的数要换」，这次又没取到时不会每分钟重试
    if (statsDayRef.current !== requestedDay) statsDayRef.current = null;
    const readNo = ++saves.reads;
    // 等级和进度（只读统计，取不到就不显示进度卡，等级按四级）
    fetchJson<{ success: boolean; data: { overallProgress: HomeStats } }>(`/api/analytics/user/${userId}/dashboard`)
      .then(result => {
        if (cancelled) return;
        statsStateRef.current = result.success ? 'done' : 'failed';
        if (result.success) statsDayRef.current = requestedDay;
        // 午夜前查、午夜后才回来：先用着，再取今天的
        if (result.success && requestedDay !== todayReviewKey()) setStatsReload(n => n + 1);
        if (result.success) {
          const loaded = result.data.overallProgress;
          // 读的期间没有保存成功过：这就是服务器上的等级（别的设备改过的也以它为准；没存上的保存不改服务器）。
          // 还在存的那次之后成功了会再更新确认值。读的期间有保存成功，这份统计可能是存之前读的，不用
          if (saves.saved === savedBefore && readNo > saves.readAdopted) {
            saves.confirmed = loaded.hskLevel ?? null;
            saves.readAdopted = readNo;
          }
          statsLoadedHere.current = true;
          setStats(loaded);
        }
      })
      .catch(() => {
        if (!cancelled) statsStateRef.current = 'failed';
      });
    return () => {
      cancelled = true;
    };
  }, [userId, statsRefresh, statsReload]);

  // 学过的人：本机或服务器上有学习位置、有到期复习、或学过词。认出来以后不再变回去：过夜重取、重取失败时到期列表会先清空，
  // 只靠它认出来的人（换了设备、统计又没取到）会闪回新用户页。换身份时整个首页重建，从头判断
  const returningRef = useRef(false);
  if (session.wordId || (dueIds?.length ?? 0) > 0 || (stats?.studiedWords ?? 0) > 0) returningRef.current = true;
  const returning = returningRef.current;
  const progress = stats?.levels?.[String(level)];

  // 主入口的智能路由：有到期复习先复习（记忆曲线优先），否则直接学新词
  const hasDue = (dueCount ?? 0) > 0;
  // firstWord：新用户页的「Start my first word」。到期列表还没回来或没取到时也直接去自评页（自评页会再查一遍，
  // 有到期的先提示复习），不送去复习页看「复习都做完了」
  const handleStartLearning = async (firstWord = false) => {
    // 等到最后选的那个等级存完：等的时候又换了等级，接着等新的那次（推荐接口按服务器上的等级出词）
    const start = ++startRef.current;
    // 之前的首页点的、还没存完的也要等
    const saves = userId ? levelSavesFor(userId) : null;
    for (let waiting = saves?.latest; waiting; waiting = saves?.latest) {
      try {
        await waiting;
      } catch {
        // 最后选的这次没存上：留在首页，提示已经显示出来。之后又点了别的等级就接着等那一次
        if (saves?.latest === waiting || !saves?.latest) return;
        continue;
      }
      if (saves?.latest === waiting || !saves?.latest) break;
    }
    // 等的时候开始了别的跳转、离开了首页，或者换了身份（别的标签页换了号）：不再跳
    if (startRef.current !== start || !isIdentityCurrent(userId)) return;
    // 没取到（或还在取）到期列表时先去复习页：那里会重新取，有到期的先复习，没有再学新词。
    // 还在取的时候不能按「没有到期」直接去学新词，那会跳过到期的复习。正在重取的、昨天取的（页面开着过了午夜）也一样
    const reviewFirst = firstWord ? hasDue
      : hasDue || dueFailed || dueCount === null || dueStale || dueDayRef.current !== todayReviewKey();
    router.push(reviewFirst ? '/today-review' : '/word-learning-entrance');
  };

  const devLinks = process.env.NODE_ENV !== 'production' && (
    // 全站统计和端口探测，面向开发者，不展示给学习者
    <div className="flex gap-2">
      <Button variant="ghost" onClick={() => router.push('/learning-stats')} className="flex-1 h-9 rounded-xl text-sm font-semibold text-slate-600 hover:bg-white/60">
        <BarChart2 size={16} className="mr-1.5" /> System stats
      </Button>
      <Button variant="ghost" onClick={() => router.push('/system-status')} className="flex-1 h-9 rounded-xl text-sm font-semibold text-slate-600 hover:bg-white/60">
        Diagnostics
      </Button>
    </div>
  );

  const howItWorks = (
    <button
      type="button"
      onClick={() => setShowOnboarding(true)}
      className="h-9 px-2 text-sm font-semibold text-indigo-700 hover:text-indigo-900 rounded-lg"
    >
      How it works
    </button>
  );

  return (
    <div className="flex items-center justify-center min-h-[100dvh] bg-gray-50">
      <div className="w-full max-w-[430px] h-[100dvh] overflow-hidden modern-gradient-bg relative">
        {/* 放得下时上下居中，放不下时整页可以滚（小屏上不能把头尾裁掉） */}
        <div className="h-full overflow-y-auto relative z-10">
        <div className="min-h-full pt-[calc(env(safe-area-inset-top)+1rem)] pb-[calc(env(safe-area-inset-bottom)+1rem)] px-5 flex flex-col">
          {/* 顶栏：应用名和级别，右边登录 */}
          <header className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <div className="w-9 h-9 bg-gradient-to-tr from-indigo-500 to-violet-600 rounded-xl flex items-center justify-center shadow-sm shadow-indigo-200">
                <BookOpen className="text-white" size={18} />
              </div>
              <span className="text-base font-extrabold text-slate-900 tracking-tight">Word Learning</span>
              {hydrated && returning && stats && (
                <div className="relative">
                  <button
                    type="button"
                    onClick={() => setLevelMenuOpen(open => !open)}
                    aria-haspopup="menu"
                    aria-expanded={levelMenuOpen}
                    aria-label={`Level: HSK ${level}. Change level`}
                    className="h-9 pl-2.5 pr-1.5 inline-flex items-center gap-0.5 text-sm font-bold text-indigo-700 bg-indigo-50 border border-indigo-100 rounded-full hover:bg-indigo-100"
                  >
                    HSK {level} <ChevronDown size={16} aria-hidden="true" />
                  </button>
                  {levelMenuOpen && (
                    <>
                      {/* 点菜单外面收起 */}
                      <button type="button" aria-label="Close" tabIndex={-1} className="fixed inset-0 z-20 cursor-default" onClick={() => setLevelMenuOpen(false)} />
                      <div role="menu" aria-label="Level" className="absolute left-1/2 -translate-x-1/2 top-11 z-30 w-56 glass-card rounded-2xl p-1.5 shadow-lg shadow-indigo-900/10">
                        {LEVELS.map(({ level: l }) => {
                          const p = stats.levels?.[String(l)];
                          return (
                            <button
                              key={l}
                              type="button"
                              role="menuitemradio"
                              aria-checked={l === level}
                              onClick={() => chooseLevel(l)}
                              className={`w-full h-12 px-3 rounded-xl flex items-center justify-between text-left ${l === level ? 'bg-indigo-50' : 'hover:bg-slate-50'}`}
                            >
                              <span>
                                <span className="block text-sm font-bold text-slate-900 leading-tight">HSK {l} words</span>
                                {p && p.words > 0 && (
                                  <span className="block text-sm text-slate-600 leading-tight tabular-nums">{p.studied} / {p.words} studied</span>
                                )}
                              </span>
                              {l === level && <Check size={18} className="text-indigo-600 shrink-0" aria-hidden="true" />}
                            </button>
                          );
                        })}
                      </div>
                    </>
                  )}
                </div>
              )}
            </div>
            {!userId ? null : signedIn ? (
              <div className="relative">
                <button
                  ref={accountButtonRef}
                  type="button"
                  onClick={() => (accountMenuOpen ? closeAccountMenu(false) : setAccountMenuOpen(true))}
                  aria-haspopup="menu"
                  aria-expanded={accountMenuOpen}
                  aria-label={accountName ? `Account: ${accountName}` : 'Account'}
                  className="w-9 h-9 inline-flex items-center justify-center rounded-xl text-slate-600 hover:text-slate-800 hover:bg-white/60"
                >
                  <CircleUserRound size={22} aria-hidden="true" />
                </button>
                {accountMenuOpen && (
                  <>
                    {/* 点菜单外面收起 */}
                    <button type="button" aria-label="Close" tabIndex={-1} className="fixed inset-0 z-20 cursor-default" onClick={() => closeAccountMenu(false)} />
                    <div
                      role="menu"
                      aria-label="Account"
                      // Esc 收起并把焦点还给账号按钮；Tab 移出菜单也收起，不留一个展开的菜单在背后。
                      // 焦点去向为空时不收：Safari 和 Mac 上的 Firefox 点按钮不给按钮焦点，按下时
                      // 焦点先落到页面上（relatedTarget 为空），这时收起菜单，点击就落空了。
                      // 点菜单外面由下面那层全屏按钮负责收起
                      onKeyDown={e => {
                        if (e.key === 'Escape') {
                          e.preventDefault();
                          closeAccountMenu(true);
                        }
                      }}
                      onBlur={e => {
                        if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget as Node)) closeAccountMenu(false);
                      }}
                      className="absolute right-0 top-11 z-30 w-60 glass-card rounded-2xl p-1.5 shadow-lg shadow-indigo-900/10"
                    >
                      <div className="px-3 py-2">
                        <span className="block text-sm text-slate-600 leading-tight">Signed in as</span>
                        <span className="block text-sm font-bold text-slate-900 leading-tight truncate">{accountName || 'your account'}</span>
                      </div>
                      {signOutFailed && (
                        <p role="alert" className="px-3 pb-1 text-sm text-slate-700">
                          Couldn’t sign out. Check your connection and try again.
                        </p>
                      )}
                      <button
                        ref={firstMenuItemRef}
                        type="button"
                        role="menuitem"
                        onClick={handleSignOut}
                        aria-busy={signingOut}
                        className="w-full h-12 px-3 rounded-xl flex items-center gap-2 text-left text-sm font-semibold text-slate-700 hover:bg-slate-50"
                      >
                        <LogOut size={18} className="text-slate-500 shrink-0" aria-hidden="true" />
                        {signingOut ? 'Signing out…' : 'Sign out'}
                      </button>
                      {/* 删除账号在登录页底部（上架要求能在应用里删号）；带上锚点直接打开确认框 */}
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => router.push('/login#delete-account')}
                        // 退出请求还没回来时不让去删号：退出成功会清掉凭证，删号页拿不到登录状态
                        disabled={signingOut}
                        className="w-full h-12 px-3 rounded-xl flex items-center gap-2 text-left text-sm font-semibold text-rose-700 hover:bg-rose-50 disabled:opacity-50"
                      >
                        <Trash2 size={18} className="shrink-0" aria-hidden="true" />
                        Delete account
                      </button>
                    </div>
                  </>
                )}
              </div>
            ) : (
              <Button
                variant="ghost"
                onClick={() => router.push('/login')}
                className="h-9 px-3 rounded-xl text-sm font-semibold text-slate-600 hover:text-slate-800 hover:bg-white/60"
              >
                Sign in
              </Button>
            )}
          </header>

          {!hydrated ? null : returning ? (
            // 学过的人：今天要做什么、学到哪了
            // 从上往下排：内容不多，居中会在大屏上方空出一大块
            <main className="flex-1 flex flex-col gap-4 pt-8 short:pt-5 pb-6">
              <h1 className="text-2xl font-extrabold text-slate-900 tracking-tight px-1">Welcome back</h1>
              {levelError && (
                <p className="text-sm text-rose-700 px-1" role="alert">Couldn&apos;t change your level. Check your connection and try again.</p>
              )}

              <section className="glass-panel rounded-3xl p-5 short:p-4" aria-label="Today">
                <div className="flex items-start justify-between gap-3">
                <div>
                <p className="text-sm font-semibold text-indigo-700">Today</p>
                <p className="mt-1 text-xl font-bold text-slate-900">
                  {dueFailed
                    ? 'Couldn’t check reviews'
                    : dueCount === null
                      ? 'Planning today…'
                      : hasDue
                        ? `${dueCount} ${dueCount === 1 ? 'word' : 'words'} to review`
                        : 'All reviews done'}
                </p>
                {dueFailed ? (
                  <p className="text-sm text-slate-600">
                    Check your connection.{' '}
                    <button type="button" onClick={() => setDueReload(n => n + 1)} className="inline-block py-2 font-semibold text-indigo-700 underline underline-offset-2">
                      Try again
                    </button>
                  </p>
                ) : (
                  <p className="text-sm text-slate-600">
                    {dueCount === null
                      ? 'Checking what’s due…'
                      : hasDue ? 'Reviews first, then a new word.' : 'Time for a new word.'}
                  </p>
                )}
                </div>
                {/* 上次学的词：两个字以内放在田字格里，更长的词格子太宽、挤窄左边的文字，直接显示 */}
                {session.word && (
                  <div className="shrink-0 text-center" aria-label={`Last word: ${session.word}`}>
                    {Array.from(session.word).length <= 2 ? (
                      <span className="flex gap-1">
                        {Array.from(session.word).map((ch, i) => <GridCell key={i} char={ch} small />)}
                      </span>
                    ) : (
                      <span className="block text-2xl font-bold text-slate-900 leading-[44px]" lang="zh-CN">{session.word}</span>
                    )}
                    <span className="block mt-1 text-sm text-slate-500">Last word</span>
                  </div>
                )}
                </div>
                <button
                  onClick={() => handleStartLearning()}
                  className="mt-4 w-full h-12 rounded-2xl bg-gradient-to-r from-indigo-600 to-violet-600 text-white text-base font-bold shadow-md shadow-indigo-500/20 active:scale-[0.99] transition-transform flex items-center justify-center gap-2"
                >
                  {dueFailed
                    ? 'Open today’s reviews'
                    : dueCount === null
                      ? 'Start studying'
                      : hasDue ? `Review ${dueCount} ${dueCount === 1 ? 'word' : 'words'}` : 'Learn a new word'}
                  <ArrowRight size={18} />
                </button>
              </section>

              {progress && progress.words > 0 && (
                <button
                  onClick={() => router.push('/learning-dashboard')}
                  className="glass-card rounded-2xl px-4 py-3.5 text-left"
                  aria-label={`HSK ${level} words: ${progress.studied} of ${progress.words} studied. Open my progress`}
                >
                  <span className="flex items-baseline justify-between">
                    <span className="text-sm font-semibold text-slate-700">HSK {level} words</span>
                    <span className="text-sm font-bold text-slate-900 tabular-nums">
                      {progress.studied}<span className="font-medium text-slate-500"> / {progress.words}</span>
                    </span>
                  </span>
                  <span className="mt-2 block h-2 rounded-full bg-slate-200 overflow-hidden">
                    <span
                      className="block h-full rounded-full bg-gradient-to-r from-indigo-500 to-violet-500"
                      style={{ width: `${progress.studied > 0 ? Math.max(2, Math.round((progress.studied / progress.words) * 100)) : 0}%` }}
                    />
                  </span>
                  <span className="mt-2 flex items-center justify-end text-sm font-semibold text-indigo-700">
                    My progress <ChevronRight size={16} />
                  </span>
                </button>
              )}

              <div className="flex justify-center">{howItWorks}</div>
              {devLinks}
            </main>
          ) : (
            // 第一次来：是什么、怎么学，一个按钮开始
            <main className="flex-1 flex flex-col justify-center gap-5 short:gap-3.5 py-6 short:py-4">
              <div className="px-1">
                <h1 className="text-[28px] short:text-2xl font-extrabold text-slate-900 leading-tight tracking-tight" style={{ textWrap: 'balance' }}>
                  Learn the {levelInfo.words} HSK {level} words
                </h1>
                <p className="mt-1.5 text-base short:text-sm text-slate-600">
                  Characters, the word, its phrases and sentences, then practice.
                </p>
              </div>

              {/* 示例词卡：学习页上的真实内容（三级「礼物」、四级「师傅」） */}
              <section className="glass-panel rounded-3xl p-4 flex items-center gap-4" aria-label="Example word">
                <span className="flex gap-1 shrink-0">
                  {Array.from(levelInfo.example.chars).map((ch, i) => <GridCell key={i} char={ch} />)}
                </span>
                <span className="min-w-0">
                  <span className="block text-lg font-bold text-indigo-700 leading-tight">{levelInfo.example.pinyin}</span>
                  <span className="block text-sm text-slate-600">{levelInfo.example.meaning}</span>
                  <span className="block mt-1 text-sm text-slate-800 truncate" lang="zh-CN">{levelInfo.example.sentence}</span>
                </span>
              </section>

              <ul className="space-y-3 short:space-y-1.5">
                {POINTS.map(({ icon: Icon, title, text }) => (
                  // 矮屏上不显示说明，只剩标题一行：图标和标题垂直居中
                  <li key={title} className="flex items-start short:items-center gap-3 px-1">
                    <span className="w-9 h-9 shrink-0 rounded-xl bg-indigo-50 border border-indigo-100 text-indigo-600 flex items-center justify-center">
                      <Icon size={18} />
                    </span>
                    <span>
                      <span className="block text-base short:text-sm font-semibold text-slate-900 leading-snug">{title}</span>
                      <span className="block text-sm text-slate-600 leading-snug short:hidden">{text}</span>
                    </span>
                  </li>
                ))}
              </ul>

              <div className="space-y-2 short:space-y-1.5">
                {/* 选等级：有人要学三级，有人要学四级。之后在顶栏随时可以换 */}
                <div role="radiogroup" aria-label="Your level" className="grid grid-cols-2 gap-2">
                  {LEVELS.map(({ level: l, words }) => (
                    <button
                      key={l}
                      type="button"
                      role="radio"
                      aria-checked={l === level}
                      onClick={() => chooseLevel(l)}
                      className={`h-12 short:h-11 rounded-2xl border text-center transition-colors ${l === level
                        ? 'bg-indigo-50 border-indigo-500 ring-1 ring-indigo-500/20 text-indigo-800'
                        : 'bg-white border-slate-200 text-slate-700 hover:border-indigo-300'}`}
                    >
                      <span className="text-base font-bold">HSK {l}</span>
                      <span className="text-sm font-medium"> · {words} words</span>
                    </button>
                  ))}
                </div>
                {levelError && (
                  <p className="text-sm text-rose-700 text-center" role="alert">Couldn&apos;t save your level. Check your connection and try again.</p>
                )}
                <button
                  onClick={() => handleStartLearning(true)}
                  className="w-full h-12 rounded-2xl bg-gradient-to-r from-indigo-600 to-violet-600 text-white text-base font-bold shadow-md shadow-indigo-500/20 active:scale-[0.99] transition-transform flex items-center justify-center gap-2"
                >
                  Start my first word <ArrowRight size={18} />
                </button>
                <div className="flex justify-center">{howItWorks}</div>
              </div>
              {devLinks}
            </main>
          )}
        </div>
        </div>

        <Onboarding
          open={showOnboarding}
          onClose={() => {
            setShowOnboarding(false);
            setAutoOpened(false);
          }}
        />

        {/* Decorative floating blur circles */}
        <div className="absolute -top-20 -right-20 w-48 h-48 bg-purple-300 rounded-full mix-blend-multiply filter blur-3xl opacity-30 pointer-events-none"></div>
        <div className="absolute top-40 -left-20 w-48 h-48 bg-indigo-300 rounded-full mix-blend-multiply filter blur-3xl opacity-30 pointer-events-none"></div>
      </div>
    </div>
  );
};

/** 身份一变（登录、退出、登录过期）就按新身份重建首页：等级选择、到期数、统计这些状态都属于旧身份 */
const Home = () => {
  const { userId } = useLearningContext();
  return <HomeBody key={userId || 'pending'} />;
};

export default Home;
