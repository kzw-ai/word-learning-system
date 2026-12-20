// 没存上的作答写进本机存储（按身份分开），存上了再删：App 被系统回收、被划掉时不丢。
// 练习页在运行中照旧按顺序重传（exercise.tsx 的 failedRecordsRef）；这里管的是 App 重新打开以后，
// 上次没传上的由 AnswerOutboxFlusher 补传。补传时先重放建会话（服务器对同一会话号幂等），再发作答
// （服务器按会话里的 attemptId 去重，发重了不会多记一条）。
import AsyncStorage from '@react-native-async-storage/async-storage';
import { getAuthEpoch, getActiveAuthUserId, isAuthTransitioning } from '@/lib/authHeaders';
import { authenticatedFetch } from '@/lib/authClient';
import { withStorageRetry } from '@/lib/storage';

export interface OutboxItem {
  attemptId: string;
  owner: string;
  /** 建这节会话的请求体（/api/learning/session/start） */
  sessionStart: Record<string, unknown>;
  /** 这次作答的请求体（/api/learning/exercise/record） */
  record: Record<string, unknown>;
  savedAt: number;
}

const PREFIX = 'answerOutbox:';
const keyFor = (owner: string) => `${PREFIX}${owner}`;
// 放太久的不再补传（会话早已结束，补上也不影响什么）
const MAX_AGE_MS = 30 * 24 * 3600 * 1000;
// 条数上限，免得存储无限变大。满了就不再记新的（addToOutbox 返回 false，练习页照常直接发），
// 不挤掉最早的：最早的没传上的往往是一道题的第一次作答，挤掉它、留下后面的，补传时第二次就成了第一次
const MAX_ITEMS = 500;

// 同一身份的读-改-写排队：练习页连着交几道题时不能互相覆盖。只包住读写本机存储那一小段，
// 补传的网络请求不占着它（不然慢网补传时，新作答连写进本机都要排在后面）
const chains = new Map<string, Promise<unknown>>();
const queued = <T>(owner: string, task: () => Promise<T>): Promise<T> => {
  const prev = chains.get(owner) ?? Promise.resolve();
  const next = prev.then(task, task);
  chains.set(owner, next.catch(() => undefined));
  return next;
};

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** 补传要用到的字段都在、互相对得上：缺了的发不出去，留在队列里会挡住后面的 */
const isValidItem = (owner: string, item: unknown): item is OutboxItem =>
  isObject(item)
  && typeof item.attemptId === 'string'
  && item.owner === owner
  && isObject(item.sessionStart)
  && typeof item.sessionStart.sessionId === 'string'
  && isObject(item.record)
  && item.record.attemptId === item.attemptId
  && item.record.sessionId === item.sessionStart.sessionId
  && typeof item.record.questionId === 'string'
  && typeof item.savedAt === 'number';

/**
 * 放太久的不再补传：按整节会话算（这一节最近一条记下的也超过 30 天才扔），不单扔一节里早的那几条。
 * 单扔的话，一道题第一次答错的扔了、第二次答对的留着，补传后第二次就成了第一次
 */
const dropExpired = (items: OutboxItem[]): OutboxItem[] => {
  const newest = new Map<string, number>();
  for (const item of items) {
    const key = String(item.sessionStart.sessionId);
    newest.set(key, Math.max(newest.get(key) ?? 0, item.savedAt));
  }
  return items.filter(item => Date.now() - (newest.get(String(item.sessionStart.sessionId)) ?? 0) < MAX_AGE_MS);
};

const write = (owner: string, items: OutboxItem[]) =>
  items.length
    ? AsyncStorage.setItem(keyFor(owner), JSON.stringify(items))
    : AsyncStorage.removeItem(keyFor(owner));

/**
 * 读出队列（只在 queued 里调）。读不出来（存储出错）时抛出：不能当成空队列，否则接着写就把原来的全盖掉了。
 * 内容坏了（解析不了，或者有缺字段的项）：原文另存一份留着，主键改成只剩好的；另存不上就抛出，原文不动
 */
const read = async (owner: string): Promise<OutboxItem[]> => {
  const raw = await AsyncStorage.getItem(keyFor(owner)); // 出错就抛给调用方
  if (!raw) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    parsed = undefined;
  }
  const items = Array.isArray(parsed) ? parsed : [];
  const valid = items.filter((item): item is OutboxItem => isValidItem(owner, item));
  if (Array.isArray(parsed) && valid.length === parsed.length) return valid;
  await AsyncStorage.setItem(`${keyFor(owner)}:corrupt:${Date.now()}`, raw);
  // 主键也改掉：不然每次读都再另存一份
  await write(owner, valid);
  return valid;
};

// 服务器对某次作答的最终答复（页面重传和后台补传共用）：后台补传存上了，练习页那边超时没收到响应的同一条
// 再发时直接按存上了算，不用联网，也不会把已经删掉的再记回队列
export type RecordOutcome = 'saved' | 'rejected';
const settled = new Map<string, RecordOutcome>();
const MAX_SETTLED = 2000;
const settledKey = (owner: string, attemptId: string) => `${owner}\n${attemptId}`;

export const noteRecordOutcome = (owner: string, attemptId: string, outcome: RecordOutcome) => {
  const key = settledKey(owner, attemptId);
  // 已经存上的不被后到的拒收改掉（页面和后台各发了一次）
  if (settled.get(key) === 'saved') return;
  settled.delete(key);
  settled.set(key, outcome);
  if (settled.size > MAX_SETTLED) {
    const oldest = settled.keys().next().value;
    if (oldest !== undefined) settled.delete(oldest);
  }
};

export const recordOutcome = (owner: string, attemptId: string): RecordOutcome | undefined =>
  settled.get(settledKey(owner, attemptId));

/** 发之前先记下（同一个 attemptId 只记一次，重传不重复记）。返回是否记上了（满了、存储出错都是没记上） */
// 记进本机队列以后通知（补传组件据此安排一次延迟补传：做题时才断网、离开练习页以后也能自己补上）
const addedListeners = new Set<(owner: string) => void>();

export const onOutboxAdded = (listener: (owner: string) => void): (() => void) => {
  addedListeners.add(listener);
  return () => {
    addedListeners.delete(listener);
  };
};

export const addToOutbox = async (item: OutboxItem): Promise<boolean> => {
  // 存储偶发读写出错先重试（共 3 次）：一次出错这条就只在内存里，页面一关就丢了。队列满了不是出错，直接返回
  const added = await withStorageRetry(() =>
    queued(item.owner, async () => {
      const items = await read(item.owner);
      if (items.some(existing => existing.attemptId === item.attemptId)) return true;
      if (items.length >= MAX_ITEMS) return false;
      await write(item.owner, [...items, item]);
      return true;
    })
  ).catch(() => false);
  if (added) {
    addedListeners.forEach(listener => {
      try {
        listener(item.owner);
      } catch {
        // 通知出错不影响记下
      }
    });
  }
  return added;
};

/** 存上了（或服务器明确拒收、重传也没用）：删掉 */
export const removeFromOutbox = (owner: string, attemptId: string): Promise<void> =>
  queued(owner, async () => {
    const items = await read(owner);
    const rest = items.filter(item => item.attemptId !== attemptId);
    if (rest.length !== items.length) await write(owner, rest);
  }).catch(() => undefined);

/**
 * 是后端自己给的拒收：响应体是后端的 JSON（success 为 false），状态码和错误码对得上这个接口会给的拒收——
 * 建会话（start）只有 403 PERMISSION_DENIED（会话、身份不是你的）；交作答（record）有 403 PERMISSION_DENIED、
 * 404 SESSION_NOT_FOUND、400 字段校验错误（带 error 说明）。别的一律不算：网关、CDN 防护页、部署期间的错误页
 * 也会回 403、404、405、413 之类（多是 HTML，也可能是别的 JSON），那不是后端看过这条作答后拒收的，
 * 服务恢复后还能传：按暂时失败留着，不删
 */
export const isAppRejection = (status: number, body: unknown, endpoint: 'start' | 'record') => {
  if (typeof body !== 'object' || body === null) return false;
  const { success, code, error } = body as { success?: unknown; code?: unknown; error?: unknown };
  if (success !== false) return false;
  if (status === 403) return code === 'PERMISSION_DENIED';
  if (endpoint === 'start') return false;
  if (status === 404) return code === 'SESSION_NOT_FOUND';
  // 后端的字段校验错误没有 code：带 code 的 400 不是它给的（网关之类）
  return status === 400 && typeof error === 'string' && code === undefined;
};

/** done：队列补空了；stopped：有传不上的（断网、出错、身份变了），停下了；unreadable：本机存储读不出来 */
export type FlushResult = 'done' | 'stopped' | 'unreadable';

// 同一身份同时只补传一轮（启动、回前台、注册前都会叫）
const flushing = new Map<string, Promise<FlushResult>>();

// 补传时已经建好的会话（身份 + 会话号）：下一轮补传不再重建。慢网下建会话很慢，注册前补传有时限，
// 每轮都从建会话开始的话，可能每次都刚建好就到点，作答一直发不出去
const startedSessionKeys = new Set<string>();
const MAX_STARTED_SESSIONS = 500;
const rememberStarted = (key: string) => {
  startedSessionKeys.add(key);
  if (startedSessionKeys.size > MAX_STARTED_SESSIONS) {
    const oldest = startedSessionKeys.values().next().value;
    if (oldest !== undefined) startedSessionKeys.delete(oldest);
  }
};

// 启动时登录身份的校验（按账号）：这个账号的后台补传先等它
const flushGates = new Map<string, Promise<void>>();
const GATE_MAX_WAIT_MS = 30_000;

/**
 * 启动时校验 owner 的登录身份期间，它的后台补传先不发：等 task 完（成败都算完），最多等 30 秒。
 * 只挡这个账号：校验卡住时，退出、换号以后别的身份照常补传
 */
export const holdFlushesUntil = (task: Promise<unknown>, owner: string) => {
  const gate = waitAtMost(task, GATE_MAX_WAIT_MS);
  flushGates.set(owner, gate);
  void gate.then(() => {
    if (flushGates.get(owner) === gate) flushGates.delete(owner);
  });
};

// 这次运行里确认过登录身份的账号（登录成功，或校验确认凭证就是这个账号）。访客不用确认（只认访客 ID）。
// 没确认过的账号收到 403 不当成真拒收：钥匙串里的凭证可能属于别的账号（写到一半被打断），
// 按「别人的会话」拒收删掉作答就找不回了；留着，等确认过身份再传
const verifiedOwners = new Set<string>();

/** 记下 owner 的身份确认过了；返回这次是不是新确认的（是的话调用方可以再补传一轮：之前收到的 403 没当真、停在那里） */
export const markIdentityVerified = (owner: string): boolean => {
  if (verifiedOwners.has(owner)) return false;
  verifiedOwners.add(owner);
  return true;
};

/** 收到 403 时能不能当成真拒收：访客、这次运行确认过身份的账号才能 */
export const canTrustForbidden = (owner: string) => owner.startsWith('guest_') || verifiedOwners.has(owner);

/** 服务器的拒收能不能当真（重传也没用）：403 还要看身份确认过没有 */
const isTrustedRejection = (owner: string, status: number, body: unknown, endpoint: 'start' | 'record') =>
  isAppRejection(status, body, endpoint) && (status !== 403 || canTrustForbidden(owner));

// 正在交接的访客（注册中）：普通补传（回前台、启动）先停，由注册流程自己补传（force）。
// 不然注册请求在路上、服务器已经把访客并进新账号时，回前台的补传还会按访客建会话、交作答，这些就落在了没人用的访客名下
const handovers = new Set<string>();

/** 开始交接 owner 的待传作答（注册前调）。返回结束交接的函数 */
export const holdOutbox = (owner: string): (() => void) => {
  handovers.add(owner);
  return () => {
    handovers.delete(owner);
  };
};

/**
 * 按记下的顺序补传 owner 的作答：遇到传不上的就停（后面的不越过它入库，后端按到达顺序认第一次作答）。
 * 只在 owner 就是当前身份、没在切换身份时发；身份中途变了就停。一份快照传完后再看一眼队列：
 * 补传期间新记下的也接着传（注册前补传要把访客的全传上）
 */
export const flushOutbox = (
  owner: string,
  { force = false, deadline }: { force?: boolean; deadline?: number } = {}
): Promise<FlushResult> => {
  if (handovers.has(owner) && !force) return Promise.resolve('stopped');
  const running = flushing.get(owner);
  if (running) return running;
  const run = (async (): Promise<FlushResult> => {
    // 启动时这个账号的登录身份还在校验（见 holdFlushesUntil）：等它完。钥匙串里的凭证和账号对不上时，
    // 按这个账号补传会被服务器当成别人的会话拒收；校验发现对不上会退回访客
    await flushGates.get(owner);
    const epoch = getAuthEpoch();
    // 交接开始了（普通补传停在下一条之前）、过了时限（注册前补传）也停
    const stillMine = () =>
      (force || !handovers.has(owner))
      && (deadline === undefined || Date.now() < deadline)
      && !isAuthTransitioning() && getAuthEpoch() === epoch && getActiveAuthUserId() === owner;
    // 建会话被服务器明确拒收的会话：这一节的作答都发不进去
    const rejectedSessions = new Set<string>();
    const startedKey = (sessionKey: string) => `${owner}\n${sessionKey}`;
    // 这一轮发过的：删不掉（存储出错）的不再重发，免得一直转
    const attempted = new Set<string>();
    for (;;) {
      let items: OutboxItem[];
      try {
        // 先清掉放太久的，取一份快照来发；之后每传上一条再单独删（期间新记下的不受影响）
        items = await queued(owner, async () => {
          const all = await read(owner);
          const fresh = dropExpired(all);
          // 清掉过期的写不进去（存储能读不能写）不要紧：这次照样只传没过期的
          if (fresh.length !== all.length) await write(owner, fresh).catch(() => undefined);
          return fresh;
        });
      } catch {
        return 'unreadable';
      }
      const todo = items.filter(item => !attempted.has(item.attemptId));
      if (todo.length === 0) return 'done';
      for (const item of todo) {
        if (!stillMine()) return 'stopped';
        attempted.add(item.attemptId);
        try {
          const known = recordOutcome(owner, item.attemptId);
          const sessionKey = String(item.sessionStart.sessionId);
          if (!known && rejectedSessions.has(sessionKey)) {
            noteRecordOutcome(owner, item.attemptId, 'rejected');
          } else if (!known) {
            if (!startedSessionKeys.has(startedKey(sessionKey))) {
              const start = await authenticatedFetch('/api/learning/session/start', {
                method: 'POST',
                expectedAuthEpoch: epoch,
                body: JSON.stringify(item.sessionStart),
              });
              // 失败的也读响应体：要看是不是后端自己的拒收（见 isAppRejection）
              const started = await start.json().catch(() => null);
              // 200 但没建成（success 不是 true）也当没建成：不然接着发作答会被当成会话不存在拒收、删掉
              if (start.ok && started?.success !== true) return 'stopped';
              // 建好了先记住（下面过了时限、开始交接就不接着发作答，但下一轮不用再建）
              if (start.ok) rememberStarted(startedKey(sessionKey));
              if (!start.ok && !isTrustedRejection(owner, start.status, started, 'start')) return 'stopped';
              // 等建会话的时候开始了交接、过了时限、换了身份：不再发作答，迟到的拒收也不删（不一定是真拒收）
              if (!stillMine()) return 'stopped';
              if (!start.ok) {
                // 建会话被明确拒收（会话属于别人、身份对不上）：这一节的作答发了也进不去，按拒收处理
                rejectedSessions.add(sessionKey);
                noteRecordOutcome(owner, item.attemptId, 'rejected');
                await removeFromOutbox(owner, item.attemptId);
                continue;
              }
            }
            const resp = await authenticatedFetch('/api/learning/exercise/record', {
              method: 'POST',
              expectedAuthEpoch: epoch,
              // sentAt：这次补传发出时的设备时间（不是当初记下的），服务器据此把补传的作答算回真正答完的时间
              body: JSON.stringify({ ...item.record, sentAt: new Date().toISOString() }),
            });
            const result = await resp.json().catch(() => null);
            if (resp.ok && result?.success === true) noteRecordOutcome(owner, item.attemptId, 'saved');
            else if (isTrustedRejection(owner, resp.status, result, 'record') && stillMine()) noteRecordOutcome(owner, item.attemptId, 'rejected');
            else return 'stopped';
          }
          await removeFromOutbox(owner, item.attemptId);
        } catch {
          return 'stopped';
        }
      }
    }
  })().finally(() => flushing.delete(owner));
  flushing.set(owner, run);
  return run;
};

/**
 * 队列里还有几条没有服务器最终答复的（存上了、被拒收了但本机删不掉的不算：存储能读不能写时它们会一直留着）；
 * 读不出来返回 null
 */
export const outboxSize = (owner: string): Promise<number | null> =>
  queued(owner, async () => dropExpired(await read(owner)).filter(item => !recordOutcome(owner, item.attemptId)).length).catch(
    () => null
  );

/**
 * 等正在跑的补传（可能是注册前那轮、已经过了时限的）结束，再按普通补传接着传：
 * 注册前没传完、不注册时用，让作答在后台接着传完，下次点注册时多半已经传完
 */
export const flushOutboxLater = (owner: string): Promise<FlushResult> => {
  const running = flushing.get(owner);
  return (running ?? Promise.resolve('done' as FlushResult)).then(
    () => flushOutbox(owner),
    () => flushOutbox(owner)
  );
};

/** 等 task 完，最多等 ms（到点不再等，task 照常跑） */
const waitAtMost = (task: Promise<unknown>, ms: number): Promise<void> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<void>(resolve => {
    timer = setTimeout(resolve, Math.max(0, ms));
  });
  return Promise.race([task.then(() => undefined, () => undefined), timeout]).finally(() => clearTimeout(timer));
};

/**
 * 把 owner 的作答全传上（注册前用，先 holdOutbox）：正在补传的等它停（交接开始后它停在下一条之前），
 * 再补到队列空（期间又记下的也算）。只有返回 done 时队列是空的、也没有在途的补传。
 * 最多等 budgetMs：到点还在传就返回 stopped（补传照常跑完，注册页让学习者稍后再试）
 */
export const drainOutbox = async (owner: string, budgetMs = 15_000): Promise<FlushResult> => {
  const deadline = Date.now() + budgetMs;
  for (let round = 0; round < 4; round += 1) {
    const running = flushing.get(owner);
    if (running) {
      await waitAtMost(running, deadline - Date.now());
      if (flushing.get(owner) === running) return 'stopped';
      continue;
    }
    const run = flushOutbox(owner, { force: true, deadline });
    await waitAtMost(run, deadline - Date.now());
    if (flushing.get(owner) === run) return 'stopped';
    const result = await run;
    if (result !== 'done') return result;
    // 最后看一眼队列也算在时限里（排在别的本机读写后面、存储卡住时不能一直等）
    const size = outboxSize(owner);
    let left: number | null | undefined;
    await waitAtMost(size.then(n => { left = n; }), deadline - Date.now());
    if (left === undefined) return 'stopped';
    if (left === null) return 'unreadable';
    if (left === 0) return 'done';
    if (Date.now() >= deadline) return 'stopped';
  }
  return 'stopped';
};

const MOVE_PREFIX = 'answerOutboxMove:';

/**
 * 访客注册成功、服务器已把访客记录并进新账号后，还没传上的访客作答改记到新账号名下（请求体里的身份一并改掉，
 * 后端会核对它和登录身份一致）：之后用这个账号登录时补传。服务器上这些会话已经属于新账号，按访客再发会被拒。
 * 先记下「要从谁挪给谁」，挪完再删：挪到一半出错、App 被关，下次启动由 resumeOutboxMoves 接着挪。返回是否挪好了
 */
export const moveOutbox = async (from: string, to: string): Promise<boolean> => {
  if (from === to) return true;
  try {
    await AsyncStorage.setItem(`${MOVE_PREFIX}${from}`, to);
  } catch {
    return false;
  }
  // 还在跑的旧补传（交接开始后停在下一条之前）等它停：它删掉的、留下的都以它停下时为准，再挪
  const running = flushing.get(from);
  if (running) await waitAtMost(running, 25_000);
  const moved = await queued(from, async () => {
    const items = await read(from);
    if (items.length > 0) {
      const renamed: OutboxItem[] = items.map(item => ({
        ...item,
        owner: to,
        sessionStart: { ...item.sessionStart, userId: to },
        record: { ...item.record, userId: to },
      }));
      await queued(to, async () => {
        const existing = await read(to);
        const known = new Set(existing.map(item => item.attemptId));
        // 访客的作答在前（更早）。已经挪过去的（上次挪到一半）不重复加
        await write(to, [...renamed.filter(item => !known.has(item.attemptId)), ...existing]);
      });
      await write(from, []);
    }
    return true;
  }).catch(() => false);
  if (moved) await AsyncStorage.removeItem(`${MOVE_PREFIX}${from}`).catch(() => undefined);
  return moved;
};

/** 上次没挪完的（见 moveOutbox）接着挪：启动、换身份时调 */
export const resumeOutboxMoves = async (): Promise<void> => {
  let keys: readonly string[];
  try {
    keys = await AsyncStorage.getAllKeys();
  } catch {
    return;
  }
  for (const key of keys) {
    if (!key.startsWith(MOVE_PREFIX)) continue;
    const to = await AsyncStorage.getItem(key).catch(() => null);
    if (to) await moveOutbox(key.slice(MOVE_PREFIX.length), to);
  }
};

/**
 * 别的身份留下的队列（换号后旧身份不会再补传）：只删放太久的，删空了就连键一起删。
 * 解析不了的旧备份（:corrupt:）放太久也删
 */
export const pruneOtherOutboxes = async (currentOwner: string | null): Promise<void> => {
  let keys: readonly string[];
  try {
    keys = await AsyncStorage.getAllKeys();
  } catch {
    return;
  }
  for (const key of keys) {
    if (!key.startsWith(PREFIX)) continue;
    const corrupt = key.match(/:corrupt:(\d+)$/);
    if (corrupt) {
      if (Date.now() - Number(corrupt[1]) >= MAX_AGE_MS) await AsyncStorage.removeItem(key).catch(() => undefined);
      continue;
    }
    const owner = key.slice(PREFIX.length);
    if (owner === currentOwner) continue;
    await queued(owner, async () => {
      const all = await read(owner);
      const fresh = dropExpired(all);
      if (fresh.length !== all.length) await write(owner, fresh);
    }).catch(() => undefined);
  }
};

/** 只给测试用：清掉模块里记下的服务器答复 */
/** 永久删号成功后：这个账号留在本机的待传作答、坏内容备份、待挪记录都删掉（普通退出不删，下次登录还要补传） */
export const clearOutbox = async (owner: string): Promise<void> => {
  // 偶发出错先重试；还是删不掉的，别的身份启动时按过期清理（pruneOtherOutboxes，最多留到过期）
  await queued(owner, async () => {
    await withStorageRetry(() => AsyncStorage.removeItem(keyFor(owner)));
  }).catch(() => undefined);
  let keys: readonly string[];
  try {
    keys = await AsyncStorage.getAllKeys();
  } catch {
    return;
  }
  for (const key of keys) {
    if (key.startsWith(`${keyFor(owner)}:corrupt:`)) await AsyncStorage.removeItem(key).catch(() => undefined);
    else if (key.startsWith(MOVE_PREFIX)) {
      // 挪给这个账号的（注册后没挪完的访客作答）也不用挪了
      const to = await AsyncStorage.getItem(key).catch(() => null);
      if (to === owner) await AsyncStorage.removeItem(key).catch(() => undefined);
    }
  }
};

export const resetOutboxForTests = () => {
  settled.clear();
  handovers.clear();
  startedSessionKeys.clear();
  flushGates.clear();
  verifiedOwners.clear();
};
