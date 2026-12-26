import type { CharacterData } from '@/lib/handwriting';
import { bundledHanzi } from '@/lib/hanziIndex';

/** 打包在 App 里的笔画，当场就有；这几个字里有没打包的返回 null（要用 loadCharacterData 等） */
export const bundledStrokes = (characters: string[]): Record<string, CharacterData> | null =>
  (characters.length > 0 && characters.every(char => bundledHanzi[char])
    ? Object.fromEntries(characters.map(char => [char, bundledHanzi[char]])) : null);
