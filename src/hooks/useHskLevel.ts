import { useEffect, useReducer, useRef, useState } from 'react';
import { fetchJson, saveHskLevel } from '@/src/lib/apiClient';
import { isIdentityCurrent } from '@/src/context/LearningContext';
import { todayReviewKey } from '@/src/context/LearningSessionContext';
import { shownDay, useForegroundRefresh, type FetchState } from '@/src/hooks/useForegroundRefresh';
import { isGuestId, safeGetItem, safeSetItem } from '@/src/lib/guestIdentity';
import { isLevel, LEVELS, MAX_LEVEL, offeredLevels, type Level, type LevelCounts } from '@/src/lib/levels';

/**
 * 学几级的词，和这一级学了多少。首页（第一次来的人选等级、按等级显示进度）和设置页（随时换）共用：
 * 在设置页换了等级马上回首页，首页接着用没存完的那次保存。
 */

export type { Level };

/** 看板接口：说清这个前端认得几级，不说的不会告诉它「接着去五级」 */
const dashboardOf = (userId: string) => `/api/analytics/user/${userId}/dashboard?maxLevel=${MAX_LEVEL}`;

// 统计回来前沿用上次的按钮，避免要点的时候挪位置。两级独立部署，不能用「有六级」推断「有五级」。
const upperKey = (level: Level) => `learningSystem.hasLevel${level}`;
const levelsToOffer = (userId: string, stats: LevelStats | null, level: Level | null): Level[] => {
  // 首帧（身份还没读出来）和服务器生成的页面一致
  if (!userId) return offeredLevels(undefined);
  if (stats?.studiedWords !== undefined) return offeredLevels(stats.levels, level);
  return LEVELS.filter(n => n <= 4 || n === level || safeGetItem(upperKey(n)) === '1');
};

/**
 * 选中的那一级有多少新词（词库里数的）、出自哪一版词表（各级都按 2025 年的新大纲），备考的人要知道。
 * 不写 HSK 3.0：紧跟在「HSK 1」下面，会看成三级。还没取到时空着，取不到就只写词表。
 * 五、六级以后要收费，另起一行说明现在免费，以后收费不突然
 */
export const levelNote = (level: Level, stats: LevelStats | null, failed = false, named = false): string => {
  const words = stats?.levels[String(level)]?.words;
  const list = 'new\u00a0HSK\u00a0(2025)';
  // 六个等级在窄屏上只剩数字：设置页写明是 HSK 几。放在最前面、写短，大字号折行也不会以「·」开头
  const early = level >= 5 ? '\nEarly access: free for now' : '';
  if (named && words) return `HSK\u00a0${level}\u00a0(2025) ·\u00a0${words}\u00a0words${early}`;
  return words ? `${words}\u00a0words · ${list}${early}` : failed ? list.replace(/^./, first => first.toUpperCase()) : '\u00a0';
};

export const LEVEL_NOT_SAVED = 'Couldn’t save your level. Check your connection and try again.';

export interface LevelStats {
  /** 学过几个词；统计还没取回、只是先记下点选的等级时没有 */
  studiedWords?: number;
  hskLevel: Level;
  /** 服务器上选过等级。没选过的 hskLevel 也是 4；旧版后端没有这一项 */
  levelChosen?: boolean;
  /** 各级的词一共几个、学过几个（键是 "1" 到 "6"；五级起只列有词的等级） */
  levels: LevelCounts;
  /** 这一级学完、没有新词了，上面还有没学完的一级才有 */
  finishedLevel?: FinishedLevel;
}

/** 学完了的那一级、它有几个词，和接着去哪一级 */
export interface FinishedLevel {
  level: Level;
  words: number;
  next: Level;
}

/** 学完一级说的话：标题和按钮，首页、看板、自评页都一样 */
export const finishedTitle = ({ level, words }: FinishedLevel): string => `You’ve learned all ${words} HSK\u00a0${level} words`;
export const startLevel = ({ next }: FinishedLevel): string => `Start HSK\u00a0${next}`;

type Dashboard = { success: boolean; data: { overallProgress: LevelStats } };

/**
 * 这个浏览器上最后选的等级，和它存上服务器没有。新访客从一级学起是由网页存上去的（见 useStartLevel），服务器上没选过的按四级算：
 * 断网没存上、没存完就关了页面，下次打开要照它补存，不然零基础的人学的是四级的词。
 * 本机存储写不进去时只在这次打开期间记住
 */
export interface ChosenLevel {
  userId: string;
  level: Level;
  saved: boolean;
}
const CHOSEN_KEY = 'learningSystem.chosenLevel';
let chosenInMemory: ChosenLevel | null = null;

export const rememberChosen = (chosen: ChosenLevel) => {
  const value = JSON.stringify(chosen);
  safeSetItem(CHOSEN_KEY, value);
  chosenInMemory = safeGetItem(CHOSEN_KEY) === value ? null : chosen;
};

export const chosenLevel = (): ChosenLevel | null => {
  if (chosenInMemory) return chosenInMemory;
  try {
    const chosen = JSON.parse(safeGetItem(CHOSEN_KEY) ?? 'null') as ChosenLevel | null;
    return chosen && isLevel(chosen.level) && typeof chosen.userId === 'string' ? chosen : null;
  } catch {
    return null;
  }
};

/** 服务器上存着的等级；null：没选过 */
const levelOnServer = ({ hskLevel, levelChosen }: LevelStats): Level | null => (levelChosen === false ? null : hskLevel ?? null);

/**
 * 选过、服务器上却不是它的等级，要补存。只管一个词都没学过的人：学过的人以服务器上的为准，不拿本机以前的选择去改。
 * 访客只在这个浏览器里，存过的也对一遍：注册以后等级并进了账号、访客名下清空了，退出登录时不变回四级。
 * 账号存过的不管：可能在别的设备上改过。还是访客时选的、登录的账号没选过，由首页照它存（见 useStartLevel）
 */
const unsavedLevel = (userId: string, stats: LevelStats | null): Level | null => {
  const chosen = chosenLevel();
  if (!userId || chosen?.userId !== userId || stats?.studiedWords !== 0 || (chosen.saved && !isGuestId(userId))) return null;
  // 词库里没有五级的词了（换回了旧的词库）：存不上，不再试
  if (offeredLevels(stats.levels).indexOf(chosen.level) < 0) return null;
  const { confirmed } = levelSavesFor(userId);
  return chosen.level === (confirmed === undefined ? levelOnServer(stats) : confirmed) ? null : chosen.level;
};

/**
 * 等级的保存状态，按身份分开、整个应用运行期间都在（不跟着页面挂载）：离开再回来，新页面接着用旧页面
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
  // 读服务器等级（页面取的统计、保存失败后的重读）按开始的先后编号；readAdopted 是最近被采用的那次。
  // 更早开始的读回来晚了（旧页面的重读、慢的统计）不再盖掉更新的
  reads: number;
  readAdopted: number;
  // 正在进行的重读（保存失败后的）：又点了等级时中止它，新的保存不用干等
  stopReadBack: (() => void) | null;
  // 这一串点击之前界面上显示的等级：都失败、又还不知道服务器上是哪级时先退回它，统计取回后以统计为准
  shownBefore: Level;
  fallback: Level | null;
  // 最后点的那次每存完一次加一，lastSaved 是那次存上没有：页面渲染以后、订阅以前存完的，订阅时补上通知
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
  fetchJson<Dashboard>(dashboardOf(userId), { cache: 'no-store', signal })
    .then(result => (result.success ? levelOnServer(result.data.overallProgress) : undefined))
    .catch(() => undefined);

const saveLevel = (userId: string, next: Level, shownNow: Level) => {
  const saves = levelSavesFor(userId);
  if (!saves.latest) saves.shownBefore = shownNow;
  saves.chosen = next;
  rememberChosen({ userId, level: next, saved: false });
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
      // 这次排在队里，读的期间没有别的保存；比它晚开始的读（新页面的统计）已经被采用的话以那次为准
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
    if (!saved) return;
    // 这次存得慢，等的时候另一个标签页又选了别的，可能被这次盖掉了：以后选的为准，照它再存一遍
    const chosen = chosenLevel();
    if (chosen?.userId === userId && chosen.level !== next) saveLevel(userId, chosen.level, next);
    else rememberChosen({ userId, level: next, saved: true });
  });
};

/**
 * 等到最后选的那个等级存完：等的时候又换了等级，接着等新的那次（推荐接口按服务器上的等级出词）。之前的页面点的、还没存完的也要等。
 * 最后选的这次没存上时返回 false
 */
export const levelSaved = async (userId: string): Promise<boolean> => {
  const saves = userId ? levelSavesFor(userId) : null;
  for (let waiting = saves?.latest; waiting; waiting = saves?.latest) {
    try {
      await waiting;
    } catch {
      // 之后又点了别的等级就接着等那一次
      if (saves?.latest === waiting || !saves?.latest) return false;
      continue;
    }
    if (saves?.latest === waiting || !saves?.latest) break;
  }
  return true;
};

/** 这一级学完了，换到下一级：看板、自评页用（首页有 useHskLevel）。存上了返回 true；没存上 failed 为真，要提示 */
export const useLevelUp = (userId: string) => {
  const [state, setState] = useState<'idle' | 'saving' | 'failed'>('idle');
  const levelUp = async ({ level, next }: FinishedLevel): Promise<boolean> => {
    setState('saving');
    saveLevel(userId, next, level);
    const saved = await levelSaved(userId);
    setState(saved ? 'idle' : 'failed');
    return saved;
  };
  return { levelUp, saving: state === 'saving', failed: state === 'failed' };
};

/** onSaved：等级存上了（这一页或之前的页面点的）。学到一半的词、推荐按等级算，要重取的页面用 */
export const useHskLevel = (userId: string, onSaved?: () => void) => {
  // 离开久了再回来、页面开着过了夜：重取
  const statsDayRef = useRef<string | null>(null);
  const statsStateRef = useRef<FetchState>('pending');
  const statsRefresh = useForegroundRefresh(() => shownDay(statsDayRef.current, statsStateRef.current));
  const [statsReload, setStatsReload] = useState(0);
  const [stats, setStats] = useState<LevelStats | null>(null);
  const [statsFailed, setStatsFailed] = useState(false);
  // 这一页取到了自己的统计（等级以服务器上的为准了）
  const statsLoadedHere = useRef(false);
  const savesHere = userId ? levelSavesFor(userId) : null;
  // 选过、还没存上的（以前那次断了网、没存完就关了页面）：照它显示，下面补存
  const unsaved = unsavedLevel(userId, stats);
  // 等级：在存的以点的为准，否则是服务器上存的（没选过按四级）；还没取回时先按这台设备上选过的，也没有就按四级
  const chosenHere = stats ? null : chosenLevel();
  const level = savesHere?.chosen ?? unsaved ?? shownLevel(savesHere, stats?.hskLevel ?? (chosenHere?.userId === userId ? chosenHere.level : undefined));
  // 知道是哪一级了。只是先记下点选的等级时 stats 里没有 studiedWords，不算取到：那次没存上的话，仍然不知道
  const levelKnown = stats?.studiedWords !== undefined || Boolean(savesHere && (savesHere.chosen || savesHere.confirmed !== undefined));
  const [levelError, setLevelError] = useState(false);
  const onSavedRef = useRef(onSaved);
  onSavedRef.current = onSaved;
  // 等级存完（这一页或之前的页面点的）：按存的结果重新显示，没存上就提示
  const [, levelSettled] = useReducer((n: number) => n + 1, 0);
  // 这次渲染时看到的存完次数：渲染以后、订阅以前存完的（离开又马上回来时可能），订阅时补上
  const seenSettled = useRef(0);
  seenSettled.current = savesHere?.settled ?? 0;
  useEffect(() => {
    if (!userId) return;
    const saves = levelSavesFor(userId);
    const onSettled = (saved: boolean) => {
      // 存上了：这一页显示的就是服务器上的等级了，再点同一级不用再存
      if (saved) {
        statsLoadedHere.current = true;
        onSavedRef.current?.();
      }
      setLevelError(!saved);
      levelSettled();
    };
    saves.listeners.add(onSettled);
    if (saves.settled !== seenSettled.current && saves.lastSaved !== null) onSettled(saves.lastSaved);
    return () => {
      saves.listeners.delete(onSettled);
    };
  }, [userId]);

  const chooseLevel = (next: Level) => {
    if (!userId) return;
    // 点的就是显示着的等级：一般不用存（正在存的更不用）。但这一页还没取到自己的统计时，显示的可能是之前的页面留下的
    // （别的设备随后可能改过）；上次没存上（提示还在）时显示的可能也不准；没选过的显示的也是四级：学习者明确点了就照存
    if (next === level && (levelSavesFor(userId).latest || (statsLoadedHere.current && !levelError && levelSavesFor(userId).confirmed === next))) {
      // 不用存，但他确实选了这一级：记下来，新访客不再按没选过的算（见 useStartLevel）
      if (!levelSavesFor(userId).latest) rememberChosen({ userId, level: next, saved: true });
      levelSettled();
      return;
    }
    setLevelError(false);
    // 存不上时退回服务器上确认存着的等级（期间取回的统计留着）；还不知道服务器上是哪级时让之后取回的统计来定
    saveLevel(userId, next, level);
    setStats(s => s ?? { levels: {}, hskLevel: next });
    levelSettled();
  };

  // 统计取回来、知道是没学过词的人了：补存一次。又没存上就等下次打开、重取，或者学习者点开始
  useEffect(() => {
    if (stats && unsaved && !levelSavesFor(userId).latest) saveLevel(userId, unsaved, stats.hskLevel);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userId, stats]);

  useEffect(() => {
    if (!userId) return;
    let cancelled = false;
    const saves = levelSavesFor(userId);
    const savedBefore = saves.saved;
    const requestedDay = todayReviewKey();
    statsStateRef.current = 'pending';
    setStatsFailed(false);
    // 屏幕上的是昨天的：照常显示（学过几个词是累计的），但不再算作「有昨天的数要换」，这次又没取到时不会每分钟重试
    if (statsDayRef.current !== requestedDay) statsDayRef.current = null;
    const readNo = ++saves.reads;
    fetchJson<Dashboard>(dashboardOf(userId))
      .then(result => {
        if (cancelled) return;
        statsStateRef.current = result.success ? 'done' : 'failed';
        setStatsFailed(!result.success);
        if (result.success) statsDayRef.current = requestedDay;
        // 午夜前查、午夜后才回来：先用着，再取今天的
        if (result.success && requestedDay !== todayReviewKey()) setStatsReload(n => n + 1);
        if (result.success) {
          const loaded = result.data.overallProgress;
          // 读的期间没有保存成功过：这就是服务器上的等级（别的设备改过的也以它为准；没存上的保存不改服务器）。
          // 还在存的那次之后成功了会再更新确认值。读的期间有保存成功，这份统计可能是存之前读的，不用
          if (saves.saved === savedBefore && readNo > saves.readAdopted) {
            saves.confirmed = levelOnServer(loaded);
            saves.readAdopted = readNo;
            // 存到服务器上了，只是回复没收到（关了页面、断了网）：不用再补
            const chosen = chosenLevel();
            if (!saves.latest && chosen?.userId === userId && chosen.level === saves.confirmed) rememberChosen({ ...chosen, saved: true });
          }
          statsLoadedHere.current = true;
          const offered = offeredLevels(loaded.levels);
          for (const n of LEVELS) if (n > 4) safeSetItem(upperKey(n), offered.includes(n) ? '1' : '0');
          setStats(loaded);
        }
      })
      .catch(() => {
        if (cancelled) return;
        statsStateRef.current = 'failed';
        setStatsFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [userId, statsRefresh, statsReload]);

  return { level, levels: levelsToOffer(userId, stats, levelKnown ? level : null), levelKnown, levelError, levelUnsaved: unsaved !== null, chooseLevel, stats, statsFailed, reloadStats: () => setStatsReload(n => n + 1) };
};
