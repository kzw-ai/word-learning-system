// 源文件：src/lib/authClient.ts（网页版）。RN 版：去掉 credentials/keepalive（RN 无 cookie 概念），
// 其余结构照搬，并增加 401 登录过期全局回调避免凭证失效后静默丢记录。
import { buildApiUrl } from './apiClient';
import { getAuthHeaders } from './authHeaders';

type UnauthorizedHandler = (expiredToken: string) => void;
let unauthorizedHandler: UnauthorizedHandler | null = null;

export const registerUnauthorizedHandler = (handler: UnauthorizedHandler | null) => {
  unauthorizedHandler = handler;
};

/** 带认证的 fetch：自动加 X-Session-Token / X-Guest-Id 请求头 */
export async function authenticatedFetch(
  url: string,
  options: RequestInit = {}
): Promise<Response> {
  const authHeaders = await getAuthHeaders();
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...authHeaders,
    ...((options.headers as Record<string, string>) || {}),
  };

  const response = await fetch(buildApiUrl(url), {
    ...options,
    headers,
  });

  // 登录凭证过期（401）：通知 LearningContext 清掉失效 token 并回落访客态（登录/注册/删号页自身处理 401）
  const sentToken = headers['X-Session-Token'];
  const isAuthEndpoint =
    url.startsWith('/api/auth/login') ||
    url.startsWith('/api/auth/register') ||
    url.startsWith('/api/auth/logout');
  if (response.status === 401 && sentToken && !isAuthEndpoint) {
    unauthorizedHandler?.(sentToken);
  }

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
