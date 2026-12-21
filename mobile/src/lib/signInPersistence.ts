// 登录成功后保存凭证（从登录页抽出来，便于和冷启动的 prepareStoredAuth 一起单测）。
import { noteSignIn, setInMemorySession, setStoredTokenIgnored } from './authHeaders';
import { allowGuestIdPersistenceNow } from './guestIdentity';
import {
  AUTH_CLEAR_PENDING_KEY,
  INSTALL_MARKER_KEY,
  removeAuthKeys,
  removeLocalWithRetry,
  setLocalWithRetry,
  setSecureWithRetry,
} from './storage';

export interface SignInCredentials {
  session_token: string;
  user_id: string;
  username: string;
}

/**
 * 保存这次登录的凭证，返回下次打开 App 还能不能保持登录。
 *
 * 勾了「保持登录 7 天」：先记下待清理记号，再写三项凭证、补安装标记（启动时没能写上的话），最后才撤掉记号。
 * 中途哪一步没做成（或者 App 在中途被杀掉），下次启动看到待清理记号会把写了一半的凭证删掉（见 prepareStoredAuth），
 * 不会出现「拼凑的一份」，也不会出现「告诉学习者下次要重新登录，冷启动却还登着」。
 *
 * 没勾、或者没保存住：只保留内存凭证，这次能用，冷启后退出登录。写了一半的凭证、以前的旧凭证都删掉，
 * 免得下次启动读到旧账号或拼凑的一份；删不掉就本次不读钥匙串（内存凭证优先，不受影响），记下下次启动先重删
 * （第一步已经记下的待清理记号也还在）。
 */
export const persistSignIn = async (data: SignInCredentials, keepSignedIn: boolean): Promise<boolean> => {
  noteSignIn(data.user_id);
  let saved = false;
  if (keepSignedIn) {
    setInMemorySession(null, null);
    saved =
      (await setLocalWithRetry(AUTH_CLEAR_PENDING_KEY, '1')) &&
      (await setSecureWithRetry('session_token', data.session_token)) &&
      (await setSecureWithRetry('user_id', data.user_id)) &&
      (await setSecureWithRetry('username', data.username)) &&
      (await setLocalWithRetry(INSTALL_MARKER_KEY, '1')) &&
      (await removeLocalWithRetry(AUTH_CLEAR_PENDING_KEY));
  }
  if (saved) {
    setStoredTokenIgnored(false);
    // 钥匙串里是这次的凭证、安装标记也写好了：启动时没能判断安装状态、只放内存的访客 ID 可以存了（见 guestIdentity）
    allowGuestIdPersistenceNow();
    return true;
  }
  if (await removeAuthKeys()) {
    await removeLocalWithRetry(AUTH_CLEAR_PENDING_KEY);
    // 钥匙串已经清空：补上安装标记，下次启动不会再当成新装处理
    if (await setLocalWithRetry(INSTALL_MARKER_KEY, '1')) allowGuestIdPersistenceNow();
  } else {
    setStoredTokenIgnored(true);
    await setLocalWithRetry(AUTH_CLEAR_PENDING_KEY, '1');
  }
  setInMemorySession(data.session_token, data.username);
  return false;
};
