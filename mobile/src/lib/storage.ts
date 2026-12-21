// 存储封装：敏感凭证用 SecureStore（iOS Keychain / Android Keystore），
// 非敏感本地状态用 AsyncStorage（卸载即清，guest id 重装后重新生成）。
import * as SecureStore from 'expo-secure-store';
import AsyncStorage from '@react-native-async-storage/async-storage';

// —— 敏感凭证（session token、user_id、username）——
/** 读出错返回 undefined（不知道，比如设备锁着时读钥匙串），和「没有」（null）分开 */
export const readSecure = (key: string): Promise<string | null | undefined> =>
  SecureStore.getItemAsync(key).catch(() => undefined);

/** 同 readSecure，但偶发出错先重试（启动时读凭证用：一次读错，这次运行就悄悄变成访客） */
export const readSecureWithRetry = (key: string, shouldRetry?: () => boolean): Promise<string | null | undefined> =>
  withStorageRetry(() => SecureStore.getItemAsync(key), shouldRetry).catch(() => undefined);

/** 读出错当没有：只用于显示（用户名等），不用于决定身份 */
export const getSecure = (key: string): Promise<string | null> =>
  readSecure(key).then(value => value ?? null);

// 写、删返回是否成功：凭证没存上或没删掉时，调用方要知道（登录假成功、退出后旧 token 还在）
export const setSecure = (key: string, value: string): Promise<boolean> =>
  SecureStore.setItemAsync(key, value).then(() => true).catch(() => false);

/** 同 setSecure，但偶发出错先重试（登录时保存凭证用：一次写错，勾了保持登录的下次启动也会变成访客） */
export const setSecureWithRetry = (key: string, value: string): Promise<boolean> =>
  withStorageRetry(() => SecureStore.setItemAsync(key, value)).then(() => true).catch(() => false);

export const removeSecure = (key: string): Promise<boolean> =>
  SecureStore.deleteItemAsync(key).then(() => true).catch(() => false);

// —— 非敏感本地状态（guest id、学习位置本地镜像、界面偏好等）——

/**
 * 本机存储偶发读写出错时再试两次（共 3 次，间隔 50、200 毫秒），都失败才抛出。
 * 用在一次出错就会让这次运行的身份判断走偏的地方（安装标记、访客 ID）：偶发一次不至于让学的内容重启后找不回
 */
export const withStorageRetry = async <T>(op: () => Promise<T>, shouldRetry?: () => boolean): Promise<T> => {
  let lastError: unknown;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    // 调用方已经不要这次的结果了（排队的时限过了，后面的操作已经接着做了）：不再重试，免得迟到的旧写入盖掉新的
    if (attempt > 0 && shouldRetry && !shouldRetry()) break;
    try {
      return await op();
    } catch (error) {
      lastError = error;
      if (attempt < 2 && (!shouldRetry || shouldRetry())) await new Promise(resolve => setTimeout(resolve, attempt === 0 ? 50 : 200));
    }
  }
  throw lastError;
};
export const getLocal = (key: string): Promise<string | null> =>
  AsyncStorage.getItem(key).catch(() => null);

/** 同 getLocal，但偶发出错先重试（都失败按没有记录）。用于学习位置：读错一次就按空位置合并、写回，今天复习过的记录就没了 */
export const getLocalWithRetry = (key: string): Promise<string | null> =>
  withStorageRetry(() => AsyncStorage.getItem(key)).catch(() => null);

/**
 * 读，偶发出错先重试，还是读不出就抛出：调用方要分清「没有」和「读不出」。用于读改写（没传上的学习位置保存）：
 * 读不出时当作空的写回去，会把原有的冲掉
 */
export const readLocalOrThrow = (key: string): Promise<string | null> =>
  withStorageRetry(() => AsyncStorage.getItem(key));

export const setLocal = (key: string, value: string): Promise<void> =>
  AsyncStorage.setItem(key, value).then(() => undefined).catch(() => undefined);

export const removeLocal = (key: string): Promise<void> =>
  AsyncStorage.removeItem(key).then(() => undefined).catch(() => undefined);

/**
 * 同 setLocal、removeLocal，但偶发出错先重试（都失败不抛出，返回 false）。用于待清理记号、安装标记：
 * 一次写失败，下次启动就可能用上已退出的凭证，或把刚登录的凭证当成待清理删掉。
 * 返回是否成功：登录时要知道这两样做没做成（没做成就保持不了登录，要告诉学习者）
 */
export const setLocalWithRetry = (key: string, value: string, shouldRetry?: () => boolean): Promise<boolean> =>
  withStorageRetry(() => AsyncStorage.setItem(key, value), shouldRetry).then(() => true).catch(() => false);

export const removeLocalWithRetry = (key: string, shouldRetry?: () => boolean): Promise<boolean> =>
  withStorageRetry(() => AsyncStorage.removeItem(key), shouldRetry).then(() => true).catch(() => false);

/** 登录凭证的键（登录/登出/校验失效时统一读写） */
export const AUTH_KEYS = ['session_token', 'user_id', 'username'] as const;

/**
 * 删掉全部登录凭证；有一项没删掉就返回 false。shouldContinue：每删一项之前核对调用方还要不要接着删
 * （启动清理过了时限、已经按访客启动，学习者可能已经登录、写进了新凭证：不再接着删，返回 false）
 */
export const removeAuthKeys = async (shouldContinue?: () => boolean): Promise<boolean> => {
  let allRemoved = true;
  for (const key of AUTH_KEYS) {
    if (shouldContinue && !shouldContinue()) return false;
    allRemoved = (await removeSecure(key)) && allRemoved;
  }
  return allRemoved;
};

/**
 * 退出时钥匙串里的凭证没删掉，就记下这一笔：下次启动先重删，不拿那份旧凭证当登录状态。
 * 存在 AsyncStorage（卸载即清），和钥匙串分开
 */
export const AUTH_CLEAR_PENDING_KEY = 'auth.clearPending';

/**
 * 安装标记。iOS 卸载 App 不清钥匙串，重装后会读到上一次安装留下的登录凭证、悄悄登回去；
 * AsyncStorage 卸载即清。启动时没有这个标记（也没有访客 ID）就当作新装，先清钥匙串里的凭证
 */
export const INSTALL_MARKER_KEY = 'app.installed';
