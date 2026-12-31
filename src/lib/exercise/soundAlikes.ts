// 一、二级的写字题写错了：是不是写成了读音相同的另一个字（他、她，在、再）。是的话说出写的是哪个，不说「笔画不对」
import { gradeHandwriting, isMedians, loadCharacterData, type CharacterData, type HandwritingResult, type Stroke } from '@/src/lib/handwriting';
import homophones from './homophones.json';
import soundRivals from './soundRivals.json';

/** 一个字、它的拼音、很短的意思（形近字里没写的就没有）。虚字没有对应的英文，写的是说明，放在括号里 */
export interface KnownCharacter {
  char: string;
  pinyin?: string;
  meaning?: string;
}
/** 写成了哪个字，要写的是哪个字 */
export interface WroteInstead {
  wrote: KnownCharacter;
  answer: KnownCharacter;
}

/** 等笔画数据最多等这么久：题目出来时已经预先取着了，没到就不比，不耽误看结果 */
const WAIT_MS = 800;

/** 这几个字的笔画数据，没取到、来得太慢的是 null */
export const strokesInTime = (chars: string[]): Promise<(CharacterData | null)[]> => {
  const late = new Promise<null>(resolve => setTimeout(() => resolve(null), WAIT_MS));
  return Promise.all(chars.map(char => Promise.race([loadCharacterData(char).catch(() => null), late])));
};

/** 跟着 answer 的笔画一起来的 char 的（见 CharacterData.close）。以前存下来的旧文件里没有，坏了的也当没有 */
const beside = (answer: CharacterData, char: string): CharacterData | null => {
  const medians: unknown = answer.close?.[char];
  return isMedians(medians) ? { strokes: [], medians } : null;
};

/** 答案一取到，要和它比的字里没有一起来的马上另外取，不等到判分：旧文件才会缺 */
export const fillBeside = (answer: CharacterData, chars: string[]): void =>
  chars.filter(char => !beside(answer, char)).forEach(char => void loadCharacterData(char).catch(() => undefined));

/** 要和 answer 比的几个字的笔画：一起来了的不用等、不受网络影响，缺的另外取。没取到的是 null */
export const strokesBeside = async (answer: CharacterData, chars: string[]): Promise<(CharacterData | null)[]> => {
  const found = chars.map(char => beside(answer, char));
  const rest = chars.filter((_, i) => !found[i]);
  if (rest.length === 0) return found;
  const fetched = await strokesInTime(rest);
  return found.map((item, i) => item ?? fetched[rest.indexOf(chars[i])]);
};

/** 去掉声调（ü 留着两点） */
const toneless = (pinyin: string): string =>
  pinyin.toLowerCase().normalize('NFD').replace(/[\u0300\u0301\u0304\u030c]/g, '').normalize('NFC');

/** 不计声调读音相同的字，声调也相同的在前。homophones.json 收的是一、二级 497 个词里的字，词表变了要补 */
export const sameSound = (pinyin: string): KnownCharacter[] => {
  const all = ((homophones as Record<string, string[][]>)[toneless(pinyin)] ?? []).map(([char, own, meaning]) => ({ char, pinyin: own, meaning }));
  return [...all.filter(item => item.pinyin === pinyin), ...all.filter(item => item.pinyin !== pinyin)];
};

/** 一、二级里的字的拼音和意思；多音字、没收的是 null */
export const knownSound = (char: string): KnownCharacter | null => {
  const rows = Object.values(homophones as Record<string, string[][]>).flat().filter(row => row[0] === char);
  return rows.length === 1 ? { char, pinyin: rows[0][1], meaning: rows[0][2] } : null;
};

/** 和答案同音的别的字，一个字只出现一次 */
export const soundAlikes = (answer: string, pinyin: string): KnownCharacter[] =>
  sameSound(pinyin).filter((item, i, all) => item.char !== answer && all.findIndex(other => other.char === item.char) === i);

/** 题目出来时先取着，判分时不用等 */
export const prefetchSoundAlikes = (answer: string, pinyin: string): void =>
  soundAlikes(answer, pinyin).forEach(({ char }) => void loadCharacterData(char).catch(() => undefined));

/** 笔迹和这个字差多少：先看多了、漏了几笔，再看笔画走样多少 */
const misfit = ({ expected, matched, extra }: HandwritingResult): number => expected - matched + extra;
/** 别的字要是也对得上，走样得没有明显更多，就说不准写的是哪个 */
const CLEARLY = 1.15;

/**
 * 判为写错的笔迹像哪个同音字：写成它也能判对的才算，几个都像时取最像的。都不像、笔画没取到时为 null。
 * 判分宽松，写的可能是第三个字（写「几」也像「儿」）：和容易跟它混的字（soundRivals.json，由 App 仓库的 mobile/scripts/build_sound_rivals.js 算）都比过，
 * 它最像才说；说不准就不说，照旧说笔画不对
 */
export const wroteInstead = async (strokes: Stroke[], answer: string, pinyin: string): Promise<WroteInstead | null> => {
  const own = sameSound(pinyin).find(item => item.char === answer);
  const others = soundAlikes(answer, pinyin);
  if (!own || others.length === 0) return null;
  const strokeData = await strokesInTime(others.map(({ char }) => char));
  const alike = others.map((item, i) => ({ item, result: strokeData[i] && gradeHandwriting(strokes, strokeData[i]!) }))
    .filter(({ result }) => result?.correct).sort((a, b) => a.result!.meanCost - b.result!.meanCost)[0];
  if (!alike) return null;
  const rivals = await strokesInTime(Array.from((soundRivals as Record<string, string>)[alike.item.char] ?? '').filter(char => char !== answer));
  const clear = rivals.every(data => {
    if (!data) return false;
    const rival = gradeHandwriting(strokes, data);
    return !rival.correct || misfit(rival) > misfit(alike.result!) || rival.meanCost > alike.result!.meanCost * CLEARLY;
  });
  return clear ? { wrote: alike.item, answer: own } : null;
};
