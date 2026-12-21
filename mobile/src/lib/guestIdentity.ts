// 源文件：src/lib/guestIdentity.ts（网页版）。RN 版：随机源用 expo-crypto，
// 存储用 AsyncStorage（卸载即清，重装即新访客）。
import * as Crypto from 'expo-crypto';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { getLocal, withStorageRetry } from './storage';
import { withTimeout } from './withTimeout';

/**
 * 未登录访客的身份。每台设备首次启动时生成一个随机 ID，持久保存，
 * 请求时放在 X-Guest-Id 头里。随机串本身就是凭证：足够长、猜不到。
 * ID 以 guest_ 开头，后端据此区分访客和注册用户；注册时后端把访客记录并入新账号。
 */
const GUEST_STORAGE_KEY = 'learningSystem.guestId';
const GUEST_ID_PATTERN = /^guest_[A-Za-z0-9]{16,64}$/;
const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';

export const isGuestId = (id: string | null | undefined): id is string =>
  Boolean(id) && GUEST_ID_PATTERN.test(id as string);

const generateGuestId = (): string => {
  const bytes = new Uint8Array(20);
  Crypto.getRandomValues(bytes);
  // 62 种字符取模的偏差可以忽略：这里要的是不可猜，不是均匀分布
  return 'guest_' + Array.from(bytes, b => ALPHABET[b % ALPHABET.length]).join('');
};

/**
 * 本次启动在用的访客 ID（ensureGuestId 定下的）。正常情况下和存储里的一样；
 * 存储读不出来时，ensureGuestId 给的是只在内存里的临时 ID，发请求也要用它，
 * 否则界面以为是访客、请求里却不带 X-Guest-Id，后端一律返回 401。
 */
let currentGuestId: string | null = null;
// 本次在用的是存储读不出来时临时生成的 ID（存储里可能还有原来的访客，见 ensureGuestId）
let currentGuestIsTemporary = false;
// 确知存储里有访客 ID（读到过，或写进去过）：这时轮换写进存储不改变「有没有访客 ID」，安装状态没确定也可以写（见 commitGuestId）
let storedGuestKnownPresent = false;

/** 本次在用的访客 ID 是不是存储读不出来时的临时 ID：这时不能注册（会把原来的访客丢在一边），见 register */
export const isTemporaryGuestId = (id: string | null | undefined): boolean =>
  Boolean(id) && currentGuestIsTemporary && id === currentGuestId;

/**
 * 请求头、注册用的访客 ID：本次运行已经定下的（ensureGuestId、resetGuestId）优先；还没定下时读存储里的，
 * 没有返回 null（不生成）。不能反过来优先读存储：启动时存储读不出来、这次用的是临时 ID，存储恢复以后
 * 请求头就成了原来的 ID，和界面、请求体里的临时 ID 对不上，服务器按「不是你的会话」拒收，作答就被删了
 */
export const storedGuestId = async (): Promise<string | null> => {
  if (currentGuestId) return currentGuestId;
  const id = await getLocal(GUEST_STORAGE_KEY);
  return isGuestId(id) ? id : null;
};

/**
 * 启动时判断是不是新装用：'unknown' 表示存储读出错。读出错不能当成没有，
 * 当成没有就会被认作新装，把钥匙串里合法的登录凭证删掉
 */
export const probeStoredGuestId = async (shouldRetry?: () => boolean): Promise<'present' | 'absent' | 'unknown'> => {
  try {
    return isGuestId(await withStorageRetry(() => AsyncStorage.getItem(GUEST_STORAGE_KEY), shouldRetry)) ? 'present' : 'absent';
  } catch {
    return 'unknown';
  }
};

/** 本设备此前是否已有访客 ID */
export const hasStoredGuestId = async (): Promise<boolean> => {
  const id = await getLocal(GUEST_STORAGE_KEY);
  return isGuestId(id);
};

// 启动时没能确定是不是新装（安装标记没写上，见 startupAuth）：这次运行新生成的访客 ID 只放内存。
// 写进去的话，下次启动看到「有访客 ID、没有安装标记」会当成老版本升级，不再清钥匙串里上次安装留下的凭证
let keepNewGuestIdInMemory = false;
export const keepNewGuestIdInMemoryThisRun = () => {
  keepNewGuestIdInMemory = true;
};

/**
 * 登录时安装标记写好了、钥匙串里上一次安装留下的凭证也换掉或删掉了（见 signInPersistence）：不用再只放内存。
 * 这次在用、只放在内存里的访客 ID（确知存储里没有原来的访客）补存进去，退出登录、重启后还是它（登录不并库，
 * 登录前用它学的只能靠它找回）。临时 ID（存储里可能还有原来的访客）照旧不写
 */
export const allowGuestIdPersistenceNow = () => {
  if (!keepNewGuestIdInMemory) return;
  keepNewGuestIdInMemory = false;
  if (currentGuestId && !currentGuestIsTemporary && !storedGuestKnownPresent && !currentGuestUnsaved) {
    setCurrentUnsaved(true);
    void persistCurrent(currentGuestId);
  }
};

/** 这个访客 ID 已经确知存在存储里（重启后还是它）：读出来的，或写进去了。临时的、只放内存的、还没写上的都不算 */
export const isGuestIdSaved = (id: string | null | undefined): boolean =>
  Boolean(id) && id === currentGuestId && !currentGuestIsTemporary && !currentGuestUnsaved && storedGuestKnownPresent;

/** 读存储里的访客 ID；一时读不出来的多试两次（偶发的读错不至于让这次运行用上临时 ID） */
const readStoredGuestId = (): Promise<string | null> => withStorageRetry(() => AsyncStorage.getItem(GUEST_STORAGE_KEY));

// 在用的 ID 确认可以存（存储里没有原来的访客），但还没写进去（写入出错）：之后再试着存（隔一会儿自动试、切前后台、
// 下次 ensureGuestId），存上之前重启会换一个新的。和「临时 ID」不同，它可以注册（注册把它的记录并进账号，正好保住）
let currentGuestUnsaved = false;

// 没存上时自动再试的间隔：学习者一直在前台学、不切前后台的话，也有机会存上
const PERSIST_RETRY_DELAYS_MS = [1_000, 5_000, 30_000, 120_000, 300_000];
let persistRetryTimer: ReturnType<typeof setTimeout> | null = null;
let persistRetryCount = 0;

const setCurrentUnsaved = (unsaved: boolean) => {
  currentGuestUnsaved = unsaved;
  if (!unsaved) {
    if (persistRetryTimer) clearTimeout(persistRetryTimer);
    persistRetryTimer = null;
    persistRetryCount = 0;
    return;
  }
  if (persistRetryTimer || persistRetryCount >= PERSIST_RETRY_DELAYS_MS.length) return;
  persistRetryTimer = setTimeout(() => {
    persistRetryTimer = null;
    persistRetryCount += 1;
    void persistUnsavedGuestId();
  }, PERSIST_RETRY_DELAYS_MS[persistRetryCount]);
};

// 访客 ID 的写入一个接一个做：补存在用的 ID 和轮换写新 ID 交错的话，旧 ID 可能后写、把新的盖掉。
// 一次写入最多等这么久：原生存储卡住不回来时按写失败处理（timedOut 给出结果），排在后面的写入（注册后轮换、补存）
// 不能跟着一直等（注册页一直转圈、一直停在身份切换中）。卡住的那次以后回来时 alive() 为假，不再改在用的 ID 和
// 「没存上」记号（写上了的照样记下存储里有访客 ID）。原生存储一般按顺序执行，但不依赖它：轮换超时按「写没写上不知道」
// 处理，换成新的、接着补存（见 commitGuestId），之后读出存储里旧的那个也不换回去（见 ensureGuestId）
const GUEST_WRITE_TIMEOUT_MS = 8_000;
let guestWrites: Promise<unknown> = Promise.resolve();
const serialGuestWrite = <T>(task: (alive: () => boolean) => Promise<T>, timedOut: () => T): Promise<T> => {
  const run = () => {
    let live = true;
    return withTimeout(task(() => live), GUEST_WRITE_TIMEOUT_MS, 'Local storage did not answer', () => { live = false; })
      .catch(() => timedOut());
  };
  const next = guestWrites.then(run, run);
  guestWrites = next.catch(() => undefined);
  return next;
};

/** 在用的 ID 现在能不能写进存储（见 commitGuestId 的说明） */
const canPersistCurrent = () => !currentGuestIsTemporary && (!keepNewGuestIdInMemory || storedGuestKnownPresent);

// 排着队、还没开始写的那次补存：同一个 ID 再要补存时共用它，不重复排队（存储卡住时每次排队都要等满时限，
// 排在后面的注册轮换就要等好几个时限）
let persistQueued: { id: string; run: Promise<boolean> } | null = null;

/** 把在用的、还没存上的 ID 写进存储（写入出错重试）；写上了返回 true */
const persistCurrent = (id: string): Promise<boolean> => {
  if (persistQueued?.id === id) return persistQueued.run;
  let started = false;
  const run = serialGuestWrite(async alive => {
    started = true;
    if (persistQueued?.run === run) persistQueued = null;
    // 排队期间已经存上了（前一次补存写上了）、换了 ID：不用再写
    if (!currentGuestUnsaved || currentGuestId !== id || !canPersistCurrent()) return false;
    try {
      // 重试之前在用的已经不是它了（换了 ID）：不再写它
      await withStorageRetry(() => AsyncStorage.setItem(GUEST_STORAGE_KEY, id), () => alive() && currentGuestId === id);
    } catch {
      if (alive() && currentGuestId === id) setCurrentUnsaved(true);
      return false;
    }
    // 写上了：存储里确实有访客 ID 了（过了时限才写上的也是，之后注册轮换按「存储里有原来的」处理）
    storedGuestKnownPresent = true;
    if (!alive()) return false;
    if (currentGuestId === id) setCurrentUnsaved(false);
    return true;
  }, () => {
    // 卡住了：还算没存上，之后再试（隔一会儿自动试、切前后台）
    if (currentGuestId === id) setCurrentUnsaved(true);
    return false;
  });
  if (!started) persistQueued = { id, run };
  return run;
};

/** 在用的访客 ID 还没存上（首次写入出错）时再试着存一次（自动重试、切前后台时调） */
export const persistUnsavedGuestId = async (): Promise<void> => {
  if (currentGuestUnsaved && currentGuestId) await persistCurrent(currentGuestId);
};

// 在用的访客 ID 被别处定下的次数：启动等不下去改用临时 ID、读出错时生成临时 ID、轮换成新 ID（见 adoptTemporaryIfNone、commitGuestId）。
// ensureGuestId 读存储之前记下它，读回来时变了就不再改在用的 ID：那时界面和请求头已经在用别处定下的 ID，迟到的读取
// 换掉它，请求头就和界面、请求体对不上，服务器按「不是你的会话」拒收，作答被删
let guestDecisions = 0;

/** 读存储出错、等不下去时：这次运行改用只在内存里的临时 ID（已经在用一个了就还用它） */
const adoptTemporaryIfNone = (): string => {
  guestDecisions += 1;
  if (!currentGuestId) {
    currentGuestId = generateGuestId();
    currentGuestIsTemporary = true;
    setCurrentUnsaved(false);
  }
  return currentGuestId;
};

/**
 * 启动时存储一直不回来（不报错也不结束），等不下去了：这次运行在用的访客 ID 定为临时 ID（只在内存里，不写入，
 * 同存储读出错）。已经定下了（读出了原来的，或者生成了、正在写入）就还用它。之前发出、还没回来的读取以后回来也不再换掉它
 */
export const takeTemporaryGuestIdThisRun = (): string => adoptTemporaryIfNone();

/** 取本设备的访客 ID，没有就生成并持久保存（见上：安装状态没确定的这次运行只放内存） */
export const ensureGuestId = async (): Promise<string> => {
  const decisionsBefore = guestDecisions;
  // 发起读取时在用的、已经定下还没存上的 ID：读的期间它补存上了也一样，存储里读出的别的 ID 都是它之前的
  const unsavedAtRead = currentGuestId && currentGuestUnsaved && !currentGuestIsTemporary ? currentGuestId : null;
  let stored: string | null;
  try {
    stored = await readStoredGuestId();
  } catch {
    // 读失败不等于没有：不能生成新 ID 把原来的覆盖掉（覆盖后原访客的学习记录就再也找不回来）。
    // 这次先用一个只在内存里的临时 ID、不写入；下次启动读成功，还是原来的身份。
    // 读的期间别处已经定下了（见 guestDecisions）就用定下的
    if (decisionsBefore !== guestDecisions && currentGuestId) return currentGuestId;
    return adoptTemporaryIfNone();
  }
  // 读的期间别处已经定下了在用的 ID（启动等不下去改用临时 ID、另一次读取出错生成了临时 ID、轮换了新 ID）：不换掉它
  if (decisionsBefore !== guestDecisions && currentGuestId) return currentGuestId;
  // 在用的是已经定下、还没存上的 ID（注册轮换写入卡住过、写入出错）：存储里读出的别的 ID 是它之前的那个（比如已经并进账号的），
  // 不换回去，接着补存在用的这个（换回去的话，这个 ID 名下学的就找不回了，排着的补存也作废了）
  if (
    currentGuestId && !currentGuestIsTemporary && stored !== currentGuestId
    && (currentGuestUnsaved || unsavedAtRead === currentGuestId)
  ) {
    if (currentGuestUnsaved) void persistCurrent(currentGuestId);
    return currentGuestId;
  }
  if (isGuestId(stored)) {
    currentGuestId = stored;
    currentGuestIsTemporary = false;
    setCurrentUnsaved(false);
    storedGuestKnownPresent = true;
    return stored;
  }
  // 读成功了、存储里确实没有原来的访客。这次运行已经在用一个（临时的、没存上的）就接着用它，
  // 不换新的：换了的话它名下这段时间学的就找不回了
  const id = currentGuestId ?? generateGuestId();
  currentGuestId = id;
  currentGuestIsTemporary = false;
  if (keepNewGuestIdInMemory) {
    // 安装状态没确定：只放内存（见 keepNewGuestIdInMemory），但不是「可能丢下原访客」的临时 ID，可以注册
    setCurrentUnsaved(false);
    return id;
  }
  setCurrentUnsaved(true);
  const decisionsAfterRead = guestDecisions;
  await persistCurrent(id);
  // 写的期间别处换了在用的 ID（注册轮换之类）：返回现在在用的
  return decisionsAfterRead !== guestDecisions && currentGuestId ? currentGuestId : id;
};

/**
 * 轮换新的访客 ID（注册合并或永久删号后调用，避免旧访客残留缓存影响新身份）。
 * commit 为假时只生成，存储和本次在用的都不动，确认要切换身份时再 commitGuestId（一起写存储、换上）：
 * 注册后要再确认一次没有登录，确认不了就不换，存储、请求头、界面都还是原来的，重启后也一样
 */
export const resetGuestId = async ({ commit = true }: { commit?: boolean } = {}): Promise<string> => {
  const id = generateGuestId();
  if (commit) await commitGuestId(id);
  return id;
};

/**
 * 换成新的访客 ID：先直接覆盖写进存储，再换本次在用的（之后请求头用它）。返回换了没有。
 * requirePersisted：存储写不进去、存储里又有原来的 ID 时不换（注册后用：不然这次用新的、重启后又是旧的）；
 * 不要求时、存储里本来没有访客 ID 时，写不进也换（记为没存上，之后再补存）。
 * 在用的是临时 ID（存储里那个原来的访客没并进账号，不动它，下次启动还能回到它）、安装状态没确定且存储里本来没有访客 ID
 * 的这次运行（见 keepNewGuestIdInMemory：写进去的话下次启动会当成老版本升级，用上钥匙串里上一次安装的账号）：只换内存里的。
 * 存储里本来就有访客 ID 时照常写：覆盖一个不改变「有访客 ID」，不写的话重启后回到已并进账号的旧 ID，这次之后学的找不回
 */
export const commitGuestId = (id: string, { requirePersisted = false }: { requirePersisted?: boolean } = {}): Promise<boolean> => {
  const switchTo = (unsaved: boolean) => {
    // 换成别的 ID：旧 ID 的补存计时、次数作废，新 ID 从头算
    if (currentGuestId !== id) setCurrentUnsaved(false);
    // 之前发出、还没回来的读取（读到的是轮换前的）回来时不再换掉它
    guestDecisions += 1;
    currentGuestId = id;
    setCurrentUnsaved(unsaved);
    return true;
  };
  // 写不进（出错）：要求写好的、存储里有原来的 ID 时不换（不然这次用新的、重启后回到旧的）。存储里本来就
  // 没有（首次写入也没写上）时照样换成新的、记为没存上，之后补存的是这个新的；不换的话，之后补存会把已经并进账号的旧 ID 写进去
  const notWritten = () => (requirePersisted && storedGuestKnownPresent ? false : switchTo(true));
  return serialGuestWrite(async alive => {
    if (!canPersistCurrent()) return switchTo(false);
    try {
      await withStorageRetry(() => AsyncStorage.setItem(GUEST_STORAGE_KEY, id), alive);
    } catch {
      return alive() ? notWritten() : false;
    }
    storedGuestKnownPresent = true;
    if (!alive()) return false;
    return switchTo(false);
  },
  // 卡住过了时限：写没写上不知道（原生那边可能过一会儿就写上了）。按写上了处理、换成新的，记为没存上、之后接着补存：
  // 不换的话那次写入迟到写上，这次接着用旧的学，重启后却是新的，这段时间学的就找不回了
  () => switchTo(true));
};

/** 界面上显示的访客名，如「Learner 4821」；由 ID 稳定推出，同一设备始终一致 */
export const guestDisplayName = (id: string) => {
  let hash = 0;
  for (let i = 0; i < id.length; i++) {
    hash = (hash * 31 + id.charCodeAt(i)) >>> 0;
  }
  return `Learner ${1000 + (hash % 9000)}`;
};
