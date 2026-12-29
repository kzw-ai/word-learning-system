// 网页版 src/lib/exercise/closeCharacters.ts、closeCharacters.json 的移植，改动两边要一起改
// 放宽比例判分（handwritingLoose.ts）时要一起比的字：笔画数一样，写得随意时和答案分不清的（正和平、永和术、丁和厂）。
// 名单 closeCharacters.json 由 scripts/build_close_characters.js 算好，平均不到五个字，最多十二个。
// 没打包进来的（没教过的字）要联网取，断网时不比。不预先取：写错了、放宽了比又像答案的才用得上，多数题用不到
import { strokesInTime } from '@/lib/exercise/soundAlikes';
import type { CharacterData, Stroke } from '@/lib/handwriting';
import { closedBelow } from '@/lib/handwritingLoose';
import table from './closeCharacters.json';

const closeTo = (answer: string): string[] => Array.from((table as Record<string, string>)[answer] ?? '');

/**
 * 容易和 answer 混的字的笔画。accepted：也算对的写法，不用比。没取到的不比：宁可放过，不冤枉写对的。
 * 「月」两边写直了，比起来更像「日」：底下开着口的不是「日」，不拿它比
 */
export const closeCharacters = async (answer: string, accepted: string[], drawn: Stroke[]): Promise<CharacterData[]> => {
  const chars = closeTo(answer).filter(char => accepted.indexOf(char) < 0 && !(answer === '月' && char === '日' && !closedBelow(drawn)));
  return (await strokesInTime(chars)).filter((data): data is CharacterData => data !== null);
};
