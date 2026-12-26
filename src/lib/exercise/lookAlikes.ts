// 写字题判对了：是不是写成了形近的另一个字（百写成白、午写成牛、休写成体）。判分宽松，多一笔少一笔、长一点短一点也算对，
// 有的字正好就差这么多。是的话判错，说出写的是哪个。
// 名单 lookAlikes.json 由 scripts/build_look_alikes.js 算好：一个字平均不到一个，分不清的（千、干）不在里面
import { closestTo, type KnownCharacter, type WroteInstead } from '@/src/lib/exercise/soundAlikes';
import { loadCharacterData, writtenAsOther, type HandwritingResult, type Stroke } from '@/src/lib/handwriting';
import table from './lookAlikes.json';

const pairs = table.pairs as Record<string, string>;
const known = table.characters as Record<string, string[]>;

/** 写进去会被判成 answer 的别的字 */
export const lookAlikes = (answer: string): string[] => Array.from(pairs[answer] ?? '');

/** 题目出来时先取着，判分时不用等 */
export const prefetchLookAlikes = (answer: string): void =>
  lookAlikes(answer).forEach(char => void loadCharacterData(char).catch(() => undefined));

const describe = (char: string): KnownCharacter => {
  const [pinyin, meaning] = known[char] ?? [];
  return { char, pinyin, meaning };
};

/**
 * 判对的笔迹（own：判分结果）其实写成了哪个形近字；写的就是答案、分不清、形近字的笔画没取到时为 null。
 * accepted：也算对的几种写法，写成它们不算写错
 */
export const wroteLookAlike = async (strokes: Stroke[], answer: string, own: HandwritingResult, accepted: string[] = []): Promise<WroteInstead | null> => {
  const others = lookAlikes(answer).filter(char => accepted.indexOf(char) < 0);
  const wrote = await closestTo(strokes, others, other => writtenAsOther(own, other));
  return wrote ? { wrote: describe(wrote), answer: describe(answer) } : null;
};
