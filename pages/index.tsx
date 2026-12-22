import React, { useEffect, useReducer, useRef, useState } from 'react';
import { useRouter } from 'next/router';
import { BarChart2, BookText, Calendar, GraduationCap, History, ListChecks, LogOut, Trash2 } from 'lucide-react';
import Screen from '@/components/app/Screen';
import WordTile from '@/components/app/WordTile';
import { NavButton } from '@/components/app/NavBar';
import { PrimaryButton } from '@/components/app/PillButton';
import { NoticeLine } from '@/components/app/icons';
import { Card, ListRow, Section } from '@/components/app/Section';
import { fetchJson, fetchWord, saveHskLevel } from '@/src/lib/apiClient';
import { isIdentityCurrent, useLearningContext } from '@/src/context/LearningContext';
import { definitionLine } from '@/src/lib/definition';
import { isGuestId, isGuestIdPersisted } from '@/src/lib/guestIdentity';
import { getLoginItem } from '@/src/lib/loginStore';
import { reviewedToday, todayReviewKey, useLearningSession, useNotStudyingPage } from '@/src/context/LearningSessionContext';
import { shownDay, useForegroundRefresh, type FetchState, type ShownDay } from '@/src/hooks/useForegroundRefresh';
import { Onboarding, onboardingSeen } from '@/components/Onboarding';

// 首页分两版（界面同 App 的首页）：第一次来的人看到一个示例词和每个词的五步学法，选好等级就开始；
// 学过的人看到上次学的词、今天到期几个、本级学了多少，一个按钮开始。等级随时可以换。
// 不在首页取推荐的下一个词：推荐接口每调一次就记一条推荐，首页打开得多，会堆出大量没有反馈的记录

/** 每个词的学习步骤，名称同学习页顶部的步骤条 */
const STEPS = ['Chars', 'Word', 'Phrases', 'Sentences', 'Practice'];

type Level = 3 | 4;

interface HomeStats {
  /** 学过几个词；统计还没取回、只是先记下点选的等级时没有 */
  studiedWords?: number;
  hskLevel: Level;
  /** 三级、四级词各一共几个、学过几个（键是 "3"、"4"） */
  levels: Record<string, { words: number; studied: number }>;
}

/** 两个等级：词表的词数（汉办新 HSK）和给新访客看的示例词（学习页上的真实内容） */
const LEVELS: { level: Level; words: number; example: { chars: string; pinyin: string; meaning: string } }[] = [
  { level: 3, words: 300, example: { chars: '礼物', pinyin: 'lǐwù', meaning: 'gift; present' } },
  { level: 4, words: 600, example: { chars: '师傅', pinyin: 'shīfu', meaning: 'master; qualified worker' } },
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
  // 上次学的词的拼音和释义（学习位置里只存了词形）；取不到就只显示词
  const [lastWord, setLastWord] = useState<{ id: number; pinyin?: string; definition?: string } | null>(null);
  useEffect(() => {
    const id = session.wordId;
    if (!id) return;
    let cancelled = false;
    fetchWord(id)
      .then(word => ({ id, pinyin: word.pinyin, definition: definitionLine(word.definition) }))
      .catch(() => ({ id }))
      .then(word => {
        if (!cancelled) setLastWord(word);
      });
    return () => {
      cancelled = true;
    };
  }, [session.wordId]);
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
    // 网站数据被浏览器禁用时不自动弹：看没看过记不住，每次打开都会弹，还会和「Your progress may not be kept」叠在一起
    if (isNewLearner && !onboardingSeen() && isGuestIdPersisted()) {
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
  // 学过的人在统计取回来以前（或取不到时）还不知道是哪一级：两个都不选中，不先显示成四级再跳到三级。
  // 只是先记下点选的等级时 stats 里没有 studiedWords，不算取到：那次没存上的话，仍然不知道
  const levelKnown = !returning || stats?.studiedWords !== undefined || Boolean(levelSavesHere && (levelSavesHere.chosen || levelSavesHere.confirmed !== undefined));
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
    <div className="flex justify-center gap-4 text-sm text-ios-secondary">
      <button type="button" className="h-9" onClick={() => router.push('/learning-stats')}>System stats</button>
      <button type="button" className="h-9" onClick={() => router.push('/system-status')}>Diagnostics</button>
    </div>
  );

  // 学过的人显示上次学的词；第一次来的（或只知道有到期、不知道上次学到哪的）显示所选等级里的一个示例词
  const showLast = returning && Boolean(session.word);
  const lastWordInfo = lastWord && lastWord.id === session.wordId ? lastWord : null;

  const account = !userId ? null : !signedIn ? (
    <NavButton onClick={() => router.push('/login')}>Sign in</NavButton>
  ) : (
    <div className="relative">
      <NavButton
        ref={accountButtonRef}
        onClick={() => (accountMenuOpen ? closeAccountMenu(false) : setAccountMenuOpen(true))}
        aria-haspopup="menu"
        aria-expanded={accountMenuOpen}
        aria-label={accountName ? `Account: ${accountName}` : 'Account'}
      >
        Account
      </NavButton>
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
            // 点菜单外面由上面那层全屏按钮负责收起
            onKeyDown={e => {
              if (e.key === 'Escape') {
                e.preventDefault();
                closeAccountMenu(true);
              }
            }}
            onBlur={e => {
              if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget as Node)) closeAccountMenu(false);
            }}
            className="absolute right-0 top-11 z-30 w-64 bg-ios-surface rounded-2xl p-1.5 shadow-[0_8px_30px_rgba(0,0,0,0.12)]"
          >
            <div className="px-3 py-2">
              <span className="block text-sm text-ios-secondary leading-tight">Signed in as</span>
              <span className="block mt-0.5 text-base font-semibold text-ios-label leading-tight truncate">{accountName || 'your account'}</span>
            </div>
            {signOutFailed && (
              <p role="alert" className="px-3 pb-1 text-sm text-ios-label">
                Couldn’t sign out. Check your connection and try again.
              </p>
            )}
            <button
              ref={firstMenuItemRef}
              type="button"
              role="menuitem"
              onClick={handleSignOut}
              aria-busy={signingOut}
              className="w-full h-12 px-3 rounded-xl flex items-center gap-2.5 text-left text-base text-ios-label hover:bg-ios-fill focus:outline-none focus-visible:bg-ios-fill"
            >
              <LogOut size={18} className="text-ios-secondary shrink-0" aria-hidden="true" />
              {signingOut ? 'Signing out…' : 'Sign out'}
            </button>
            {/* 删除账号在登录页底部（上架要求能在应用里删号）；带上锚点直接打开确认框 */}
            <button
              type="button"
              role="menuitem"
              onClick={() => router.push('/login#delete-account')}
              // 退出请求还没回来时不让去删号：退出成功会清掉凭证，删号页拿不到登录状态
              disabled={signingOut}
              className="w-full h-12 px-3 rounded-xl flex items-center gap-2.5 text-left text-base text-ios-red hover:bg-ios-red-bg focus:outline-none focus-visible:bg-ios-red-bg disabled:opacity-50"
            >
              <Trash2 size={18} className="shrink-0" aria-hidden="true" />
              Delete account
            </button>
          </div>
        </>
      )}
    </div>
  );

  // 分段控件（同 App）：灰色底槽里白色滑块表示选中
  const levelSection = (
    <Section title="Your level" icon={GraduationCap}>
      <div role="radiogroup" aria-label="Your level" className="grid grid-cols-2 gap-[3px] p-[3px] rounded-xl desk:rounded-2xl bg-ios-fill">
        {LEVELS.map(({ level: l, words }) => (
          <button
            key={l}
            type="button"
            role="radio"
            aria-checked={l === level && levelKnown}
            onClick={() => chooseLevel(l)}
            className={`min-h-[52px] desk:min-h-[60px] laptop:min-h-[52px] rounded-[9px] desk:rounded-[13px] flex flex-col items-center justify-center text-ios-label transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-ios-tint ${l === level && levelKnown
              ? 'bg-ios-surface shadow-[0_1px_4px_rgba(0,0,0,0.08)]' : 'hover:bg-white/40'}`}
          >
            <span className={`text-base desk:text-lg leading-tight ${l === level && levelKnown ? 'font-bold' : 'font-semibold'}`}>HSK {l}</span>
            <span className="text-sm desk:text-base leading-tight font-medium text-ios-secondary">{words} words</span>
          </button>
        ))}
      </div>
    </Section>
  );

  return (
    <>
      <Screen
        nav={
          <div className="flex items-center justify-between min-h-11 pl-5 pr-4">
            {/* 网页没有桌面图标，第一次点进来的人先要知道这是什么：顶栏左边放 App 的图标和名字 */}
            <span className="flex items-center gap-2 text-[17px] font-semibold text-ios-label whitespace-nowrap">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src="/app-icon.png" alt="" width={28} height={28} className="rounded-[7px]" />
              Word Learning
            </span>
            <span className="flex items-center gap-4">
              {hydrated && <NavButton className="hidden desk:inline-flex" onClick={() => setShowOnboarding(true)}>How it works</NavButton>}
              {account}
            </span>
          </div>
        }
        footer={hydrated && (
          <>
            {/* 等级没存上时点开始会停在首页：原因写在按钮上面，不用往下滚才看得到 */}
            {levelError && <NoticeLine role="alert" className="mb-3 px-1">Couldn’t save your level. Check your connection and try again.</NoticeLine>}
            {/* key：新手引导收起时算新出现的，连点 Get started 的第二下不会接着点中它（引导盖着的时候它就在同一处） */}
            <PrimaryButton key={showOnboarding ? 'covered' : 'open'} onClick={() => handleStartLearning(!returning)}>
              {!returning
                ? 'Start my first word'
                : dueFailed
                  ? 'Go to today’s review'
                  : dueCount === null
                    ? 'Start studying'
                    : hasDue ? `Review ${dueCount} ${dueCount === 1 ? 'word' : 'words'}` : 'Learn a new word'}
            </PrimaryButton>
          </>
        )}
      >
        {hydrated && (
          <main className="flex flex-col gap-6 short:gap-4 desk:gap-7 laptop:gap-4">
            <div>
              <h1 className="text-[34px] short:text-[28px] desk:text-[42px] laptop:text-4xl font-bold leading-tight tracking-[0.01em] text-balance">
                {returning ? 'Welcome back' : `Learn the ${levelInfo.words} HSK ${level} words`}
              </h1>
              <p className="mt-2 short:mt-1 text-[17px] desk:text-xl text-ios-secondary">
                {!returning ? 'Five steps for each word.'
                  : dueFailed ? (
                    <>
                      Couldn’t check reviews. Check your connection.{' '}
                      <button type="button" onClick={() => setDueReload(n => n + 1)} className="inline-block py-2 -my-2 font-semibold text-ios-tint hover:text-ios-tint-pressed">
                        Try again
                      </button>
                    </>
                  )
                    : dueCount === null ? 'Checking what’s due…'
                      : hasDue ? 'Reviews first, then a new word.' : 'Time for a new word.'}
              </p>
            </div>

            {/* 第一次来的人先选等级，下面的示例词跟着变：放在后面的话，小屏手机上被底栏挡住，不知道能选 */}
            {!returning && levelSection}

            {/* 学过、但还不知道是哪一级：不拿默认的四级冒充 */}
            {(showLast || levelKnown) && (
              <Section title={showLast ? 'Last word' : `A word from HSK ${level}`} icon={BookText}>
                <Card className="p-4 desk:p-5 laptop:py-3 flex items-center gap-4 desk:gap-5">
                  <WordTile word={showLast ? session.word ?? '' : levelInfo.example.chars} />
                  <div className="min-w-0">
                    {!showLast || lastWordInfo?.pinyin || lastWordInfo?.definition ? (
                      <>
                        <p className="text-xl desk:text-2xl font-medium text-ios-pinyin">{showLast ? lastWordInfo?.pinyin : levelInfo.example.pinyin}</p>
                        <p className="mt-0.5 text-[15px] desk:text-[17px] leading-snug text-tidy text-ios-secondary line-clamp-2">{showLast ? lastWordInfo?.definition : levelInfo.example.meaning}</p>
                      </>
                    ) : lastWordInfo && (
                      <p className="text-[15px] desk:text-[17px] text-ios-secondary">You studied this word last time.</p>
                    )}
                  </div>
                </Card>
              </Section>
            )}

            {returning ? (
              // 学过的人：今天要复习几个、本级学了多少，点进去是复习页和看板
              <Section title="Today" icon={Calendar}>
                <Card>
                  <ListRow
                    icon={History}
                    label="Today’s review"
                    detail={dueFailed ? 'Not loaded' : dueCount === null ? undefined : hasDue ? `${dueCount} due` : 'All done'}
                    onClick={() => router.push('/today-review')}
                  />
                  <ListRow
                    icon={BarChart2}
                    label={levelKnown ? `HSK ${level} progress` : 'Your progress'}
                    detail={progress && progress.words > 0 ? `${progress.studied} / ${progress.words}` : undefined}
                    aria-label={progress && progress.words > 0 ? `HSK ${level} progress: ${progress.studied} of ${progress.words} words studied` : undefined}
                    onClick={() => router.push('/learning-dashboard')}
                  />
                </Card>
              </Section>
            ) : (
              // 第一次来：每个词按这五步学（同学习页顶部的步骤条）
              <Section title="How you learn a word" icon={ListChecks}>
                <Card className="px-3 py-4 desk:px-2 desk:py-5 laptop:py-3">
                  {/* 手机上按字长分宽度：五等分时 Sentences 和两边挤在一起 */}
                  <ol className="flex justify-between desk:grid desk:grid-cols-5">
                    {STEPS.map((step, i) => (
                      <li key={step} className="flex flex-col items-center gap-1 desk:gap-1.5">
                        <span className="w-7 h-7 desk:w-8 desk:h-8 rounded-full bg-ios-fill text-ios-secondary text-sm desk:text-base font-semibold tabular-nums inline-flex items-center justify-center" aria-hidden="true">{i + 1}</span>
                        <span className="text-sm narrow:tracking-tighter desk:text-base font-medium">{step}</span>
                      </li>
                    ))}
                  </ol>
                </Card>
              </Section>
            )}

            {returning && levelSection}

            <div className="flex justify-center desk:hidden">
              <button
                type="button"
                onClick={() => setShowOnboarding(true)}
                className="h-9 px-3 rounded-full text-[15px] desk:text-base font-semibold text-ios-tint hover:text-ios-tint-pressed focus:outline-none focus-visible:ring-2 focus-visible:ring-ios-tint"
              >
                How it works
              </button>
            </div>
            {devLinks}
          </main>
        )}
      </Screen>

      <Onboarding
        open={showOnboarding}
        onClose={() => {
          setShowOnboarding(false);
          setAutoOpened(false);
        }}
      />
    </>
  );
};

/** 身份一变（登录、退出、登录过期）就按新身份重建首页：等级选择、到期数、统计这些状态都属于旧身份 */
const Home = () => {
  const { userId } = useLearningContext();
  return <HomeBody key={userId || 'pending'} />;
};

export default Home;
