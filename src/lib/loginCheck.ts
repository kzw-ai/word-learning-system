import { getSessionToken } from './authHeaders';

/**
 * 页面开着的时候登录可能失效（过期、在别的设备上退出了）。后端这时把请求按访客认人，带身份的写入被拒（401、403），
 * 页面以前只提示「检查网络」，要切走再切回、还得隔够 10 分钟才查出是登录失效。带着登录凭证的请求被拒时发这个事件，
 * LearningContext 收到后马上查一次登录（有防重和最小间隔），确实失效了就盖上「登录已过期」的提示（同 App）。
 */
export const LOGIN_CHECK_EVENT = 'learning:login-check';

/** 这次请求带着登录凭证（X-Session-Token）、被服务器以 401、403 拒绝：请求查一次登录。登录、退出这些接口自己处理，不算 */
export const noteRejectedRequest = (status: number, url: string, sentToken: string | null | undefined) => {
  if (typeof window === 'undefined' || !sentToken || (status !== 401 && status !== 403)) return;
  if (/(^|\/)api\/auth\//.test(url)) return;
  // 本页已经换了凭证（重新登录、退出）：被拒的是旧凭证，不用查
  if (getSessionToken() !== sentToken) return;
  window.dispatchEvent(new Event(LOGIN_CHECK_EVENT));
};
