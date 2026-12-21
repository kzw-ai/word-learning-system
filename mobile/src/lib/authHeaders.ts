// 源文件：src/lib/authHeaders.ts（网页版）。RN 版：token/guest id 从 SecureStore/AsyncStorage 读，
// 因此 getAuthHeaders 是异步的（网页版 localStorage 是同步的）。
import { readSecureWithRetry } from './storage';
import { isGuestId, storedGuestId } from './guestIdentity';

const TOKEN_STORAGE_KEY = 'session_token';

// 「Keep me signed in for 7 days」关掉时，token 仅驻留内存，App 冷启后自动失效
let inMemoryToken: string | null = null;
let inMemoryUsername: string | null = null;
// 退出后钥匙串里的旧凭证若没删掉，本次运行期间不再读它（下次登录写入新凭证时解除）
let storedTokenIgnored = false;
export interface AuthStateSnapshot {
  readonly authEpoch: number;
  readonly transitioning: boolean;
}

// 当前生效的用户身份、认证代次与切换过渡态（由 LearningContext 同步维护），供 TimeTracker 等异步后台任务在发请求前校验身份未切换
let activeAuthUserId: string | null = null;
let authEpoch = 0;
let authTransitionDepth = 0;
let authStateSnapshot: AuthStateSnapshot = { authEpoch: 0, transitioning: false };

type AuthStateListener = () => void;
const authStateListeners = new Set<AuthStateListener>();

const commitAuthState = () => {
  const nextTransitioning = authTransitionDepth > 0;
  if (
    authStateSnapshot.authEpoch === authEpoch &&
    authStateSnapshot.transitioning === nextTransitioning
  ) {
    return;
  }
  authStateSnapshot = { authEpoch, transitioning: nextTransitioning };
  authStateListeners.forEach(listener => listener());
};

export const getAuthEpoch = (): number => authEpoch;


/** 是否正处于认证清理/切换过渡期（凭证可能已删除或部分写入，禁止新旧后台任务发业务请求） */
export const isAuthTransitioning = (): boolean => authTransitionDepth > 0;

/** 返回稳定的不可变认证快照，供 useSyncExternalStore 订阅 */
export const getAuthStateSnapshot = (): AuthStateSnapshot => authStateSnapshot;

/** 订阅认证代次与过渡态变化（任一 authEpoch 递增或过渡态切换均通知） */
export const subscribeAuthState = (listener: AuthStateListener): (() => void) => {
  authStateListeners.add(listener);
  return () => {
    authStateListeners.delete(listener);
  };
};

/** 同步递增认证代次（立刻作废所有在途旧身份任务） */
export const bumpAuthEpoch = (): number => {
  authEpoch += 1;
  commitAuthState();
  return authEpoch;
};

/**
 * 标记认证凭证进入清理/切换过渡期：
 * - 进入时同步递增 authEpoch 并递增过渡计数，立刻作废旧任务且阻断期间新建 tracker；
 * - 返回的结束回调幂等（只生效一次），结束时递减计数并再次递增 authEpoch，杜绝过渡期产物复活；
 * - 每次代次或过渡态变更都会更新不可变快照并通知订阅方，避免 React 批量更新吞掉快速 false->true->false 过渡。
 */
export const beginAuthTransition = (): (() => void) => {
  authTransitionDepth += 1;
  authEpoch += 1;
  commitAuthState();
  let finished = false;
  return () => {
    if (finished) return;
    finished = true;
    authTransitionDepth = Math.max(0, authTransitionDepth - 1);
    authEpoch += 1;
    commitAuthState();
  };
};

export const setActiveAuthUserId = (userId: string | null) => {
  const next = userId && userId.trim() ? userId.trim() : null;
  if (next !== activeAuthUserId) {
    authEpoch += 1;
    activeAuthUserId = next;
    commitAuthState();
  }
};

export const getActiveAuthUserId = (): string | null => activeAuthUserId;

let signInCount = 0;
let lastSignInUserId: string | null = null;
/**
 * 登录开始写这次的凭证（同一账号重新登录也算）。排在它之前发起、还没开始做的退出不能再把它清掉，见 LearningContext 的 clearAuth。
 * 记下登的是哪个账号：凭证还在写的时候，生效的身份还没换过来
 */
export const noteSignIn = (userId: string) => {
  signInCount += 1;
  lastSignInUserId = userId;
};
export const getSignInCount = (): number => signInCount;
export const getLastSignInUserId = (): string | null => lastSignInUserId;

/**
 * 记下现在这次登录（生效的身份和登录次数），之后还是同一次登录时返回真。期间退回了访客、换了账号、重新登录（同一个账号也算）
 * 都算换了；别处的清理做完、结束过渡时改了认证代次不算（按代次判断的话，学习者后来点的退出会被吞掉）
 */
export const snapshotSignIn = (): (() => boolean) => {
  const count = signInCount;
  const owner = activeAuthUserId;
  return () => signInCount === count && activeAuthUserId === owner;
};

export const setInMemorySession = (token: string | null, username: string | null = null) => {
  inMemoryToken = token;
  inMemoryUsername = username;
};

/** 退出时凭证没删掉：忽略钥匙串里的旧 token。登录成功后传 false 恢复 */
export const setStoredTokenIgnored = (ignored: boolean) => {
  storedTokenIgnored = ignored;
};

export const getInMemoryUsername = (): string | null => inMemoryUsername;

/**
 * 登录用户的 session token；没有则为 null。
 * 钥匙串这会儿读不出来（设备锁着等）时抛错，不返回 null：当成没登录，请求就改用访客身份发出去，
 * 登录用户的作答会写进访客，认证代次也没变，各处的身份核对都拦不住。让这次请求失败，调用方按网络错误处理
 */
export const getSessionToken = async (): Promise<string | null> => {
  if (inMemoryToken) return inMemoryToken;
  if (storedTokenIgnored) {
    // 这次不用钥匙串里的凭证，身份却是登录账号（不该出现：登录存好凭证会解除这个开关）：让请求失败，不改按访客发。
    // 按访客发的话界面、请求体是账号，请求头是访客，补传会被当成别人的会话拒收、删掉作答。
    // 正在切换身份（退出时凭证没删掉、正退回访客）时不算：这时的业务请求本来就不发，登录请求不需要账号凭证
    if (activeAuthUserId && !isGuestId(activeAuthUserId) && authTransitionDepth === 0) {
      throw new Error('Couldn’t read the saved sign-in');
    }
    return null;
  }
  // 当前身份是访客：不读钥匙串（访客没有登录凭证；钥匙串偶发读错时，访客的请求、登录请求也不至于跟着失败）。
  // 登录时先写钥匙串、再换身份，换之前按访客发，和界面一致
  if (activeAuthUserId && isGuestId(activeAuthUserId)) return null;
  // 偶发读错先重试（每个请求拼请求头都要读，一次读错这次请求就失败）
  const token = await readSecureWithRetry(TOKEN_STORAGE_KEY);
  if (token === undefined) throw new Error('Couldn’t read the saved sign-in');
  // 当前是登录账号，钥匙串却读出「没有」：安卓密钥失效、解密失败时 SecureStore 不报错、直接给 null。
  // 当成没登录会改用访客身份发请求（账号的作答写进访客），同样让这次请求失败
  if (token === null && activeAuthUserId && !isGuestId(activeAuthUserId)) {
    throw new Error('Couldn’t read the saved sign-in');
  }
  return token;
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

/**
 * 业务请求携带 X-Session-Token 却收到 401 时，统一通知 LearningContext 清理过期登录态。
 * sentEpoch：拿请求头时的认证代次（拿的过程中身份变了的传 -1）。之后退出、换号、重新登录过的，这个 401 是上一个身份的，
 * 不通知（否则会算到现在的身份头上，多问一次校验）
 */
export const notifyIfUnauthorized = (url: string, headers: Record<string, string>, status: number, sentEpoch: number) => {
  if (status !== 401) return;
  if (sentEpoch !== authEpoch) return;
  const sentToken = headers['X-Session-Token'];
  if (!sentToken) return;
  const isAuthEndpoint =
    url.includes('/api/auth/login') ||
    url.includes('/api/auth/register') ||
    url.includes('/api/auth/logout') ||
    // 校验接口自己的结果由校验处理；它回 401（网关）再去触发校验，就成了自己触发自己
    url.includes('/api/auth/validate');
  if (!isAuthEndpoint) {
    unauthorizedHandler?.(sentToken);
  }
};
