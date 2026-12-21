// 启动时、读登录凭证之前先做的两件清理（从 LearningContext 抽出来，便于单测）。
import AsyncStorage from '@react-native-async-storage/async-storage';
import { keepNewGuestIdInMemoryThisRun, probeStoredGuestId } from './guestIdentity';
import { setStoredTokenIgnored } from './authHeaders';
import { AUTH_CLEAR_PENDING_KEY, INSTALL_MARKER_KEY, removeAuthKeys, withStorageRetry, setLocalWithRetry, removeLocalWithRetry } from './storage';

/** 读出错返回 undefined（不知道），和「没有」（null）分开。偶发出错先重试：一次读错就会让这次运行判断不清是不是新装 */
const probeLocal = async (key: string, shouldRetry?: () => boolean): Promise<string | null | undefined> => {
  try {
    return await withStorageRetry(() => AsyncStorage.getItem(key), shouldRetry);
  } catch {
    return undefined;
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

export interface PrepareOptions {
  /**
   * 这次启动还算不算数。启动等不下去、已经按访客启动以后（见 startupIdentity），迟到的清理不再删凭证、改开关、写记号：
   * 学习者那时可能已经登录、写进了新凭证。每一步存储读写之前都核对
   */
  alive?: () => boolean;
  /** 安装状态定下了（不是新装，或者新装留下的旧凭证已经删掉、记下了下次再删）：之后新生成的访客 ID 可以写进存储 */
  onInstallSettled?: () => void;
  /** 确知这次没有该用的账号（新装：上一次安装留下的凭证不用；上次退出了、凭证待删）：不用告诉学习者「登录没读出来」 */
  onNoAccount?: () => void;
}

/**
 * 返回 'signed-out' 表示这次启动不能用钥匙串里的凭证（按访客启动，本次运行也不再读它）；'ok' 照常读凭证。
 *
 * 1. 新装（含卸载后重装）：iOS 卸载不清钥匙串，AsyncStorage 却清了。没有安装标记、也没有访客 ID
 *    才算新装：上次安装留下的凭证一律不用，按访客启动，并删掉。顺序是先记「待清理」、再删、最后写安装标记：
 *    中途被杀掉或某一步写失败，下次启动要么还没有安装标记（重新判断），要么有待清理记号（重删），
 *    不会出现「有安装标记、没有待清理记号、旧凭证还在」。老版本升级上来的有访客 ID，不删。
 * 2. 上次退出时凭证没删掉（记了 AUTH_CLEAR_PENDING_KEY）：先重删，删掉了才撤记号；删不掉就本次忽略。
 * 3. 存储读出错，不知道是不是新装、有没有待清理：这次不用凭证，也不删（当成新装会把合法的登录删掉）。
 * 这次启动不算数了（options.alive）：哪一步都不再做，返回 'signed-out'（调用方已经不用这个结果）。中途停下是安全的：
 * 安装标记、待清理记号要么还没写，要么已经写好，下次启动接着判断
 */
export const prepareStoredAuth = async ({ alive = () => true, onInstallSettled, onNoAccount }: PrepareOptions = {}): Promise<'signed-out' | 'ok'> => {
  const stopped = 'signed-out' as const;
  const installed = await probeLocal(INSTALL_MARKER_KEY, alive);
  if (!alive()) return stopped;
  if (installed === undefined) return installUnknownThisRun();
  if (installed === null) {
    const guest = await probeStoredGuestId(alive);
    if (!alive()) return stopped;
    if (guest === 'unknown') return installUnknownThisRun();
    if (guest === 'absent') {
      onNoAccount?.();
      setStoredTokenIgnored(true);
      const pendingSaved = await setLocalWithRetry(AUTH_CLEAR_PENDING_KEY, '1', alive);
      if (!alive()) return stopped;
      // 记下了待清理：之后哪一步卡住、这次没删完，下次启动也会先删旧凭证，新访客 ID 可以写进存储了
      if (pendingSaved) onInstallSettled?.();
      const removed = await removeAuthKeys(alive);
      if (!alive()) return stopped;
      if (removed) onInstallSettled?.();
      if (removed) await removeLocalWithRetry(AUTH_CLEAR_PENDING_KEY, alive);
      if (!alive()) return stopped;
      // 删掉了，或者记下了下次再删，才算处理完这次新装，再写安装标记。都没做到：下次启动还要当新装处理，
      // 这次的访客 ID 只放内存（写进去的话下次会被当成老版本升级，用上钥匙串里上次安装的凭证）。
      // 处理完了只是标记写不上：访客 ID 照常保存。下次启动看到「有访客 ID、没有安装标记」按升级处理、补写标记，
      // 旧凭证已经删了，或者有待清理记号、会先删掉
      if (!(removed || pendingSaved)) {
        keepNewGuestIdInMemoryThisRun();
        onInstallSettled?.();
        return 'signed-out';
      }
      await setLocalWithRetry(INSTALL_MARKER_KEY, '1', alive);
      return 'signed-out';
    }
    onInstallSettled?.();
    await setLocalWithRetry(INSTALL_MARKER_KEY, '1', alive);
    if (!alive()) return stopped;
  } else {
    onInstallSettled?.();
  }
  const pending = await probeLocal(AUTH_CLEAR_PENDING_KEY, alive);
  if (!alive()) return stopped;
  if (pending === undefined) return signedOutThisRun();
  if (pending) {
    onNoAccount?.();
    const removed = await removeAuthKeys(alive);
    if (!alive()) return stopped;
    if (removed) {
      await removeLocalWithRetry(AUTH_CLEAR_PENDING_KEY, alive);
    } else {
      setStoredTokenIgnored(true);
    }
    return 'signed-out';
  }
  return 'ok';
};
