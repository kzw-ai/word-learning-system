import type { ExerciseSetResponse, RecentSessionSummary, UserProfileSummary, WordResponse, WordSummary } from './types';
import { getAuthHeaders } from './authHeaders';
import { fetchWithTimeout } from './fetchWithTimeout';
import { noteRejectedRequest } from './loginCheck';
import type { Level } from './levels';
import { hideGuestId } from './selfPath';

const getDefaultBase = () => {
  const envBase = process.env.NEXT_PUBLIC_API_BASE_URL ?? process.env.API_BASE_URL;
  if (envBase !== undefined && envBase !== '') {
    return envBase.replace(/\/$/, '');
  }
  // In browser: use relative paths (same domain, proxied by Nginx)
  // On server (SSR): use direct backend URL
  if (typeof window !== 'undefined') {
    return '';
  }
  return 'http://localhost:5004';
};
const DEFAULT_BASE = getDefaultBase();
const STORAGE_KEY = 'learningSystem.apiBaseUrl';

let runtimeOverride: string | null = null;

const sanitizeBaseUrl = (value: string) => value.replace(/\/$/, '');

export const getDefaultApiBaseUrl = () => DEFAULT_BASE;

export const setApiBaseUrlOverride = (value: string | null) => {
  runtimeOverride = value ? sanitizeBaseUrl(value) : null;
  if (typeof window !== 'undefined') {
    // 浏览器禁用了网站存储时 localStorage 一访问就抛错：开发用的地址覆盖存不下就算了，不能让页面跟着崩
    try {
      if (runtimeOverride) {
        window.localStorage.setItem(STORAGE_KEY, runtimeOverride);
      } else {
        window.localStorage.removeItem(STORAGE_KEY);
      }
    } catch {
      // 忽略
    }
  }
};

const readStoredBaseUrl = () => {
  if (typeof window === 'undefined') {
    return runtimeOverride;
  }

  if (runtimeOverride) {
    return runtimeOverride;
  }

  let stored: string | null = null;
  try {
    stored = window.localStorage.getItem(STORAGE_KEY);
  } catch {
    stored = null;
  }
  if (stored) {
    runtimeOverride = sanitizeBaseUrl(stored);
    return runtimeOverride;
  }

  return null;
};

export const getApiBaseUrl = () => readStoredBaseUrl() ?? DEFAULT_BASE;

export const buildApiUrl = (path: string) => {
  const baseUrl = getApiBaseUrl();
  if (!path) {
    return baseUrl;
  }
  if (path.startsWith('http://') || path.startsWith('https://')) {
    return path;
  }
  const normalized = path.startsWith('/') ? path : `/${path}`;
  return `${baseUrl}${normalized}`;
};

export const fetchJson = async <T>(path: string, init?: RequestInit): Promise<T> => {
  const target = hideGuestId(path);
  const headers: Record<string, string> = {
    ...getAuthHeaders(),
    ...target.headers,
    ...(init?.headers as Record<string, string> | undefined),
  };
  // 不用浏览器缓存的：访客的网址都一样，留着的可能是上一个访客的（后端也说了 no-store，这里再保一层）。
  // 带超时：取题、到期列表、学习位置这些请求挂住时，页面会一直停在加载或「检查中」
  const response = await fetchWithTimeout(buildApiUrl(target.path), { cache: 'no-store', ...init, headers });
  // 带着登录凭证被拒：可能是登录在页面开着时失效了，马上查一次（见 loginCheck）
  noteRejectedRequest(response.status, path, headers['X-Session-Token']);
  if (!response.ok) {
    // 带上状态码：调用方据此区分「过一会儿再试」（5xx、超时）和「再试也没用」（其余 4xx），见 isPermanentHttpError
    throw Object.assign(new Error(`Request failed with status ${response.status}`), { status: response.status });
  }
  return response.json() as Promise<T>;
};

/** 出错的 HTTP 状态码；断网、超时、响应不对等没有状态码的为 null */
export const httpStatus = (error: unknown): number | null => {
  const status = (error as { status?: unknown } | null)?.status;
  return typeof status === 'number' ? status : null;
};

/** 再发一次也不会成功的出错：服务器明确说这次请求的内容不能接受（400、413、422）。别的 4xx 不算：401、403 是登录或身份
 * 的问题（重新登录的还是同一个人），404、405、409 在部署切换时也可能短暂出现，408、429 是让过一会儿再来 */
export const isPermanentHttpError = (error: unknown): boolean => {
  const status = httpStatus(error);
  return status === 400 || status === 413 || status === 422;
};

export const fetchWord = (wordId: number | string) => fetchJson<WordResponse>(`/word/${wordId}`);

export const fetchWords = () => fetchJson<WordSummary[]>('/words');

export const fetchWordExercises = async (
  wordId: number | string,
  params?: { limit?: number; options?: number; quiet?: boolean }
) => {
  // can：这个前端认得的新题，后两种只有五级的词有。没说的（旧版 App）后端只给论文的三种
  const searchParams = new URLSearchParams({ can: 'listen,part,order,sentence,typed' });
  if (params?.limit) {
    searchParams.set('limit', String(params.limit));
  }
  if (params?.options) {
    searchParams.set('options', String(params.options));
  }
  // 现在不方便听：不出听音题（见 src/lib/exercise/quiet.ts）
  if (params?.quiet) {
    searchParams.set('quiet', '1');
  }

  // 带上身份：学习期的复习只出还需复习的题型，后端要认得出是谁。
  // fetchJson 已统一附带 getAuthHeaders()（登录用户 X-Session-Token、访客 X-Guest-Id），
  // 无需在此手写；此前因 authClient↔apiClient 循环依赖才手写，现已抽到 authHeaders。
  const result = await fetchJson<{ success: boolean; data: ExerciseSetResponse; error?: string }>(
    `/api/learning/word/${wordId}/exercises?${searchParams}`,
    { credentials: 'include' }
  );

  if (!result.success || !result.data) {
    throw new Error(result.error || 'Failed to fetch exercises');
  }

  return result.data;
};

export const fetchUsers = async (params?: { limit?: number; search?: string }) => {
  const searchParams = new URLSearchParams();
  if (params?.limit) {
    searchParams.set('limit', String(params.limit));
  }
  if (params?.search) {
    searchParams.set('search', params.search);
  }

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
  if (params?.limit) {
    searchParams.set('limit', String(params.limit));
  }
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
  /** 这份位置是哪个来源（页面、一次打开的 App）的第几次保存 */
  client?: string | null;
  seq?: number | null;
}

/** 学习位置接口的响应带着服务器此刻的毫秒数：据此估计本机时钟和服务器差多少（见 LearningSessionContext） */
export interface WithServerTime {
  serverNow?: number;
}

export const fetchLearningState = async (userId: string): Promise<{ state: LearningStateData } & WithServerTime> => {
  const result = await fetchJson<{ success: boolean; data: LearningStateData; error?: string } & WithServerTime>(
    `/api/users/${userId}/learning-state`
  );
  // 没有位置对象的（部署切换中、中间层出错）不算取到：按可重试的出错处理，各页不会在没见到服务器位置时就自动记
  if (!result || result.success !== true || !result.data || typeof result.data !== 'object' || Array.isArray(result.data) ||
      !('wordId' in result.data) || !('module' in result.data)) {
    throw new Error(result?.error || 'Failed to fetch learning state');
  }
  return { state: result.data, serverNow: typeof result.serverNow === 'number' ? result.serverNow : undefined };
};

/** 这一次保存的来历：记下的时刻（本机 Date.now()）、发出它的来源（这个页面）、它是这个来源的第几次保存，
 * 记下时本机位置依据的服务器版本号，以及按服务器时钟校正过的操作时刻 */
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
  origin?: SaveOrigin
): Promise<SaveLearningStateResult> => {
  // 「多久以前」在发出前一刻才算（请求头是同步读的，下面到 fetch 之间不会停下来）
  const body = origin
    ? {
        ...state, clientId: origin.clientId, seq: origin.seq, ageMs: Math.max(0, Date.now() - origin.recordedAt),
        ...(origin.baseVersion !== undefined ? { baseVersion: origin.baseVersion } : {}),
        ...(origin.actionAt !== undefined ? { actionAt: origin.actionAt } : {})
      }
    : state;
  const result = await fetchJson<{
    success: boolean; applied?: boolean; conflict?: boolean; version?: number; state?: LearningStateData; error?: string;
  } & WithServerTime>(
    `/api/users/${userId}/learning-state`,
    {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    }
  );
  // 说不清写没写入的（没有 applied）不算确认：按可重试的出错处理，这次保存留着再发（服务器按来源和顺序号去重）
  if (!result || result.success !== true || typeof result.applied !== 'boolean') {
    throw new Error(result?.error || 'Failed to save learning state');
  }
  const serverState = result.state && typeof result.state === 'object' && !Array.isArray(result.state) &&
    'wordId' in result.state && 'module' in result.state ? result.state : undefined;
  const conflict = result.applied === false && result.conflict === true;
  // 新后端没写入（判输、早就判过）时都带服务器那份：带了新协议的字段却没有有效位置（中间层出错），按可重试的出错处理，
  // 再发一次（服务器已经判过，会带回它的那份）。旧后端判输只回 applied:false，照旧当作判过了
  const newProtocol = 'conflict' in result || 'state' in result || result.version !== undefined || result.serverNow !== undefined;
  if (!result.applied && newProtocol && !serverState) throw new Error('The learning state save was not applied and came without the server state');
  return {
    applied: result.applied,
    conflict,
    version: typeof result.version === 'number' ? result.version : undefined,
    state: serverState,
    serverNow: typeof result.serverNow === 'number' ? result.serverNow : undefined
  };
};

/** 学习者选等级。之后推荐的新词、首页进度只看这一级。词库里还没有五级的词时，存五级会被拒（400） */
export const saveHskLevel = async (userId: string, level: Level): Promise<void> => {
  const result = await fetchJson<{ success: boolean; error?: string }>(
    `/api/users/${userId}/hsk-level`,
    {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ level })
    }
  );
  if (!result.success) {
    throw new Error(result.error || 'Failed to save level');
  }
};
