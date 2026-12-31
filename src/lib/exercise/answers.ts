import { closeCharacters, closeTo } from '@/src/lib/exercise/closeCharacters';
import { fillPinyin } from '@/src/lib/exercise/kinds';
import { lookAlikes, wroteCloseTo, wroteLookAlike } from '@/src/lib/exercise/lookAlikes';
import { fillBeside, prefetchSoundAlikes, wroteInstead, type WroteInstead } from '@/src/lib/exercise/soundAlikes';
import { needsHanzi, normaliseAnswer } from '@/src/lib/exercise/typedAnswer';
import { gradeAsWritten, gradeMended, loadCharacterData, type CharacterData, type HandwritingResult, type Stroke } from '@/src/lib/handwriting';
import { gradeAnswer, looksLikeAnswer } from '@/src/lib/handwritingLoose';
import type { PracticeQuestion } from '@/src/lib/types';

export { needsHanzi, normaliseAnswer };

/** 一次作答的编号：重传沿用同一个，服务器据此认出重复，不多记一条 */
export const newAttemptId = (): string =>
  typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;

/**
 * 打字作答判分：严格相等比对。此前用双向子串匹配，正确答案「改变」时只写「改」、
 * 正确答案 'happen; occur' 时只输入 'a' 都会判对，正确率被系统性高估。
 * alsoCorrect：另一种也对的写法（「师傅 / 师父」的「父」）
 */
export const gradeTyped = (typed: string, correctAnswer: string, alsoCorrect: string[] = []): boolean =>
  [correctAnswer, ...alsoCorrect].some(a => normaliseAnswer(typed) === normaliseAnswer(a));

/** 「Show me」：没写出来，按答错记，作答里写这个 */
export const SHOWN_ANSWER = '[show me]';

/** 取答案字的笔画，判分时要比的别的字也备好：都在答案的文件里，旧文件里没有的马上补取 */
const prefetchAnswer = (char: string): void => {
  loadCharacterData(char).then(data => fillBeside(data, [...closeTo(char), ...lookAlikes(char).map(item => item.char)])).catch(() => undefined);
};

/**
 * 填字题一出来就预先取笔画，点 Check 时不用等：答案字的（判分时要比的别的字跟着一起来），和一、二级里同音的几个字的（写错时要比，见 soundAlikes.ts）。
 * 不放在 kinds.ts：那个文件每个页面都要加载，两份字表不小
 */
export const prefetchWriting = (question: PracticeQuestion): void => {
  prefetchAnswer(question.correctAnswer);
  // 填字题的 options 是另一种也算对的写法（师傅、师父）
  if (question.type === 'fill_word') question.options.forEach(prefetchAnswer);
  const pinyin = fillPinyin(question);
  if (pinyin) prefetchSoundAlikes(question.correctAnswer, pinyin);
};

/** stale：等笔画数据的时候题目换了、离开了页面，结果作废；unavailable：笔画数据取不到，判不了 */
export type WrittenGrade =
  | { status: 'graded'; result: HandwritingResult; writtenAs: string; instead: WroteInstead | null }
  | { status: 'unavailable' }
  | { status: 'stale' };

/**
 * 手写判分：按笔画和答案字的标准笔画配对（不限笔顺）；没对上时再和也算对的字比。
 * 几种写法都照原样比过、都不对，才把抬过笔的接起来、误碰的点去掉再比一遍（见 handwriting.ts 的 gradeMended）：照原样就对的，不能因为补了一下变成别的字。
 * 还不对的，看是不是写对了、只是比例和标准的不一样（三横一样长、写得高或扁），见 handwritingLoose.ts。
 * 没对上答案字、另一种也对的写法的笔画又取不到时，判不了是不是写的它，不能按错记，算 unavailable；放宽了比像答案、要一起比的字却不全时也是：
 * 不比就算对，写成别的字的会在断网时算对；按错记，又会冤枉写对的。
 * 对上了再看是不是写成了形近的另一个字，是的话判错；照着描、照着写的也一样看：字就在眼前，写得只会更准，
 * 还像另一个字就是漏了、多了一笔。形近字的笔画有没取到的、说不准时也算 unavailable。
 * 写错了再看是不是写成了同音（pinyin，一、二级的题才给）、形近的另一个字，只用来说明，不改对错。写成了哪个字都在 instead 里
 */
export const gradeWritten = async (strokes: Stroke[], correctAnswer: string, alsoCorrect: string[], stillHere: () => boolean, pinyin?: string): Promise<WrittenGrade> => {
  const data = await loadCharacterData(correctAnswer).catch(() => null);
  if (!stillHere()) return { status: 'stale' };
  if (!data) return { status: 'unavailable' };
  let result = gradeAsWritten(strokes, data);
  let writtenAs = correctAnswer;
  let missing = false;
  const accepted: { char: string; data: CharacterData }[] = [{ char: correctAnswer, data }];
  for (const alt of alsoCorrect) {
    if (result.correct) break;
    const altData = await loadCharacterData(alt).catch(() => null);
    if (!stillHere()) return { status: 'stale' };
    if (!altData) missing = true;
    else accepted.push({ char: alt, data: altData });
    const altResult = altData && gradeAsWritten(strokes, altData);
    if (altResult?.correct) {
      result = altResult;
      writtenAs = alt;
    }
  }
  for (const item of accepted) {
    if (result.correct) break;
    const mended = gradeMended(strokes, item.data);
    if (mended) {
      result = mended;
      writtenAs = item.char;
    }
  }
  for (const item of accepted) {
    if (result.correct) break;
    if (!looksLikeAnswer(strokes, item.char, item.data)) continue;
    const rivals = await closeCharacters(item.char, item.data, [correctAnswer, ...alsoCorrect]);
    if (!stillHere()) return { status: 'stale' };
    if (!rivals) missing = true;
    const cost = rivals && gradeAnswer(strokes, item.char, item.data, rivals);
    if (cost !== null) {
      result = { correct: true, expected: item.data.medians.length, matched: item.data.medians.length, extra: 0, meanCost: cost };
      writtenAs = item.char;
    }
  }
  if (!result.correct && missing) return { status: 'unavailable' };
  let instead: WroteInstead | null = null;
  if (result.correct) {
    const alike = await wroteLookAlike(strokes, writtenAs, [correctAnswer, ...alsoCorrect], pinyin, result.mended);
    if (!stillHere()) return { status: 'stale' };
    if (alike === 'unknown') return { status: 'unavailable' };
    if (alike) {
      // 差的那一笔能判错，却不一定认得出写的是谁（「推」写成「描」也像「猫」）。再和候选的对照字比，认不准只说笔画。
      result = { ...result, correct: false };
      const confirmed = await wroteCloseTo(result.mended ?? strokes, writtenAs, [correctAnswer, ...alsoCorrect], pinyin).catch(() => null);
      if (confirmed?.wrote.char === alike.wrote.char) instead = alike;
    }
  } else {
    // 判错了：写的是同音的、形近的另一个字，就说出是哪个。都不像、说不准时照旧说笔画不对
    if (pinyin) instead = await wroteInstead(strokes, correctAnswer, pinyin);
    instead ??= await wroteCloseTo(strokes, correctAnswer, [correctAnswer, ...alsoCorrect], pinyin).catch(() => null);
  }
  return stillHere() ? { status: 'graded', result, writtenAs, instead } : { status: 'stale' };
};

/** 手写没有识别成具体的字：对了记答案字，错了记笔画配对情况，和写成了哪个字（认得出来时） */
export const writtenAnswerText = ({ result, writtenAs, instead }: { result: HandwritingResult; writtenAs: string; instead?: WroteInstead | null }): string =>
  result.correct ? writtenAs : `[handwriting ${result.matched}/${result.expected} strokes, ${result.extra} extra${instead ? `, like ${instead.wrote.char}` : ''}]`;

/** 手写判错时说清楚差在哪（同 App）：笔画没写全、多写了，还是形状不对 */
export const describeHandwriting = ({ matched, expected, extra, correct }: { correct?: boolean; matched: number; expected: number; extra: number }): string | null => {
  if (matched < expected) return extra > 0 ? 'Check the stroke count and shape.' : `Matched ${matched} of ${expected} strokes.`;
  return extra > 0 ? 'Looks like there are extra strokes.' : correct === false ? 'Check the stroke shapes.' : null;
};
