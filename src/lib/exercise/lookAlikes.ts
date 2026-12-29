// 写字题判对了：是不是写成了形近的另一个字（百写成白、午写成牛、休写成体）。判分宽松，多一笔少一笔、长一点短一点也算对，
// 有的字正好就差这么多。是的话判错，说出写的是哪个。怎么认的见 handwritingLookAlike.ts。
// 名单 lookAlikes.json 由 scripts/build_look_alikes.js 算好，一个字平均不到一个：「体+7」多它的第 7 笔，「白-1」少答案的第 1 笔，
// 「牛~4」笔画一样多、第 4 笔不一样；分不清的（千、干）不在里面
import { sameSound, strokesBeside, strokesInTime, type KnownCharacter, type WroteInstead } from '@/src/lib/exercise/soundAlikes';
import { gradeAsWritten, loadCharacterData, type Stroke } from '@/src/lib/handwriting';
import { wroteOther, type Difference } from '@/src/lib/handwritingLookAlike';
import { isOpenMoon } from '@/src/lib/handwritingLoose';
import table from './lookAlikes.json';

const pairs = table.pairs as Record<string, string>;
const known = table.characters as Record<string, string[]>;

export interface LookAlike {
  char: string;
  difference: Difference;
}
/** 写进去会被判成 answer 的别的字，和 answer 差在哪一笔 */
export const lookAlikes = (answer: string): LookAlike[] => (pairs[answer]?.split(' ') ?? []).map(entry => {
  const [char, sign, ...digits] = Array.from(entry);
  const at = digits.join('').split(',').map(n => Number(n) - 1);
  return { char, difference: sign === '~' ? { kind: 'changed', at } : { kind: sign === '+' ? 'more' : 'fewer', at: at[0] } };
});

/** 写成的那个字：拼音和意思（多音字的表里没有，只写字） */
const describe = (char: string): KnownCharacter => ({ char, pinyin: known[char]?.[0], meaning: known[char]?.[1] });
/**
 * 要写的字：题目给了读音的（一、二级）才写意思，多音字按这个读音写。三、四级的只写字：同一个字在不同的词里意思不同
 * （「其次」的次不是「几次」，「交朋友」的交不是「公交」），这里不知道考的是哪个，写错了就是教错
 */
const describeAnswer = (char: string, pinyin?: string): KnownCharacter => {
  if (!pinyin) return { char };
  return sameSound(pinyin).find(item => item.char === char && item.pinyin === pinyin) ?? describe(char);
};

/** 「日」写成了底下开着口的「月」：不在名单里（名单只看多一笔少一笔、哪一笔不一样），另外查 */
const MOON: KnownCharacter = { char: '月', pinyin: 'yuè', meaning: 'moon' };

/** 写成了这个字吗。笔画数据怪得算不下去时当成不是 */
const isWritten = (test: () => boolean): boolean => {
  try {
    return test();
  } catch {
    return false;
  }
};

/**
 * 判对的笔迹其实写成了哪个形近字；写的就是答案、说不准时为 null。
 * accepted：也算对的几种写法，写成它们、更像它们的不算写错。
 * 要比的字笔画没取到、说不准时是 'unknown'：当成写对，断网时就把写错的算对了。
 * mended：接上抬过的笔、去掉误碰的点才判对的，那份笔迹。和原来的都比：写牛时一竖抬了一下，接上才看得出是牛
 */
export const wroteLookAlike = async (strokes: Stroke[], answer: string, accepted: string[] = [], pinyin?: string, mended?: Stroke[]): Promise<WroteInstead | 'unknown' | null> => {
  const others = lookAlikes(answer).filter(({ char }) => accepted.indexOf(char) < 0);
  const checkMoon = answer === '日' && accepted.indexOf('月') < 0;
  if (others.length === 0 && !checkMoon) return null;
  const right = accepted.filter(char => char !== answer);
  const [own, ...rightData] = await strokesInTime([answer, ...right]);
  if (!own) return 'unknown';
  const inks = mended ? [strokes, mended] : [strokes];
  // 「月」两边写直了，照笔画比就是「日」，只差底下没封口（见 handwritingLoose.ts）
  if (checkMoon && inks.some(ink => isOpenMoon(ink, own))) return { wrote: MOON, answer: describeAnswer(answer, pinyin) };
  const data = [...await strokesBeside(own, others.map(({ char }) => char)), ...rightData];
  const as = (i: number) => gradeAsWritten(mended ?? strokes, data[i]!);
  const like = (i: number) => as(i).meanCost;
  const wrote = others.map((item, i) => ({ ...item, i })).filter(({ i, difference }) => data[i] && isWritten(() => inks.some(ink => wroteOther(ink, own, data[i]!, difference))))
    .sort((a, b) => like(a.i) - like(b.i))[0];
  if (!wrote) return others.some((_, i) => !data[i]) ? 'unknown' : null;
  if (rightData.some(item => !item)) return 'unknown';
  const better = right.some((_, i) => as(others.length + i).correct && like(others.length + i) <= like(wrote.i));
  return better ? null : { wrote: describe(wrote.char), answer: describeAnswer(answer, pinyin) };
};
