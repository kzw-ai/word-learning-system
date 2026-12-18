// 存储封装：敏感凭证用 SecureStore（iOS Keychain / Android Keystore），
// 非敏感本地状态用 AsyncStorage（卸载即清，guest id 重装后重新生成）。
import * as SecureStore from 'expo-secure-store';
import AsyncStorage from '@react-native-async-storage/async-storage';

// —— 敏感凭证（session token、user_id、username）——
/** 读出错返回 undefined（不知道，比如设备锁着时读钥匙串），和「没有」（null）分开 */
export const readSecure = (key: string): Promise<string | null | undefined> =>
  SecureStore.getItemAsync(key).catch(() => undefined);

/** 读出错当没有：只用于显示（用户名等），不用于决定身份 */
export const getSecure = (key: string): Promise<string | null> =>
  readSecure(key).then(value => value ?? null);

// 写、删返回是否成功：凭证没存上或没删掉时，调用方要知道（登录假成功、退出后旧 token 还在）
export const setSecure = (key: string, value: string): Promise<boolean> =>
  SecureStore.setItemAsync(key, value).then(() => true).catch(() => false);

export const removeSecure = (key: string): Promise<boolean> =>
  SecureStore.deleteItemAsync(key).then(() => true).catch(() => false);

// —— 非敏感本地状态（guest id、学习位置本地镜像、界面偏好等）——
export const getLocal = (key: string): Promise<string | null> =>
  AsyncStorage.getItem(key).catch(() => null);

export const setLocal = (key: string, value: string): Promise<void> =>
  AsyncStorage.setItem(key, value).then(() => undefined).catch(() => undefined);

export const removeLocal = (key: string): Promise<void> =>
  AsyncStorage.removeItem(key).then(() => undefined).catch(() => undefined);

/** 登录凭证的键（登录/登出/校验失效时统一读写） */
export const AUTH_KEYS = ['session_token', 'user_id', 'username'] as const;

/** 删掉全部登录凭证；有一项没删掉就返回 false */
export const removeAuthKeys = async (): Promise<boolean> => {
  let allRemoved = true;
  for (const key of AUTH_KEYS) {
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
