import { useCallback, useEffect, useRef, useState } from 'react';
import { fetchWord } from '@/src/lib/apiClient';
import type { WordCharacter, WordResponse } from '@/src/lib/types';

const DEFAULT_WORD_ID = 1;

export interface WordData extends WordResponse {
  hanzi: string;
}

const deriveHanzi = (characters: WordCharacter[]) => {
  if (characters && characters.length > 0) {
    return characters.map((item) => item.character).join('');
  }
  return 'Word';
};

const normaliseWord = (raw: WordResponse): WordData => ({
  ...raw,
  hanzi: raw.hanzi ?? deriveHanzi(raw.characters),
});

export interface UseWordDataOptions {
  initialWordId?: number | null;
}

export const useWordData = (options: UseWordDataOptions = {}) => {
  const [wordId, setWordIdState] = useState<number | null>(options.initialWordId ?? null);
  const [word, setWord] = useState<WordData | null>(null);
  const [loading, setLoading] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [requestToken, setRequestToken] = useState(0);

  // 跟随调用方传入的词。各页传的是学习会话里的 wordId，首帧会话尚未从
  // localStorage 恢复时它是空的；只在挂载时读一次的话，整页加载（刷新、直达链接）
  // 会停在兜底词上：页面显示「发生」，练习却在考别的词，学习页还会把这个兜底词
  // 写回会话。依赖变化会取消上一个请求，兜底词的结果不会落地。
  const requestedId = options.initialWordId ?? null;
  const lastRequestedRef = useRef<number | null>(null);
  useEffect(() => {
    if (requestedId !== null) {
      lastRequestedRef.current = requestedId;
      setWordIdState((current) => (current === requestedId ? current : requestedId));
      return;
    }
    // 学习位置从有词变成没有（登录失效退回访客、换到没有学习位置的身份）：回到默认词，
    // 不能接着显示上一个身份的词（页面的追踪这时已经按默认词记了）
    const last = lastRequestedRef.current;
    lastRequestedRef.current = null;
    if (last !== null && last !== DEFAULT_WORD_ID) {
      setWord(null);
      setError(null);
      // 同时算作加载中：不然取默认词之前有一帧「没有词、也不在加载」，各页会闪出加载失败的红字
      setLoading(true);
      setWordIdState(DEFAULT_WORD_ID);
    }
  }, [requestedId]);

  useEffect(() => {
    if (wordId !== null) {
      return;
    }

    // 以前先读 localStorage 的 currentWordId：它不分身份，换了账号（或退回访客）后，没有学习位置的新身份
    // 会接着用上一个人的词，学习页还会把它写进新身份的学习位置。各页传的是本身份的学习位置，这里不再另记
    setWordIdState(DEFAULT_WORD_ID);
  }, [wordId]);

  useEffect(() => {
    if (wordId === null) {
      return;
    }

    let isCancelled = false;

    const run = async () => {
      setLoading(true);
      setError(null);
      try {
        const result = await fetchWord(wordId);
        if (isCancelled) {
          return;
        }
        setWord(normaliseWord(result));
      } catch (err) {
        if (isCancelled) {
          return;
        }
        setError(err instanceof Error ? err.message : String(err));
        setWord(null);
      } finally {
        if (!isCancelled) {
          setLoading(false);
        }
      }
    };

    run();

    return () => {
      isCancelled = true;
    };
  }, [wordId, requestToken]);

  const setWordId = useCallback((id: number) => {
    setWordIdState(id);
    setRequestToken((token) => token + 1);
  }, []);

  const refresh = useCallback(() => {
    setRequestToken((token) => token + 1);
  }, []);

  // 换到另一个词、新词的数据还没取到时，手上的还是上一个词的：不交出去（练习页的反馈会把新词配上旧词的拼音和例句），
  // 这段时间算作加载中。学习位置刚从有词变成没有的这一帧（上面的 effect 还没跑），要的已经是默认词了
  const fallingBack = requestedId === null && lastRequestedRef.current !== null && lastRequestedRef.current !== DEFAULT_WORD_ID;
  const targetId = requestedId ?? (fallingBack ? DEFAULT_WORD_ID : wordId);
  const stale = word !== null && targetId !== null && word.id !== targetId;

  return {
    wordId,
    setWordId,
    word: stale ? null : word,
    // 还没有词、也没有报错，就是还在取（首次渲染时取词的 effect 还没跑）：算加载中，各页不会先闪出加载失败的红字
    loading: loading || stale || (word === null && error === null),
    error,
    refresh,
  };
};

export type UseWordDataValue = ReturnType<typeof useWordData>;
