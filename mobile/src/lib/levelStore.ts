// 首页的 HSK 等级：选择、保存、服务器上确认的等级放在模块级、按身份分开。App 全用 replace，离开首页它就卸载，
// 回来是新首页；旧首页排着的保存还会接着发，存完的结果新首页也要知道（不然显示旧等级，点 Start 却按新等级出词）。
// 保存按先后排队，被后来的选择取代的不再发：服务器上留下的总是最后选的。
import { saveHskLevel } from '@/lib/apiClient';
import { getActiveAuthUserId, isAuthTransitioning } from '@/lib/authHeaders';
import { rememberChosen } from '@/lib/chosenLevel';
import type { Level } from '@/lib/types';

export type { Level };

export interface LevelState {
  /** 选了、还没存完的等级（存完、没存上都清掉） */
  chosen: Level | null;
  /** 服务器上已知的等级：存成功的，或者没有保存在路上时发出、读回来的统计 */
  confirmed: Level | null;
  /**
   * 服务器上的等级确认过了（读到有效的统计，或者存成功了）。confirmed 为空且这个为真：服务器上还没存过等级。
   * 存失败了（结果不确定，超时时服务器可能已经改了）就不算确认过，等重取
   */
  serverKnown: boolean;
  /** 最后一次选择没存上（再选时清掉） */
  failed: boolean;
  /** 没存上的是哪个等级：重取统计读到服务器其实已经是它（存上了只是响应丢了），就不再提示没存上 */
  failedChoice: Level | null;
  /** 还有保存没完成 */
  pending: boolean;
  /** 每完成一次保存（成没成）加一：统计请求发出以后它变了，读到的可能是存之前的 */
  version: number;
}

const DEFAULT_LEVEL: Level = 4;
const EMPTY: LevelState = {
  chosen: null,
  confirmed: null,
  serverKnown: false,
  failed: false,
  failedChoice: null,
  pending: false,
  version: 0,
};

const states = new Map<string, LevelState>();
const listeners = new Map<string, Set<() => void>>();
const tails = new Map<string, Promise<boolean>>();
const pendingCount = new Map<string, number>();
const latestChoice = new Map<string, number>();
let choiceSeq = 0;

export const getLevelState = (owner: string): LevelState => states.get(owner) ?? EMPTY;

/** 显示哪个等级：正在存的选择，其次服务器上的，都不知道时默认 4 */
export const shownLevel = (state: LevelState): Level => state.chosen ?? state.confirmed ?? DEFAULT_LEVEL;

/**
 * 知不知道学过的人是哪一级：正在存的选择、存成功过的、或者从服务器读到的。都没有时显示的只是默认值，
 * 界面不能把它当成选中的（学三级的人会先看到选中四级）
 */
export const levelIsKnown = (state: LevelState): boolean =>
  state.chosen !== null || state.confirmed !== null || state.serverKnown;

const update = (owner: string, patch: Partial<LevelState>) => {
  states.set(owner, { ...getLevelState(owner), ...patch });
  listeners.get(owner)?.forEach(listener => listener());
};

export const subscribeLevel = (owner: string, listener: () => void): (() => void) => {
  let set = listeners.get(owner);
  if (!set) {
    set = new Set();
    listeners.set(owner, set);
  }
  set.add(listener);
  return () => {
    set!.delete(listener);
  };
};

/**
 * 选一个等级并排队保存。返回这次保存的结果：存上了、被后来的选择取代了、身份已经不是它（不发）都算 true，
 * 没存上 false。不会抛
 */
export const chooseLevel = (
  owner: string,
  next: Level,
  save: (owner: string, level: Level) => Promise<unknown> = saveHskLevel
): Promise<boolean> => {
  const seq = ++choiceSeq;
  latestChoice.set(owner, seq);
  pendingCount.set(owner, (pendingCount.get(owner) ?? 0) + 1);
  update(owner, { chosen: next, failed: false, failedChoice: null, pending: true });
  // 存完以前关了 App、断了网，下次打开照它补存（见 startLevel.ts 的 unsavedLevel）
  rememberChosen({ userId: owner, level: next, saved: false });
  const isLatest = () => latestChoice.get(owner) === seq;
  const prev = tails.get(owner) ?? Promise.resolve(true);
  const run: Promise<boolean> = prev
    .then(async () => {
      // 轮到它时已被后来的选择取代：不发，后来的那次会发
      if (!isLatest()) return 'superseded' as const;
      // 当前身份已经不是它（换号、退回访客）：不发
      if (getActiveAuthUserId() !== owner || isAuthTransitioning()) return 'skipped' as const;
      try {
        await save(owner, next);
        return 'saved' as const;
      } catch {
        return 'failed' as const;
      }
    })
    .then(outcome => {
      const left = (pendingCount.get(owner) ?? 1) - 1;
      if (left > 0) pendingCount.set(owner, left);
      else pendingCount.delete(owner);
      if (tails.get(owner) === run) tails.delete(owner);
      const state = getLevelState(owner);
      const patch: Partial<LevelState> = { pending: left > 0 };
      if (outcome === 'saved' || outcome === 'failed') patch.version = state.version + 1;
      if (outcome === 'saved') {
        patch.confirmed = next;
        patch.serverKnown = true;
      }
      if (outcome === 'saved' && isLatest()) rememberChosen({ userId: owner, level: next, saved: true });
      if (outcome === 'failed') patch.serverKnown = false;
      if (isLatest()) {
        if (outcome !== 'superseded') patch.chosen = null;
        // 没存上：显示退回服务器上的等级（不知道时是默认），提示没存上。存的结果其实不确定（超时时服务器可能已经改了），
        // 版本号加了一，首页会重取统计，读到服务器上真正的等级
        // 提示只给还是这个身份的人看：已经换号、退回访客的，不给旧身份留着「没存上」（以后登回来会莫名看到）
        if (outcome === 'failed' && getActiveAuthUserId() === owner && !isAuthTransitioning()) {
          patch.failed = true;
          patch.failedChoice = next;
        }
      }
      update(owner, patch);
      return outcome !== 'failed';
    });
  tails.set(owner, run);
  return run;
};

/** 等 owner 的等级保存全部完成（等的时候又选了也等到队尾）。最后等到的那次没存上返回 false */
export const levelSaved = async (owner: string): Promise<boolean> => {
  for (;;) {
    const tail = tails.get(owner);
    if (!tail) return true;
    const ok = await tail;
    const now = tails.get(owner);
    if (!now || now === tail) return ok;
  }
};

/** 发统计请求前记下：读回来时据此判断能不能拿它当服务器上的等级 */
export const beginLevelRead = (owner: string) => {
  const state = getLevelState(owner);
  return { version: state.version, clean: !state.pending };
};

/**
 * 统计读回来的服务器等级（null：服务器上还没存过）。发请求时有保存在路上、或者之后完成过保存的，读到的可能是存之前的：
 * 不用（保存完成时版本号变了，首页会再取一次）。返回用上了没有
 */
export const noteServerLevel = (
  owner: string,
  read: { version: number; clean: boolean },
  level: Level | null
): boolean => {
  const state = getLevelState(owner);
  if (!read.clean || state.pending || state.version !== read.version) return false;
  const patch: Partial<LevelState> = { confirmed: level, serverKnown: true };
  // 没存上的那次其实存上了（响应丢了）：不再提示
  if (state.failed && level !== null && state.failedChoice === level) {
    patch.failed = false;
    patch.failedChoice = null;
  }
  update(owner, patch);
  return true;
};

/** 只给测试用：清掉模块状态 */
export const resetLevelStoreForTests = () => {
  states.clear();
  listeners.clear();
  tails.clear();
  pendingCount.clear();
  latestChoice.clear();
};

/** 学习者看过「没存上」的提示、又点了 Start：收起提示 */
export const acknowledgeLevelFailure = (owner: string) => {
  if (getLevelState(owner).failed) update(owner, { failed: false, failedChoice: null });
};
