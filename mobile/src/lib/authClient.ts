// 源文件：src/lib/authClient.ts（网页版）。RN 版：去掉 keepalive，其余结构照搬，
// 并增加 401 登录过期全局回调避免凭证失效后静默丢记录。
// 不带 Cookie（credentials: 'omit'）：Expo SDK 58 的 fetch 默认 credentials: 'include'，会存下登录时后端
// 下发的 session_token Cookie 并自动带上。断网时退出，服务器没清掉这个 Cookie，之后访客的请求仍会被
// 后端按 Cookie 认成原账号。App 只用请求头里的 token / guest id 表明身份。
import { buildApiUrl } from './apiClient';
import { getAuthEpoch, getAuthHeaders, isAuthTransitioning, notifyIfUnauthorized, registerUnauthorizedHandler } from './authHeaders';
import { fetchWithTimeout } from './fetchWithTimeout';
import { withTimeout } from './withTimeout';

const AUTH_HEADERS_TIMEOUT_MS = 10_000;

export { registerUnauthorizedHandler };

/** 带 expectedAuthEpoch 的请求没发出去时抛的错：读请求头之前或之后身份切换了（请求没有发出） */
export const AUTH_SESSION_CHANGED = 'Auth session changed';
export const isAuthSessionChanged = (error: unknown): boolean =>
  error instanceof Error && error.message === AUTH_SESSION_CHANGED;

export interface AuthenticatedRequestInit extends RequestInit {
  /** 若提供，则在读完认证头之后、实际发出 fetch 前再次校验认证代次未变，防止切身份/clearAuth 中途错配凭证 */
  expectedAuthEpoch?: number;
  /** 不带身份请求头（不读凭证、访客 ID）：登录着注册另一个账号时用，服务器不会把哪个访客并进新账号 */
  withoutIdentity?: boolean;
}

/** 带认证的 fetch：自动加 X-Session-Token / X-Guest-Id 请求头 */
export async function authenticatedFetch(
  url: string,
  options: AuthenticatedRequestInit = {}
): Promise<Response> {
  const { expectedAuthEpoch, withoutIdentity, ...fetchOptions } = options;
  if (expectedAuthEpoch !== undefined && (isAuthTransitioning() || getAuthEpoch() !== expectedAuthEpoch)) {
    throw new Error(AUTH_SESSION_CHANGED);
  }

  // 拿请求头前后的认证代次：拿的过程中身份变了（不知道拿到的是哪个身份的凭证）记 -1，这次的 401 不通知
  const epochBefore = getAuthEpoch();
  // 读凭证（安全存储）也有时限（同 apiClient）：卡住不回来时按出错处理，不然请求一直不发也不结束，页面一直等着
  const authHeaders = withoutIdentity
    ? {}
    : await withTimeout(getAuthHeaders(), AUTH_HEADERS_TIMEOUT_MS, 'Reading the sign-in timed out');
  const sentEpoch = getAuthEpoch() === epochBefore ? epochBefore : -1;
  if (expectedAuthEpoch !== undefined && (isAuthTransitioning() || getAuthEpoch() !== expectedAuthEpoch)) {
    throw new Error(AUTH_SESSION_CHANGED);
  }

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...authHeaders,
    ...((fetchOptions.headers as Record<string, string>) || {}),
  };

  const response = await fetchWithTimeout(buildApiUrl(url), {
    ...fetchOptions,
    headers,
    credentials: 'omit',
  });

  notifyIfUnauthorized(url, headers, response.status, sentEpoch);
  return response;
}

export async function authenticatedGet(url: string): Promise<Response> {
  return authenticatedFetch(url, { method: 'GET' });
}

export async function authenticatedPost(url: string, data: unknown): Promise<Response> {
  return authenticatedFetch(url, { method: 'POST', body: JSON.stringify(data) });
}

export async function authenticatedPut(url: string, data: unknown): Promise<Response> {
  return authenticatedFetch(url, { method: 'PUT', body: JSON.stringify(data) });
}

export async function authenticatedDelete(url: string): Promise<Response> {
  return authenticatedFetch(url, { method: 'DELETE' });
}

/** 上报用户有没有照推荐去学。只用于统计：不等待、失败不影响学习流程。 */
export function sendRecommendationFeedback(
  userId: string,
  recommendationId: number | null | undefined,
  accepted: boolean,
  actualChoice: string
): void {
  if (!recommendationId) return;
  authenticatedFetch('/api/adaptive/feedback', {
    method: 'POST',
    body: JSON.stringify({ userId, recommendationId, accepted, actualChoice }),
  }).catch(() => {
    /* 统计数据，丢了不影响使用 */
  });
}
