// 网页版 hooks/useWordData.ts 的移植，改动两边要一起改
import { useCallback, useEffect, useState } from 'react';
import { useLearningContext } from '@/context/LearningContext';
import { fetchWord } from '@/lib/apiClient';
import { getActiveAuthUserId } from '@/lib/authHeaders';
import type { WordCharacter, WordResponse } from '@/lib/types';

export interface WordData extends WordResponse {
  hanzi: string;
}

const deriveHanzi = (characters: WordCharacter[]) => {
  if (characters && characters.length > 0) {
    return characters.map(item => item.character).join('');
  }
  return 'Word';
};

const normaliseWord = (raw: WordResponse): WordData => ({
  ...raw,
  hanzi: raw.hanzi ?? deriveHanzi(raw.characters),
});

// 这次打开 App 以来取过的词：字、词、搭配、例句四步是四个页面，用的是同一份数据。换一步先用手里这份，
// 不清空整页等它再取一遍；后台照样重取，拿到新的就换上。只留最近几个
// 哪些字学过了（characters[].known）是跟着人走的：换了身份（登录、退出、登录失效）就全清掉，不把上一个人的给下一个人看
const RECENT_LIMIT = 8;
let recent: { identity: string | null; words: Map<number, WordData> } = { identity: null, words: new Map() };
const recentWords = () => {
  // 发请求时用的就是这个身份（网页是 storedIdentity）
  const identity = getActiveAuthUserId();
  if (recent.identity !== identity) recent = { identity, words: new Map() };
  return recent.words;
};
/** askedAs：发请求时是谁。等的时候换了人，取回来的就不留 */
const remember = (word: WordData, askedAs: string | null) => {
  const words = recentWords();
  if (recent.identity !== askedAs) return;
  words.delete(word.id);
  words.set(word.id, word);
  if (words.size > RECENT_LIMIT) words.delete(words.keys().next().value as number);
};

/** 先取着：混合复习一轮几个词，答完一道题马上要用下一个词的拼音、搭配；途中断网也还有得用 */
export const prefetchWord = async (wordId: number): Promise<void> => {
  if (recentWords().has(wordId)) return;
  const askedAs = getActiveAuthUserId();
  await fetchWord(wordId).then(raw => remember(normaliseWord(raw), askedAs)).catch(() => undefined);
};

export interface UseWordDataOptions {
  initialWordId?: number | null;
}

export const useWordData = (options: UseWordDataOptions = {}) => {
  // 要取的词。各页传的是学习会话里的 wordId，跟着变；一直是空的就是没有学习词，不取、也不拿别的词顶上（各页显示 NoWordNotice）
  const wordId = options.initialWordId ?? null;
  const { userId } = useLearningContext();
  // 连同是以谁的身份取的一起记：换了人、学的还是同一个词时，旧的也不算
  const [held, setHeld] = useState<{ word: WordData; userId: string } | null>(() => {
    const known = wordId === null ? undefined : recentWords().get(wordId);
    return known ? { word: known, userId } : null;
  });
  const [loading, setLoading] = useState<boolean>(false);
  // 连同是哪个词的一起记：换到另一个词的那一帧，上一个词的报错不算（同下面的 word）
  const [failure, setFailure] = useState<{ wordId: number; message: string } | null>(null);
  const [requestToken, setRequestToken] = useState(0);

  useEffect(() => {
    if (wordId === null) {
      // 从有词变成没有（登录失效退回访客、换到没有学习位置的身份）：上一个身份的词、报错不留
      setHeld(null);
      setFailure(null);
      setLoading(false);
      return;
    }

    let isCancelled = false;

    const run = async () => {
      const known = recentWords().get(wordId) ?? null;
      const askedAs = getActiveAuthUserId();
      if (known) setHeld({ word: known, userId });
      setLoading(!known);
      setFailure(null);
      try {
        const result = await fetchWord(wordId);
        if (isCancelled) return;
        const next = normaliseWord(result);
        remember(next, askedAs);
        setHeld({ word: next, userId });
      } catch (err) {
        if (isCancelled) return;
        // 手里有这个词的数据，只是重取没成功：接着用，不拿报错盖掉
        if (known) return;
        setFailure({ wordId, message: err instanceof Error ? err.message : String(err) });
        setHeld(null);
      } finally {
        if (!isCancelled) setLoading(false);
      }
    };

    void run();

    return () => {
      isCancelled = true;
    };
  }, [userId, wordId, requestToken]);

  const refresh = useCallback(() => {
    if (wordId !== null) recentWords().delete(wordId);
    setRequestToken(token => token + 1);
  }, [wordId]);

  // 换到另一个词、新词的数据还没取到时，手上的还是上一个词的：不交出去（练习页的反馈会把新词配上旧词的拼音和例句），
  // 这段时间算作加载中
  const stale = held !== null && (held.word.id !== wordId || held.userId !== userId);
  const current = stale ? null : held?.word ?? null;
  const error = failure && failure.wordId === wordId ? failure.message : null;

  return {
    wordId,
    word: current,
    // 有要取的词、还没有取到也没有报错，就是还在取（首次渲染时取词的 effect 还没跑）：算加载中，各页不会先闪出加载失败的红字
    loading: wordId !== null && (loading || (current === null && error === null)),
    error,
    refresh,
  };
};

export type UseWordDataValue = ReturnType<typeof useWordData>;
