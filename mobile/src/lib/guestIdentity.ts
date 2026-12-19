// 源文件：src/lib/guestIdentity.ts（网页版）。RN 版：随机源用 expo-crypto，
// 存储用 AsyncStorage（卸载即清，重装即新访客）。
import * as Crypto from 'expo-crypto';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { getLocal, withStorageRetry } from './storage';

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
export const probeStoredGuestId = async (): Promise<'present' | 'absent' | 'unknown'> => {
  try {
    return isGuestId(await withStorageRetry(() => AsyncStorage.getItem(GUEST_STORAGE_KEY))) ? 'present' : 'absent';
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

// 访客 ID 的写入一个接一个做：补存在用的 ID 和轮换写新 ID 交错的话，旧 ID 可能后写、把新的盖掉
let guestWrites: Promise<unknown> = Promise.resolve();
const serialGuestWrite = <T>(task: () => Promise<T>): Promise<T> => {
  const run = guestWrites.then(task, task);
  guestWrites = run.catch(() => undefined);
  return run;
};

/** 在用的 ID 现在能不能写进存储（见 commitGuestId 的说明） */
const canPersistCurrent = () => !currentGuestIsTemporary && (!keepNewGuestIdInMemory || storedGuestKnownPresent);

/** 把在用的、还没存上的 ID 写进存储（写入出错重试）；写上了返回 true */
const persistCurrent = (id: string): Promise<boolean> =>
  serialGuestWrite(async () => {
    // 排队期间已经存上了（前一次补存写上了）、换了 ID：不用再写
    if (!currentGuestUnsaved || currentGuestId !== id || !canPersistCurrent()) return false;
    try {
      await withStorageRetry(() => AsyncStorage.setItem(GUEST_STORAGE_KEY, id));
    } catch {
      if (currentGuestId === id) setCurrentUnsaved(true);
      return false;
    }
    if (currentGuestId === id) setCurrentUnsaved(false);
    storedGuestKnownPresent = true;
    return true;
  });

/** 在用的访客 ID 还没存上（首次写入出错）时再试着存一次（自动重试、切前后台时调） */
export const persistUnsavedGuestId = async (): Promise<void> => {
  if (currentGuestUnsaved && currentGuestId) await persistCurrent(currentGuestId);
};

/** 取本设备的访客 ID，没有就生成并持久保存（见上：安装状态没确定的这次运行只放内存） */
export const ensureGuestId = async (): Promise<string> => {
  let stored: string | null;
  try {
    stored = await readStoredGuestId();
  } catch {
    // 读失败不等于没有：不能生成新 ID 把原来的覆盖掉（覆盖后原访客的学习记录就再也找不回来）。
    // 这次先用一个只在内存里的临时 ID、不写入；下次启动读成功，还是原来的身份。
    if (!currentGuestId) {
      currentGuestId = generateGuestId();
      currentGuestIsTemporary = true;
      setCurrentUnsaved(false);
    }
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
  await persistCurrent(id);
  return id;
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
export const commitGuestId = (id: string, { requirePersisted = false }: { requirePersisted?: boolean } = {}) =>
  serialGuestWrite(async () => {
    let unsaved = false;
    if (canPersistCurrent()) {
      try {
        await withStorageRetry(() => AsyncStorage.setItem(GUEST_STORAGE_KEY, id));
        storedGuestKnownPresent = true;
      } catch {
        // 要求写好的：存储里有原来的 ID 才不换（不然这次用新的、重启后回到旧的）。存储里本来就没有（首次写入也没写上）时
        // 照样换成新的、记为没存上，之后补存的是这个新的；不换的话，之后补存会把已经并进账号的旧 ID 写进去
        if (requirePersisted && storedGuestKnownPresent) return false;
        unsaved = true;
      }
    }
    // 换成别的 ID：旧 ID 的补存计时、次数作废，新 ID 从头算
    if (currentGuestId !== id) setCurrentUnsaved(false);
    currentGuestId = id;
    setCurrentUnsaved(unsaved);
    return true;
  });

/** 界面上显示的访客名，如「Learner 4821」；由 ID 稳定推出，同一设备始终一致 */
export const guestDisplayName = (id: string) => {
  let hash = 0;
  for (let i = 0; i < id.length; i++) {
    hash = (hash * 31 + id.charCodeAt(i)) >>> 0;
  }
  return `Learner ${1000 + (hash % 9000)}`;
};
