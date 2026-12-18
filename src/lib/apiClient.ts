import type { ExerciseSetResponse, RecentSessionSummary, UserProfileSummary, WordResponse, WordSummary } from './types';
import { getAuthHeaders } from './authHeaders';
import { fetchWithTimeout } from './fetchWithTimeout';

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
  // 带超时：取题、到期列表、学习位置这些请求挂住时，页面会一直停在加载或「检查中」
  const response = await fetchWithTimeout(buildApiUrl(path), {
    ...init,
    headers: {
      ...getAuthHeaders(),
      ...(init?.headers as Record<string, string> | undefined),
    },
  });
  if (!response.ok) {
    throw new Error(`Request failed with status ${response.status}`);
  }
  return response.json() as Promise<T>;
};

export const fetchWord = (wordId: number | string) => fetchJson<WordResponse>(`/word/${wordId}`);

export const fetchWords = () => fetchJson<WordSummary[]>('/words');

export const fetchWordExercises = async (
  wordId: number | string,
  params?: { limit?: number; options?: number }
) => {
  const searchParams = new URLSearchParams();
  if (params?.limit) {
    searchParams.set('limit', String(params.limit));
  }
  if (params?.options) {
    searchParams.set('options', String(params.options));
  }

  const query = searchParams.toString();
  const suffix = query ? `?${query}` : '';
  // 带上身份：学习期的复习只出还需复习的题型，后端要认得出是谁。
  // fetchJson 已统一附带 getAuthHeaders()（登录用户 X-Session-Token、访客 X-Guest-Id），
  // 无需在此手写；此前因 authClient↔apiClient 循环依赖才手写，现已抽到 authHeaders。
  const result = await fetchJson<{ success: boolean; data: ExerciseSetResponse; error?: string }>(
    `/api/learning/word/${wordId}/exercises${suffix}`,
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
  lastUpdated?: string | null;
}

export const fetchLearningState = async (userId: string): Promise<LearningStateData> => {
  const result = await fetchJson<{ success: boolean; data: LearningStateData; error?: string }>(
    `/api/users/${userId}/learning-state`
  );
  if (!result.success) {
    throw new Error(result.error || 'Failed to fetch learning state');
  }
  return result.data;
};

/** 这一次保存的来历：记下的时刻（本机 Date.now()）、发出它的来源（这个页面）、它是这个来源的第几次保存 */
export interface SaveOrigin {
  recordedAt: number;
  clientId: string;
  seq: number;
}

/** 服务器据 origin 丢掉迟到的旧写入：比库里已存的位置记得还早就不写（不盖掉另一台设备更晚记下的位置）；
 * 同一个来源的按顺序号定先后。不给 origin 的（清空学习位置）按「刚记下」处理 */
export const saveLearningState = async (
  userId: string,
  state: Partial<LearningStateData>,
  origin?: SaveOrigin
): Promise<void> => {
  // 「多久以前」在发出前一刻才算（请求头是同步读的，下面到 fetch 之间不会停下来）
  const body = origin
    ? { ...state, clientId: origin.clientId, seq: origin.seq, ageMs: Math.max(0, Date.now() - origin.recordedAt) }
    : state;
  await fetchJson<{ success: boolean; error?: string }>(
    `/api/users/${userId}/learning-state`,
    {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    }
  );
};

/** 学习者选等级：3（三级词）或 4（四级词）。之后推荐的新词、首页进度只看这一级 */
export const saveHskLevel = async (userId: string, level: 3 | 4): Promise<void> => {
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
