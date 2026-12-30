// 五级的词带的几句话：偏书面还是口语、怎么用、和哪个词容易混。学习页和答错以后的讲解都用它。App 用同一份

export interface WordNotes {
  tone?: 'written' | 'spoken';
  /** 怎么用，一两句英文，里面夹着中文 */
  use?: string;
  /** 和哪个学过的词分不清，差在哪 */
  unlike?: { word: string; text: string };
}

export const TONES: Record<NonNullable<WordNotes['tone']>, string> = { written: 'Written', spoken: 'Spoken' };

/** 只留认得的、有内容的；三样都没有（一到四级的词都没有）是 null。几处都可能给（词条、练习接口、存在本机的一轮），用第一处有的 */
export const notesFrom = (...sources: unknown[]): WordNotes | null => {
  for (const source of sources) {
    if (typeof source !== 'object' || source === null) continue;
    const { tone, use, unlike } = source as { tone?: unknown; use?: unknown; unlike?: { word?: unknown; text?: unknown } | null };
    const notes: WordNotes = {
      ...(tone === 'written' || tone === 'spoken' ? { tone } : {}),
      ...(typeof use === 'string' && use.trim() ? { use } : {}),
      ...(typeof unlike?.word === 'string' && unlike.word && typeof unlike.text === 'string' && unlike.text
        ? { unlike: { word: unlike.word, text: unlike.text } } : {})
    };
    if (Object.keys(notes).length > 0) return notes;
  }
  return null;
};

/**
 * 搭配页、例句页要不要再写一遍：从这两步开始学的（自评说知道意思）没看过词页，要写；从字页、词页一路学过来的刚看过，不写。
 * entry：这一轮从哪一步开始的，不知道的（旧的学习位置）也写
 */
export const missedWordPage = (entry: string | null | undefined): boolean => entry !== 'character' && entry !== 'word';
