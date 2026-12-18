// 源文件：src/lib/guestIdentity.ts（网页版）。RN 版：随机源用 expo-crypto，
// 存储用 AsyncStorage（卸载即清，重装即新访客）。
import * as Crypto from 'expo-crypto';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { getLocal, removeLocal, setLocal } from './storage';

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

/** 本设备已有的访客 ID，没有返回 null（不生成）；存储读不出来时退回本次启动在用的 ID */
export const storedGuestId = async (): Promise<string | null> => {
  const id = await getLocal(GUEST_STORAGE_KEY);
  return isGuestId(id) ? id : currentGuestId;
};

/**
 * 启动时判断是不是新装用：'unknown' 表示存储读出错。读出错不能当成没有，
 * 当成没有就会被认作新装，把钥匙串里合法的登录凭证删掉
 */
export const probeStoredGuestId = async (): Promise<'present' | 'absent' | 'unknown'> => {
  try {
    return isGuestId(await AsyncStorage.getItem(GUEST_STORAGE_KEY)) ? 'present' : 'absent';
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

/** 取本设备的访客 ID，没有就生成并持久保存（见上：安装状态没确定的这次运行只放内存） */
export const ensureGuestId = async (): Promise<string> => {
  let stored: string | null;
  try {
    stored = await AsyncStorage.getItem(GUEST_STORAGE_KEY);
  } catch {
    // 读失败不等于没有：不能生成新 ID 把原来的覆盖掉（覆盖后原访客的学习记录就再也找不回来）。
    // 这次先用一个只在内存里的临时 ID、不写入；下次启动读成功，还是原来的身份。
    currentGuestId = currentGuestId ?? generateGuestId();
    return currentGuestId;
  }
  if (isGuestId(stored)) {
    currentGuestId = stored;
    return stored;
  }
  if (keepNewGuestIdInMemory) {
    currentGuestId = currentGuestId ?? generateGuestId();
    return currentGuestId;
  }
  const id = generateGuestId();
  await setLocal(GUEST_STORAGE_KEY, id);
  currentGuestId = id;
  return id;
};

/** 轮换新的访客 ID（注册合并或永久删号后调用，避免旧访客残留缓存影响新身份） */
export const resetGuestId = async (): Promise<string> => {
  const id = generateGuestId();
  await removeLocal(GUEST_STORAGE_KEY);
  // 安装状态没确定的这次运行（见 keepNewGuestIdInMemory）：新 ID 同样只放内存。写进去的话，
  // 下次启动看到「有访客 ID、没有安装标记」，会当成老版本升级，用上钥匙串里上一次安装的账号
  if (!keepNewGuestIdInMemory) await setLocal(GUEST_STORAGE_KEY, id);
  currentGuestId = id;
  return id;
};

/** 界面上显示的访客名，如「Learner 4821」；由 ID 稳定推出，同一设备始终一致 */
export const guestDisplayName = (id: string) => {
  let hash = 0;
  for (let i = 0; i < id.length; i++) {
    hash = (hash * 31 + id.charCodeAt(i)) >>> 0;
  }
  return `Learner ${1000 + (hash % 9000)}`;
};
