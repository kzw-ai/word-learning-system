// 启动时、读登录凭证之前先做的两件清理（从 LearningContext 抽出来，便于单测）。
import AsyncStorage from '@react-native-async-storage/async-storage';
import { keepNewGuestIdInMemoryThisRun, probeStoredGuestId } from './guestIdentity';
import { setStoredTokenIgnored } from './authHeaders';
import { AUTH_CLEAR_PENDING_KEY, INSTALL_MARKER_KEY, removeAuthKeys, withStorageRetry, setLocalWithRetry, removeLocalWithRetry } from './storage';

/** 读出错返回 undefined（不知道），和「没有」（null）分开。偶发出错先重试：一次读错就会让这次运行判断不清是不是新装 */
const probeLocal = async (key: string): Promise<string | null | undefined> => {
  try {
    return await withStorageRetry(() => AsyncStorage.getItem(key));
  } catch {
    return undefined;
  }
};

/** 写成功返回 true（setLocal 吞掉了错误，这里要知道记号到底写没写上）。偶发出错先重试 */
const trySetLocal = async (key: string, value: string): Promise<boolean> => {
  try {
    await withStorageRetry(() => AsyncStorage.setItem(key, value));
    return true;
  } catch {
    return false;
  }
};

/** 这次启动不用钥匙串里的凭证（不删：下次启动再判断），按访客启动 */
const signedOutThisRun = (): 'signed-out' => {
  setStoredTokenIgnored(true);
  return 'signed-out';
};

/** 不知道是不是新装：这次不用凭证，访客 ID 也只放内存（写进去下次会被当成老版本升级，见 guestIdentity） */
const installUnknownThisRun = (): 'signed-out' => {
  keepNewGuestIdInMemoryThisRun();
  return signedOutThisRun();
};

/**
 * 返回 'signed-out' 表示这次启动不能用钥匙串里的凭证（按访客启动，本次运行也不再读它）；'ok' 照常读凭证。
 *
 * 1. 新装（含卸载后重装）：iOS 卸载不清钥匙串，AsyncStorage 却清了。没有安装标记、也没有访客 ID
 *    才算新装：上次安装留下的凭证一律不用，按访客启动，并删掉。顺序是先记「待清理」、再删、最后写安装标记：
 *    中途被杀掉或某一步写失败，下次启动要么还没有安装标记（重新判断），要么有待清理记号（重删），
 *    不会出现「有安装标记、没有待清理记号、旧凭证还在」。老版本升级上来的有访客 ID，不删。
 * 2. 上次退出时凭证没删掉（记了 AUTH_CLEAR_PENDING_KEY）：先重删，删掉了才撤记号；删不掉就本次忽略。
 * 3. 存储读出错，不知道是不是新装、有没有待清理：这次不用凭证，也不删（当成新装会把合法的登录删掉）。
 */
export const prepareStoredAuth = async (): Promise<'signed-out' | 'ok'> => {
  const installed = await probeLocal(INSTALL_MARKER_KEY);
  if (installed === undefined) return installUnknownThisRun();
  if (installed === null) {
    const guest = await probeStoredGuestId();
    if (guest === 'unknown') return installUnknownThisRun();
    if (guest === 'absent') {
      setStoredTokenIgnored(true);
      const pendingSaved = await trySetLocal(AUTH_CLEAR_PENDING_KEY, '1');
      const removed = await removeAuthKeys();
      if (removed) await removeLocalWithRetry(AUTH_CLEAR_PENDING_KEY);
      // 删掉了，或者记下了下次再删，才算处理完这次新装，再写安装标记。都没做到：下次启动还要当新装处理，
      // 这次的访客 ID 只放内存（写进去的话下次会被当成老版本升级，用上钥匙串里上次安装的凭证）。
      // 处理完了只是标记写不上：访客 ID 照常保存。下次启动看到「有访客 ID、没有安装标记」按升级处理、补写标记，
      // 旧凭证已经删了，或者有待清理记号、会先删掉
      if (!(removed || pendingSaved)) {
        keepNewGuestIdInMemoryThisRun();
        return 'signed-out';
      }
      await trySetLocal(INSTALL_MARKER_KEY, '1');
      return 'signed-out';
    }
    await setLocalWithRetry(INSTALL_MARKER_KEY, '1');
  }
  const pending = await probeLocal(AUTH_CLEAR_PENDING_KEY);
  if (pending === undefined) return signedOutThisRun();
  if (pending) {
    if (await removeAuthKeys()) {
      await removeLocalWithRetry(AUTH_CLEAR_PENDING_KEY);
    } else {
      setStoredTokenIgnored(true);
    }
    return 'signed-out';
  }
  return 'ok';
};
