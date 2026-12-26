// 源文件：src/lib/apiClient.ts（网页版）。RN 版：base URL 用 EXPO_PUBLIC_API_BASE_URL 或默认本地后端，
// 去掉 window/localStorage/SSR 分支，保留相对路径拼接逻辑。
import type {
  ExerciseSetResponse,
  Level,
  RecentSessionSummary,
  UserProfileSummary,
  WordResponse,
  WordSummary,
} from './types';
import { getAuthEpoch, getAuthHeaders, notifyIfUnauthorized } from './authHeaders';
import { DRAWABLE } from './exercise/drawable';
import { fetchWithTimeout } from './fetchWithTimeout';
import { withTimeout } from './withTimeout';

// 开发期（__DEV__）默认连本地后端（iOS 模拟器 127.0.0.1；安卓模拟器先 adb reverse tcp:5014 tcp:5014）；
// 正式包默认连线上，避免忘了设 EXPO_PUBLIC_API_BASE_URL 时连到用户手机的本机地址。
// 真机通过 EXPO_PUBLIC_API_BASE_URL 环境变量指到 Mac 的局域网地址。
const LOCAL_BASE = 'http://127.0.0.1:5014';
const PROD_BASE = 'https://learnchinese.kzwbelieve.top';

/** 计算默认后端地址：环境变量优先；否则开发包用本地后端、正式包用线上。 */
export const resolveDefaultBase = (dev: boolean, envBase?: string): string => {
  if (envBase && envBase !== '') return envBase.replace(/\/$/, '');
  return dev ? LOCAL_BASE : PROD_BASE;
};

const envBase = process.env.EXPO_PUBLIC_API_BASE_URL;
const DEFAULT_BASE = resolveDefaultBase(typeof __DEV__ === 'undefined' || __DEV__, envBase);

let baseUrl = DEFAULT_BASE;

export const getDefaultApiBaseUrl = () => DEFAULT_BASE;

export const setApiBaseUrl = (url: string | null) => {
  baseUrl = url && url !== '' ? url.replace(/\/$/, '') : DEFAULT_BASE;
};

export const getApiBaseUrl = () => baseUrl;

export const buildApiUrl = (path: string) => {
  if (!path) return baseUrl;
  if (path.startsWith('http://') || path.startsWith('https://')) return path;
  const normalized = path.startsWith('/') ? path : `/${path}`;
  return `${baseUrl}${normalized}`;
};

const AUTH_HEADERS_TIMEOUT_MS = 10_000;

// makeBody：请求体在拿到请求头以后、发出前一刻才生成（见 saveLearningState）；它抛出就不发。返回 undefined 是没有请求体
export const fetchJson = async <T>(path: string, init?: RequestInit, makeBody?: () => string | undefined): Promise<T> => {
  // 拿请求头前后的认证代次：拿的过程中身份变了记 -1，这次的 401 不通知（见 notifyIfUnauthorized）
  const epochBefore = getAuthEpoch();
  // 读凭证（安全存储）也有时限：卡住不回来时按出错处理，不然在途的请求一直不结束，后面的保存也一直发不出去
  const authHeaders = await withTimeout(getAuthHeaders(), AUTH_HEADERS_TIMEOUT_MS, 'Reading the sign-in timed out');
  const sentEpoch = getAuthEpoch() === epochBefore ? epochBefore : -1;
  const headers: Record<string, string> = {
    ...authHeaders,
    ...(init?.headers as Record<string, string> | undefined),
  };
  // 不带 Cookie，身份只看请求头（原因见 authClient.ts 开头）。makeBody 返回 undefined（GET 只用它核对身份）时不加 body
  const body = makeBody?.();
  const response = await fetchWithTimeout(buildApiUrl(path), {
    ...init,
    ...(body !== undefined ? { body } : {}),
    headers,
    credentials: 'omit',
  });
  notifyIfUnauthorized(path, headers, response.status, sentEpoch);
  if (!response.ok) {
    // 带上状态码：调用方据此区分「过一会儿再试」（5xx、超时）和「再试也没用」（其余 4xx），见 isPermanentHttpError
    throw Object.assign(new Error(`Request failed with status ${response.status}`), { status: response.status });
  }
  return response.json() as Promise<T>;
};

/** 出错的 HTTP 状态码；断网、超时、响应不对等没有状态码的为 null（同网页） */
export const httpStatus = (error: unknown): number | null => {
  const status = (error as { status?: unknown } | null)?.status;
  return typeof status === 'number' ? status : null;
};

/** 再发一次也不会成功的出错：服务器明确说这次请求的内容不能接受（400、413、422）。别的 4xx 不算：401、403 是登录或身份
 * 的问题（重新登录的还是同一个人），404、405、409 在部署切换时也可能短暂出现，408、429 是让过一会儿再来（同网页） */
export const isPermanentHttpError = (error: unknown): boolean => {
  const status = httpStatus(error);
  return status === 400 || status === 413 || status === 422;
};

/** 拿到请求头以后、发出前一刻再核对一次：读安全存储里的凭证是异步的，这期间可能退出、换了号。不是这个身份了就不发 */
const sendOnlyIf = (canSend?: () => boolean) => {
  if (canSend && !canSend()) throw new Error('The signed-in identity changed before the request was sent');
};

export const fetchWord = (wordId: number | string) => fetchJson<WordResponse>(`/word/${wordId}`);

export const fetchWords = () => fetchJson<WordSummary[]>('/words');

export const fetchWordExercises = async (
  wordId: number | string,
  params?: { limit?: number; options?: number; quiet?: boolean }
) => {
  const searchParams = new URLSearchParams();
  // can：这个 App 画得出的新题。没说的后端只给论文的三种
  if (DRAWABLE.length) searchParams.set('can', DRAWABLE.join(','));
  if (params?.limit) searchParams.set('limit', String(params.limit));
  if (params?.options) searchParams.set('options', String(params.options));
  // 现在不方便听：不出听音题（见 exercise/quiet.ts）
  if (params?.quiet) searchParams.set('quiet', '1');
  const query = searchParams.toString();
  const suffix = query ? `?${query}` : '';
  const result = await fetchJson<{ success: boolean; data: ExerciseSetResponse; error?: string }>(
    `/api/learning/word/${wordId}/exercises${suffix}`
  );
  if (!result.success || !result.data) {
    throw new Error(result.error || 'Failed to fetch exercises');
  }
  return result.data;
};

export const fetchUsers = async (params?: { limit?: number; search?: string }) => {
  const searchParams = new URLSearchParams();
  if (params?.limit) searchParams.set('limit', String(params.limit));
  if (params?.search) searchParams.set('search', params.search);
  const query = searchParams.toString();
  const suffix = query ? `?${query}` : '';
  const result = await fetchJson<{ success: boolean; data: UserProfileSummary[]; error?: string }>(
    `/api/users${suffix}`
  );
  if (!result.success || !Array.isArray(result.data)) {
    throw new Error(result.error || 'Failed to fetch users');
  }
  return result.data;
};

export const fetchRecentSessions = async (userId: string, params?: { limit?: number }) => {
  const searchParams = new URLSearchParams();
  if (params?.limit) searchParams.set('limit', String(params.limit));
  const query = searchParams.toString();
  const suffix = query ? `?${query}` : '';
  const result = await fetchJson<{ success: boolean; data: RecentSessionSummary[]; error?: string }>(
    `/api/users/${userId}/sessions/recent${suffix}`
  );
  if (!result.success || !Array.isArray(result.data)) {
    throw new Error(result.error || 'Failed to fetch recent sessions');
  }
  return result.data;
};

// 学习状态持久化（跨设备恢复）
export interface LearningStateData {
  wordId?: number | null;
  word?: string | null;
  module?: string | null;
  vksLevel?: string | null;
  recommendationId?: number | null;
  /** 服务器返回的是这份位置的操作时刻（服务器时钟） */
  lastUpdated?: string | null;
  /** 服务器上这份位置的版本号（每写入一次往后走）。本机位置记下它依据的是哪一版，保存时带上（SaveOrigin.baseVersion） */
  version?: number;
  /** 这份位置是哪个来源（一次打开的 App、一个网页）的第几次保存 */
  client?: string | null;
  seq?: number | null;
}

/** 学习位置接口的响应带着服务器此刻的毫秒数：据此估计本机时钟和服务器差多少（见 LearningSessionContext） */
export interface WithServerTime {
  serverNow?: number;
}

/** canSend：拿到请求头以后、发出前核对身份（见 sendOnlyIf） */
export const fetchLearningState = async (
  userId: string, canSend?: () => boolean
): Promise<{ state: LearningStateData } & WithServerTime> => {
  const result = await fetchJson<{ success: boolean; data: LearningStateData; error?: string } & WithServerTime>(
    `/api/users/${userId}/learning-state`, undefined, canSend ? () => { sendOnlyIf(canSend); return undefined; } : undefined
  );
  // 没有位置对象的（部署切换中、中间层出错）不算取到：按可重试的出错处理（同网页）
  if (!result || result.success !== true || !result.data || typeof result.data !== 'object' || Array.isArray(result.data) ||
      !('wordId' in result.data) || !('module' in result.data)) {
    throw new Error(result?.error || 'Failed to fetch learning state');
  }
  return { state: result.data, serverNow: typeof result.serverNow === 'number' ? result.serverNow : undefined };
};

/** 这一次保存的来历：记下的时刻（本机 Date.now()）、发出它的来源（这次打开的 App）、它是这个来源的第几次保存，
 * 记下时本机位置依据的服务器版本号，以及按服务器时钟校正过的操作时刻（同网页） */
export interface SaveOrigin {
  recordedAt: number;
  clientId: string;
  seq: number;
  baseVersion?: number;
  actionAt?: number;
}

/** 保存的结果。applied：写入了。conflict：这次是新的保存，但服务器判定库里另一个来源的那份更晚，没写入；
 * 都为假是这次保存已经判过（重放）。state 是服务器上现在的位置（同 fetchLearningState），旧后端没有 */
export interface SaveLearningStateResult extends WithServerTime {
  applied: boolean;
  conflict: boolean;
  version?: number;
  state?: LearningStateData;
}

/** 服务器据 origin 定先后（判过的不再判；同一个来源按顺序号；记下时依据的正是库里那一版的写；互相没见过的比操作时刻）。
 * 不给 origin 的（清空学习位置）按「刚记下」处理 */
export const saveLearningState = async (
  userId: string,
  state: Partial<LearningStateData>,
  origin?: SaveOrigin,
  canSend?: () => boolean
): Promise<SaveLearningStateResult> => {
  const result = await fetchJson<{
    success: boolean; applied?: boolean; conflict?: boolean; version?: number; state?: LearningStateData; error?: string;
  } & WithServerTime>(
    `/api/users/${userId}/learning-state`,
    {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
    },
    // 「多久以前」在拿到请求头以后才算：读安全存储里的凭证是异步的，App 可能正好在这时被挂起
    () => {
      sendOnlyIf(canSend);
      return JSON.stringify(origin
        ? {
            ...state, clientId: origin.clientId, seq: origin.seq, ageMs: Math.max(0, Date.now() - origin.recordedAt),
            ...(origin.baseVersion !== undefined ? { baseVersion: origin.baseVersion } : {}),
            ...(origin.actionAt !== undefined ? { actionAt: origin.actionAt } : {}),
          }
        : state);
    }
  );
  // 说不清写没写入的（没有 applied）不算确认：按可重试的出错处理，这次保存留着再发（同网页）
  if (!result || result.success !== true || typeof result.applied !== 'boolean') {
    throw new Error(result?.error || 'Failed to save learning state');
  }
  const serverState = result.state && typeof result.state === 'object' && !Array.isArray(result.state) &&
    'wordId' in result.state && 'module' in result.state ? result.state : undefined;
  const conflict = result.applied === false && result.conflict === true;
  // 新后端没写入（判输、早就判过）时都带服务器那份：带了新协议的字段却没有有效位置（中间层出错），按可重试的出错处理，
  // 再发一次（服务器已经判过，会带回它的那份）。旧后端判输只回 applied:false，照旧当作判过了（同网页）
  const newProtocol = 'conflict' in result || 'state' in result || result.version !== undefined || result.serverNow !== undefined;
  if (!result.applied && newProtocol && !serverState) throw new Error('The learning state save was not applied and came without the server state');
  return {
    applied: result.applied,
    conflict,
    version: typeof result.version === 'number' ? result.version : undefined,
    state: serverState,
    serverNow: typeof result.serverNow === 'number' ? result.serverNow : undefined,
  };
};

/** 学习者选等级：一到四级。之后推荐的新词、首页进度只看这一级 */
export const saveHskLevel = async (userId: string, level: Level): Promise<void> => {
  const result = await fetchJson<{ success: boolean; error?: string }>(
    `/api/users/${userId}/hsk-level`,
    {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ level }),
    }
  );
  if (!result.success) {
    throw new Error(result.error || 'Failed to save level');
  }
};
