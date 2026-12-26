import { useEffect, useReducer, useRef, useState } from 'react';
import { fetchJson, saveHskLevel } from '@/src/lib/apiClient';
import { isIdentityCurrent } from '@/src/context/LearningContext';
import { todayReviewKey } from '@/src/context/LearningSessionContext';
import { shownDay, useForegroundRefresh, type FetchState } from '@/src/hooks/useForegroundRefresh';

/**
 * 学几级的词，和这一级学了多少。首页（第一次来的人选等级、按等级显示进度）和设置页（随时换）共用：
 * 在设置页换了等级马上回首页，首页接着用没存完的那次保存。
 */

export type Level = 1 | 2 | 3 | 4;

/** 分段控件的四项。四个并排，每个里面再放一行词数的话小屏上放不下：词数写在控件下面，见 levelNote */
export const LEVEL_OPTIONS: { value: Level; label: string }[] = [
  { value: 1, label: 'HSK 1' },
  { value: 2, label: 'HSK 2' },
  { value: 3, label: 'HSK 3' },
  { value: 4, label: 'HSK 4' },
];

/** 各级用的是哪一版词表：一、二级按 2025 年的新大纲（HSK 3.0），三、四级还是 2.0 的 */
export const LEVEL_LISTS: Record<Level, string> = { 1: 'HSK\u00a03.0 list', 2: 'HSK\u00a03.0 list', 3: 'HSK\u00a02.0 list', 4: 'HSK\u00a02.0 list' };

/** 选中的那一级有多少新词（词库里数的）、出自哪一版词表（新旧两版词表不同，备考的人要知道）。还没取到时空着，取不到就只写词表 */
export const levelNote = (level: Level, stats: LevelStats | null, failed = false): string => {
  const words = stats?.levels[String(level)]?.words;
  return words ? `${words} new words from the ${LEVEL_LISTS[level]}` : failed ? `Words from the ${LEVEL_LISTS[level]}` : '\u00a0';
};

export const LEVEL_NOT_SAVED = 'Couldn’t save your level. Check your connection and try again.';

export interface LevelStats {
  /** 学过几个词；统计还没取回、只是先记下点选的等级时没有 */
  studiedWords?: number;
  hskLevel: Level;
  /** 各级的词一共几个、学过几个（键是 "1" 到 "4"） */
  levels: Record<string, { words: number; studied: number }>;
  /** 一、二级学完、没有新词了才有 */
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
  fetchJson<Dashboard>(`/api/analytics/user/${userId}/dashboard`, { cache: 'no-store', signal })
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

/** 一、二级学完了，换到下一级：看板、自评页用（首页有 useHskLevel）。存上了返回 true；没存上 failed 为真，要提示 */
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
  // 等级：在存的以点的为准，否则是服务器上存的（没选过按四级）；还没取回时先按四级
  const level = shownLevel(savesHere, stats?.hskLevel);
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
    // （别的设备随后可能改过）；上次没存上（提示还在）时显示的可能也不准：学习者明确点了就照存
    if (next === level && (levelSavesFor(userId).latest || (statsLoadedHere.current && !levelError))) return;
    setLevelError(false);
    // 存不上时退回服务器上确认存着的等级（期间取回的统计留着）；还不知道服务器上是哪级时让之后取回的统计来定
    saveLevel(userId, next, level);
    setStats(s => s ?? { levels: {}, hskLevel: next });
    levelSettled();
  };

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
    fetchJson<Dashboard>(`/api/analytics/user/${userId}/dashboard`)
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
            saves.confirmed = loaded.hskLevel ?? null;
            saves.readAdopted = readNo;
          }
          statsLoadedHere.current = true;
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

  return { level, levelKnown, levelError, chooseLevel, stats, statsFailed, reloadStats: () => setStatsReload(n => n + 1) };
};
