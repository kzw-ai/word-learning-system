// 放宽比例判分（handwritingLoose.ts）时要一起比的字：笔画数一样，写得随意时和答案分不清的（正和平、永和术、丁和厂）。
// 名单 closeCharacters.json 由 scripts/build_close_characters.js 算好，平均不到五个字，最多十二个
import { strokesBeside } from '@/src/lib/exercise/soundAlikes';
import type { CharacterData } from '@/src/lib/handwriting';
import type { Rival } from '@/src/lib/handwritingLoose';
import table from './closeCharacters.json';

/** 容易和 answer 混的字 */
export const closeTo = (answer: string): string[] => Array.from((table as Record<string, string>)[answer] ?? '');

/**
 * 容易和 answer 混的字，带着笔画。data：answer 自己的，它们跟着一起取来的；accepted：也算对的写法，不用比。
 * 有一个没有就是 null：少比一个，写成它的就会算对，联网时又判错，这时不判（见 answers.ts）
 */
export const closeCharacters = async (answer: string, data: CharacterData, accepted: string[]): Promise<Rival[] | null> => {
  const chars = closeTo(answer).filter(char => accepted.indexOf(char) < 0);
  const strokes = await strokesBeside(data, chars);
  return strokes.every((item): item is CharacterData => item !== null) ? chars.map((char, i) => ({ char, data: strokes[i]! })) : null;
};
