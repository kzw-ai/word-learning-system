// 源文件：src/lib/authHeaders.ts（网页版）。RN 版：token/guest id 从 SecureStore/AsyncStorage 读，
// 因此 getAuthHeaders 是异步的（网页版 localStorage 是同步的）。
import { getSecure } from './storage';
import { storedGuestId } from './guestIdentity';

const TOKEN_STORAGE_KEY = 'session_token';

// 「Keep me signed in for 7 days」关掉时，token 仅驻留内存，App 冷启后自动失效
let inMemoryToken: string | null = null;
let inMemoryUsername: string | null = null;
// 当前生效的用户身份、认证代次与切换过渡态（由 LearningContext 同步维护），供 TimeTracker 等异步后台任务在发请求前校验身份未切换
let activeAuthUserId: string | null = null;
let authEpoch = 0;
let authTransitionDepth = 0;

type AuthTransitionListener = (transitioning: boolean) => void;
const authTransitionListeners = new Set<AuthTransitionListener>();

const notifyAuthTransition = (transitioning: boolean) => {
  authTransitionListeners.forEach(listener => listener(transitioning));
};

export const getAuthEpoch = (): number => authEpoch;

/** 是否正处于认证清理/切换过渡期（凭证可能已删除或部分写入，禁止新旧后台任务发业务请求） */
export const isAuthTransitioning = (): boolean => authTransitionDepth > 0;

/** 订阅认证过渡态变化（0->1 进入过渡期、1->0 彻底退出过渡期），供 useTimeTracking 在过渡结束后重建 tracker */
export const subscribeAuthTransition = (listener: AuthTransitionListener): (() => void) => {
  authTransitionListeners.add(listener);
  return () => {
    authTransitionListeners.delete(listener);
  };
};

/** 同步递增认证代次（立刻作废所有在途旧身份任务） */
export const bumpAuthEpoch = (): number => {
  authEpoch += 1;
  return authEpoch;
};

/**
 * 标记认证凭证进入清理/切换过渡期：
 * - 进入时同步递增 authEpoch 并递增过渡计数，立刻作废旧任务且阻断期间新建 tracker；
 * - 返回的结束回调幂等（只生效一次），结束时递减计数并再次递增 authEpoch，杜绝过渡期产物复活；
 * - 计数从 0->1 或 1->0 时通知订阅方。
 */
export const beginAuthTransition = (): (() => void) => {
  const wasTransitioning = authTransitionDepth > 0;
  authTransitionDepth += 1;
  authEpoch += 1;
  if (!wasTransitioning) notifyAuthTransition(true);
  let finished = false;
  return () => {
    if (finished) return;
    finished = true;
    authTransitionDepth = Math.max(0, authTransitionDepth - 1);
    authEpoch += 1;
    if (authTransitionDepth === 0) notifyAuthTransition(false);
  };
};

export const setActiveAuthUserId = (userId: string | null) => {
  const next = userId && userId.trim() ? userId.trim() : null;
  if (next !== activeAuthUserId) {
    authEpoch += 1;
    activeAuthUserId = next;
  }
};

export const getActiveAuthUserId = (): string | null => activeAuthUserId;

export const setInMemorySession = (token: string | null, username: string | null = null) => {
  inMemoryToken = token;
  inMemoryUsername = username;
};

export const getInMemoryUsername = (): string | null => inMemoryUsername;

/** 登录用户的 session token；没有则为 null */
export const getSessionToken = async (): Promise<string | null> => {
  if (inMemoryToken) return inMemoryToken;
  return getSecure(TOKEN_STORAGE_KEY);
};

/** 未登录访客的 guest id；没有则为 null */
export const getGuestId = (): Promise<string | null> => storedGuestId();

/**
 * 身份请求头：登录用户带 X-Session-Token，访客带 X-Guest-Id，都没有则为空对象。
 * RN 发请求不受浏览器跨域规则限制，也不依赖 cookie，必须靠这两个头让后端认身份。
 */
export const getAuthHeaders = async (): Promise<Record<string, string>> => {
  const token = await getSessionToken();
  if (token) return { 'X-Session-Token': token };
  const guestId = await getGuestId();
  if (guestId) return { 'X-Guest-Id': guestId };
  return {};
};

type UnauthorizedHandler = (expiredToken: string) => void;
let unauthorizedHandler: UnauthorizedHandler | null = null;

export const registerUnauthorizedHandler = (handler: UnauthorizedHandler | null) => {
  unauthorizedHandler = handler;
};

/** 业务请求携带 X-Session-Token 却收到 401 时，统一通知 LearningContext 清理过期登录态 */
export const notifyIfUnauthorized = (url: string, headers: Record<string, string>, status: number) => {
  if (status !== 401) return;
  const sentToken = headers['X-Session-Token'];
  if (!sentToken) return;
  const isAuthEndpoint =
    url.includes('/api/auth/login') ||
    url.includes('/api/auth/register') ||
    url.includes('/api/auth/logout');
  if (!isAuthEndpoint) {
    unauthorizedHandler?.(sentToken);
  }
};
