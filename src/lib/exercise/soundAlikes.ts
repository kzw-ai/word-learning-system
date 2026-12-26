// 一、二级的写字题写错了：是不是写成了读音相同的另一个字（他、她，在、再）。是的话说出写的是哪个，不说「笔画不对」
import { gradeHandwriting, loadCharacterData, type HandwritingResult, type Stroke } from '@/src/lib/handwriting';
import homophones from './homophones.json';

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

/** 笔迹最像这几个字里的哪个（fits：和它比的结果要合什么条件）。都不合、笔画没取到、来得太慢时为 null */
export const closestTo = async (strokes: Stroke[], chars: string[], fits: (result: HandwritingResult) => boolean): Promise<string | null> => {
  if (chars.length === 0) return null;
  const late = new Promise<null>(resolve => setTimeout(() => resolve(null), WAIT_MS));
  const graded = await Promise.all(chars.map(async char => {
    const data = await Promise.race([loadCharacterData(char).catch(() => null), late]);
    return { char, result: data && gradeHandwriting(strokes, data) };
  }));
  return graded.filter(({ result }) => result && fits(result)).sort((a, b) => a.result!.meanCost - b.result!.meanCost)[0]?.char ?? null;
};

/** 去掉声调（ü 留着两点） */
const toneless = (pinyin: string): string =>
  pinyin.toLowerCase().normalize('NFD').replace(/[\u0300\u0301\u0304\u030c]/g, '').normalize('NFC');

/** 不计声调读音相同的字，声调也相同的在前。homophones.json 收的是一、二级 497 个词里的字，词表变了要补 */
const sameSound = (pinyin: string): KnownCharacter[] => {
  const all = ((homophones as Record<string, string[][]>)[toneless(pinyin)] ?? []).map(([char, own, meaning]) => ({ char, pinyin: own, meaning }));
  return [...all.filter(item => item.pinyin === pinyin), ...all.filter(item => item.pinyin !== pinyin)];
};

/** 和答案同音的别的字，一个字只出现一次 */
export const soundAlikes = (answer: string, pinyin: string): KnownCharacter[] =>
  sameSound(pinyin).filter((item, i, all) => item.char !== answer && all.findIndex(other => other.char === item.char) === i);

/** 题目出来时先取着，判分时不用等 */
export const prefetchSoundAlikes = (answer: string, pinyin: string): void =>
  soundAlikes(answer, pinyin).forEach(({ char }) => void loadCharacterData(char).catch(() => undefined));

/** 判为写错的笔迹像哪个同音字：写成它也能判对的才算，几个都像时取最像的。都不像、笔画没取到时为 null */
export const wroteInstead = async (strokes: Stroke[], answer: string, pinyin: string): Promise<WroteInstead | null> => {
  const own = sameSound(pinyin).find(item => item.char === answer);
  const others = soundAlikes(answer, pinyin);
  if (!own) return null;
  const alike = await closestTo(strokes, others.map(({ char }) => char), result => result.correct);
  return alike ? { wrote: others.find(({ char }) => char === alike)!, answer: own } : null;
};
