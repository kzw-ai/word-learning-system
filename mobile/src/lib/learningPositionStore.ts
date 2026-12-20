// 学习位置的本机存储（RN 版独有；网页版的在 src/context/LearningSessionContext.tsx 里，读写 localStorage 是同步的）：
// 本机位置的镜像，和还没得到服务器确认的保存（关掉 App、断网时没传上的，下次打开接着发）。
// 读写都排在一条链上按顺序做：AsyncStorage 是异步的，退出、删号、注册换访客时清掉的，不会被排在前面、还没写完的
// 写回去；轮到一次写入时先核对这个身份还是当前生效的身份（已经在切换的不写：清理排在它前面）。每次操作有时限，过了时限
// 原来那次不再写（见 queued）
import { getActiveAuthUserId, isAuthTransitioning } from './authHeaders';
import type { LearningStateData, SaveOrigin } from './apiClient';
import { getLocalWithRetry, readLocalOrThrow, removeLocalWithRetry, setLocal, setLocalWithRetry } from './storage';
import { withTimeout } from './withTimeout';

const sessionKey = (userId: string) => `learningSession:${userId}`;
const unsyncedKey = (userId: string) => `learningStateUnsynced:${userId}`;

/** 学习位置里同步到服务器的那几项 */
export type PositionFields = Pick<LearningStateData, 'wordId' | 'word' | 'module' | 'vksLevel' | 'recommendationId'>;

/** 一次还没得到服务器确认的保存（本机存的那部分）。重传原样再发，谁先谁后由服务器判 */
export interface StoredSave {
  state: PositionFields;
  /** 记下它时本机学习位置的时间：打开时据此认出本机位置是不是停在它上面 */
  localUpdated: string | null;
  origin: SaveOrigin;
}

/** 再久的不发了（服务器也只认 30 天以内的「多久以前」） */
export const UNSYNCED_MAX_AGE_MS = 30 * 24 * 3600 * 1000;
// 每次打开 App 是一个来源，每个来源只留最新的一次；断网好多天、反复打开时也不无限攒下去
const MAX_SOURCES = 20;

// 一次存储操作最多等这么久：原生存储卡住不回来时按出错处理，后面排着的读写、退出时的清理不能跟着一直等
const STORAGE_OP_TIMEOUT_MS = 8_000;

let chain: Promise<unknown> = Promise.resolve();
// 超时放行以后，原来那次操作可能还在等存储、过一阵才接着往下做：它写之前要看 alive()，过了时限就不写了。
// 不然它会在排在后面的操作（新的保存、退出时的清理）之后才写，把它们盖掉
const queued = <T>(task: (alive: () => boolean) => Promise<T>): Promise<T> => {
  const run = () => {
    let live = true;
    return withTimeout(task(() => live), STORAGE_OP_TIMEOUT_MS, 'Local storage did not answer', () => { live = false; });
  };
  const next = chain.then(run, run);
  chain = next.catch(() => undefined);
  return next;
};

const isCurrent = (userId: string) => !isAuthTransitioning() && getActiveAuthUserId() === userId;

const isSafeInt = (value: unknown): value is number => Number.isSafeInteger(value);

const parseSave = (raw: unknown): StoredSave | null => {
  if (!raw || typeof raw !== 'object') return null;
  const { state, localUpdated, origin } = raw as Record<string, any>;
  if (!origin || typeof origin.recordedAt !== 'number' || typeof origin.clientId !== 'string' || !isSafeInt(origin.seq)) return null;
  if (origin.baseVersion !== undefined && !isSafeInt(origin.baseVersion)) return null;
  if (origin.actionAt !== undefined && !isSafeInt(origin.actionAt)) return null;
  if (!state || typeof state !== 'object') return null;
  return {
    state: {
      wordId: typeof state.wordId === 'number' ? state.wordId : null,
      word: typeof state.word === 'string' ? state.word : null,
      module: typeof state.module === 'string' ? state.module : null,
      vksLevel: typeof state.vksLevel === 'string' ? state.vksLevel : null,
      recommendationId: typeof state.recommendationId === 'number' ? state.recommendationId : null,
    },
    localUpdated: typeof localUpdated === 'string' ? localUpdated : null,
    origin: {
      recordedAt: origin.recordedAt, clientId: origin.clientId, seq: origin.seq,
      ...(origin.baseVersion !== undefined ? { baseVersion: origin.baseVersion } : {}),
      ...(origin.actionAt !== undefined ? { actionAt: origin.actionAt } : {}),
    },
  };
};

/**
 * 读出这个身份存着的没确认的保存：读不懂的、超过期限的丢掉，每个来源只留最新的一次，按记下的先后排。
 * 存储读不出时抛出（不当作没有：读改写时当作空的写回去，会把原有的冲掉）；内容坏了的当作没有
 */
const readUnsynced = async (userId: string): Promise<StoredSave[]> => {
  const raw = await readLocalOrThrow(unsyncedKey(userId));
  let list: unknown;
  try {
    list = JSON.parse(raw || '[]');
  } catch {
    list = [];
  }
  const latest = new Map<string, StoredSave>();
  for (const item of Array.isArray(list) ? list : []) {
    const save = parseSave(item);
    if (!save || Date.now() - save.origin.recordedAt > UNSYNCED_MAX_AGE_MS) continue;
    const earlier = latest.get(save.origin.clientId);
    if (!earlier || earlier.origin.seq < save.origin.seq) latest.set(save.origin.clientId, save);
  }
  return Array.from(latest.values()).sort((a, b) => a.origin.recordedAt - b.origin.recordedAt).slice(-MAX_SOURCES);
};

// 偶发写错先重试：没写进去的话，关掉 App 时这次保存就没了（还没传上）；已确认的也删不掉
const writeUnsynced = async (userId: string, saves: StoredSave[], alive: () => boolean) => {
  const ok = saves.length > 0
    ? await setLocalWithRetry(unsyncedKey(userId), JSON.stringify(saves), alive)
    : await removeLocalWithRetry(unsyncedKey(userId), alive);
  if (ok === false) console.warn('Failed to keep the learning positions waiting for upload');
};

/** 本机位置的镜像：读 */
export const readLocalSession = (userId: string): Promise<string | null> =>
  queued(() => getLocalWithRetry(sessionKey(userId)));

/** 本机位置的镜像：写（这个身份已经不是当前身份、正在切换时不写：那边可能刚清掉它） */
export const writeLocalSession = (userId: string, json: string): Promise<void> =>
  queued(async alive => {
    if (alive() && isCurrent(userId)) await setLocal(sessionKey(userId), json);
  });

/** 记下一次保存：取代同一来源更早的那次（记下时就存，防抖还没到点就关掉 App，下次打开也能接着发）。
 * replaces：被这次取代的另一个来源的那次（打开时认领的上次那次），在同一次写入里删掉：分两次的话，删了旧的、新的还没写进去时
 * 关掉 App，两份都没了。读不出原有的就不写（这次只留在内存里照常发），不冲掉原有的 */
export const keepUnsynced = (userId: string, save: StoredSave, replaces?: { clientId: string; seq: number }): Promise<void> =>
  queued(async alive => {
    if (!isCurrent(userId)) return;
    const saves = (await readUnsynced(userId)).filter(item => item.origin.clientId !== save.origin.clientId &&
      !(replaces && item.origin.clientId === replaces.clientId && item.origin.seq === replaces.seq));
    // 读的期间开始了换号（普通登录不清这个身份的记录）：这次照样存上，之后回到这个身份还能接着发。读之前就已经在
    // 切换的才不写（退出、删号时，清理排在它前面，写了就把清掉的又写回来）
    if (!alive()) return;
    await writeUnsynced(userId, [...saves, save].slice(-MAX_SOURCES), alive);
  });

/** 这次保存了结了（服务器确认了，或再发也没用）：只删它自己（同一来源、同一顺序号） */
export const dropUnsynced = (userId: string, clientId: string, seq: number): Promise<void> =>
  queued(async alive => {
    const saves = await readUnsynced(userId);
    const rest = saves.filter(item => item.origin.clientId !== clientId || item.origin.seq !== seq);
    if (alive() && rest.length !== saves.length) await writeUnsynced(userId, rest, alive);
  });

/** 第一次发出时补上了操作时刻：改写它自己（同一来源、同一顺序号；已经被确认删掉的不再写回来） */
export const setUnsyncedActionAt = (userId: string, clientId: string, seq: number, actionAt: number): Promise<void> =>
  queued(async alive => {
    if (!isCurrent(userId)) return;
    const saves = await readUnsynced(userId);
    const index = saves.findIndex(item => item.origin.clientId === clientId && item.origin.seq === seq);
    if (!alive() || index < 0 || saves[index].origin.actionAt !== undefined) return;
    saves[index] = { ...saves[index], origin: { ...saves[index].origin, actionAt } };
    await writeUnsynced(userId, saves, alive);
  });

/** 打开时读出这个身份留下的、还没确认的保存。读不出时为 null（留在存储里，回前台时再读，见 LearningSessionContext） */
export const loadUnsynced = (userId: string): Promise<StoredSave[] | null> =>
  queued(() => readUnsynced(userId).catch(() => null));

/**
 * 清掉这个身份在本机的学习位置：位置镜像和没传上的保存（注册并库、退出、永久删号时）。偶发删不掉先重试：
 * 留下的话，再登这个账号会恢复本该清掉的位置，或把清掉前的位置又传上去。返回是否都删掉了
 */
export const clearLocalPosition = (userId: string): Promise<boolean> =>
  queued(async alive => {
    // 先删没传上的保存（留下的话，再登这个账号会把清掉前的位置又传上去），再删位置镜像（留下的只是本机显示，取到的服务器
    // 位置版本更新就换掉）
    const unsynced = await removeLocalWithRetry(unsyncedKey(userId), alive);
    // 前一步卡过了时限：后面的操作已经放行了，这里不再接着删（可能删掉之后新记下的）
    if (!alive()) return false;
    const session = await removeLocalWithRetry(sessionKey(userId), alive);
    return session !== false && unsynced !== false;
  }).catch(() => false);
