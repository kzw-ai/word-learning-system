// 混合复习用到的几个接口
import { fetchJson, httpStatus } from '@/lib/apiClient';
import { authenticatedFetch } from '@/lib/authClient';
import { getAuthEpoch } from '@/lib/authHeaders';
import { isAnswerable } from '@/lib/exercise/answerable';
import { DRAWABLE } from '@/lib/exercise/drawable';
import { prefetchPart } from '@/lib/exercise/kinds';
import type { Post } from './outbox';
import type { ContrastLink, RoundPayload } from './types';

export interface ReviewApi {
  /** 到期的词（已按最该复习的排好）和还没到期的里最早什么时候到 */
  due: (userId: string) => Promise<{ words: number[]; nextReviewAt: string | null }>;
  /** quiet：现在不方便听，不出听音题 */
  round: (userId: string, words: number[], extras: boolean, quiet: boolean) => Promise<RoundPayload>;
  /** 这些词从 since 起有没有在别的会话里答过，返回答过的 */
  superseded: (userId: string, sessions: { wordId: number; sessionId: string }[], since: string) => Promise<number[]>;
  /** 各词下次什么时候复习 */
  nextReviews: (userId: string) => Promise<Record<number, string | null>>;
  /** 这个词带不带出辨析 */
  contrast: (wordId: number) => Promise<ContrastLink | null>;
  post: Post;
}

const checked = async <T extends { success: boolean }>(request: Promise<T>): Promise<T> => {
  const result = await request;
  // 200 却不是这个接口的回应（部署切换中、中间层出错）：当服务器出错
  if (!result || result.success !== true) throw Object.assign(new Error('Unexpected response'), { status: 502 });
  return result;
};

const FRESH: RequestInit = { cache: 'no-store' };

export const reviewApi: ReviewApi = {
  due: async userId => {
    const result = await checked(fetchJson<{ success: boolean; data: { word_id: number }[]; nextReviewAt?: string | null }>(
      `/api/review/user/${userId}/due?limit=200`, FRESH));
    return { words: result.data.map(item => item.word_id), nextReviewAt: result.nextReviewAt ?? null };
  },
  // can：除了听音、看词选意思，这个 App 还画得出哪些新题
  round: async (userId, words, extras, quiet) => {
    const can = DRAWABLE.filter(type => type !== 'listen');
    const payload = await checked(fetchJson<RoundPayload & { success: boolean }>(
      `/api/review/user/${userId}/round?words=${words.join(',')}&extras=${extras ? 1 : 0}${can.length ? `&can=${can.join(',')}` : ''}${quiet ? '&quiet=1' : ''}`, FRESH));
    // 不认识的题型（服务器以后加的）答不了：去掉，一道都不剩的词由总控退回逐词
    payload.data = payload.data.map(item => ({ ...item, questions: item.questions.filter(isAnswerable) }));
    payload.data.forEach(({ questions, extra }) => [...questions, extra?.part].forEach(question => question?.part && prefetchPart(question.part)));
    return payload;
  },
  superseded: async (userId, sessions, since) => {
    const query = sessions.map(({ wordId, sessionId }) => `${wordId}:${encodeURIComponent(sessionId)}`).join(',');
    const { data } = await checked(fetchJson<{ success: boolean; data: Record<string, { superseded: boolean }> }>(
      `/api/review/user/${userId}/round/status?sessions=${query}&since=${encodeURIComponent(since)}`, FRESH));
    return Object.keys(data).filter(id => data[id].superseded).map(Number);
  },
  nextReviews: async userId => {
    const { data } = await checked(fetchJson<{ success: boolean; data: { wordId: number; nextReview?: string | null }[] }>(
      `/api/analytics/user/${userId}/progress`, FRESH));
    return data.reduce<Record<number, string | null>>((all, item) => ({ ...all, [item.wordId]: item.nextReview ?? null }), {});
  },
  contrast: async wordId => {
    const result = await checked(fetchJson<{ success: boolean; pair_id?: number | null; attempted?: boolean }>(
      `/api/confusable/for-word/${wordId}`, FRESH));
    if (!result.pair_id) return null;
    // 小结里写「Compare 适合 and 合适」：只写其中一个词，看不出要比什么。取不到就不写另一个
    const names: (string | null)[] = await checked(fetchJson<{ success: boolean; pair: Record<'word1' | 'word2', { hanzi: string | null }> }>(
      `/api/confusable/pair/${result.pair_id}`)).then(({ pair }) => [pair.word1.hanzi, pair.word2.hanzi]).catch(() => []);
    return {
      wordId,
      pairId: result.pair_id,
      names: names.filter((name): name is string => Boolean(name)),
      attempted: result.attempted === true
    };
  },
  post: async (path, body) => {
    // 带上认证代次：读请求头的时候退出了、换了号就不发，不会拿别人的凭证交这个人的作答
    const response = await authenticatedFetch(path, { method: 'POST', expectedAuthEpoch: getAuthEpoch(), body: JSON.stringify(body) });
    return { status: response.status, body: await response.json().catch(() => null) };
  }
};

/** 服务器上没有这个接口 */
export const isMissing = (error: unknown): boolean => httpStatus(error) === 404;

/** 服务器上没有这个接口（只回滚了后端），或者它出错了。登录失效这些不算：退回逐词也一样进不去 */
export const isMissingOrBroken = (error: unknown): boolean => {
  const status = httpStatus(error);
  return status !== null && (status === 404 || status >= 500);
};

/** 没连上（断网、超时），不是服务器回了错误 */
export const isOffline = (error: unknown): boolean => httpStatus(error) === null;
