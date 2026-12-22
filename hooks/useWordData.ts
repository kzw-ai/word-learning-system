import { useCallback, useEffect, useRef, useState } from 'react';
import { fetchWord } from '@/src/lib/apiClient';
import type { WordCharacter, WordResponse } from '@/src/lib/types';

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
  // 要取的词。各页传的是学习位置里的 wordId：首帧学习位置还没从 localStorage 恢复时是空的，恢复以后跟着变。
  // 一直是空的就是没有学习词，不取、也不拿别的词顶上（各页显示 NoWordNotice）
  const wordId = options.initialWordId ?? null;
  const [word, setWord] = useState<WordData | null>(null);
  const [loading, setLoading] = useState<boolean>(false);
  // 连同是哪个词的一起记：换到另一个词的那一帧，上一个词的报错不算（同下面的 word）
  const [failure, setFailure] = useState<{ wordId: number; message: string } | null>(null);
  const [requestToken, setRequestToken] = useState(0);

  useEffect(() => {
    if (wordId === null) {
      // 从有词变成没有（登录失效退回访客、换到没有学习位置的身份）：上一个身份的词、报错不留
      setWord(null);
      setFailure(null);
      setLoading(false);
      return;
    }

    let isCancelled = false;

    const run = async () => {
      setLoading(true);
      setFailure(null);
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
        setFailure({ wordId, message: err instanceof Error ? err.message : String(err) });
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

  const refresh = useCallback(() => {
    setRequestToken((token) => token + 1);
  }, []);

  // 换到另一个词、新词的数据还没取到时，手上的还是上一个词的：不交出去（练习页的反馈会把新词配上旧词的拼音和例句），
  // 这段时间算作加载中
  const stale = word !== null && word.id !== wordId;
  const current = stale ? null : word;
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
