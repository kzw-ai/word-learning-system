// 练习页和混合复习共用：几种题各是什么、选项有哪些、对不对
import { isRightOrder, orderText, scramble } from '@/src/lib/exercise/order';
import { prefetchLookAlikes } from '@/src/lib/exercise/lookAlikes';
import { prefetchSoundAlikes } from '@/src/lib/exercise/soundAlikes';
import { parseFillHint } from '@/src/lib/fillHint';
import { loadCharacterData } from '@/src/lib/handwriting';
import type { ExerciseQuestionPayload, PartPuzzle, PracticeQuestion } from '@/src/lib/types';

/** 不算进复习次数、掌握度和排期的题 */
export const isExtraType = (type: PracticeQuestion['type']): boolean => type === 'listen' || type === 'meaning' || type === 'part' || type === 'order';

/** 一、二级的题：题干标着拼音，填字题括号里是完整的拼音 */
export const isBeginnerQuestion = (question: PracticeQuestion): boolean => question.reading !== undefined;

/** 一、二级的填字题，缺的那个字怎么读（括号里就是完整的拼音）。别的题为 undefined */
export const fillPinyin = (question: PracticeQuestion): string | undefined =>
  (question.type === 'fill_word' && isBeginnerQuestion(question) ? parseFillHint(question.question, true).hint ?? undefined : undefined);

/** 填字题一出来就预先取笔画，点 Check 时不用等：答案字的，形近字的（见 lookAlikes.ts），和一、二级里同音的几个字的（写错时要比，见 soundAlikes.ts） */
export const prefetchWriting = (question: PracticeQuestion): void => {
  loadCharacterData(question.correctAnswer).catch(() => undefined);
  prefetchLookAlikes(question.correctAnswer);
  const pinyin = fillPinyin(question);
  if (pinyin) prefetchSoundAlikes(question.correctAnswer, pinyin);
};

/** 这道题现在是补部件：单独的补部件题，和默认先补部件的填字题（writing：学习者改成手写了） */
export const asksForPart = (question: PracticeQuestion, writing = false): boolean =>
  Boolean(question.part) && (question.type === 'part' || (question.type === 'fill_word' && !writing));

const partsOf = (puzzle: PartPuzzle): string[] => puzzle.options.map(({ part }) => part);

/**
 * 题目卡、选项、结果面板只认论文的几种题：听音、看词选意思、补部件、连词成句答案显示的都是整个词（整句），照释义题排。
 * 补部件的选项是四个部件，答案是缺的那个
 */
export const asPractice = (question: PracticeQuestion, writing = false): ExerciseQuestionPayload => {
  if (asksForPart(question, writing) && question.part) {
    return { ...question, type: 'definition', options: partsOf(question.part), correctAnswer: question.part.answer, optionAudio: {}, optionMeaning: {} };
  }
  return isExtraType(question.type) ? { ...question, type: 'definition' } : question as ExerciseQuestionPayload;
};

/** 选择题、补部件、连词成句对不对（填字题手写、打字的另判，见 answers.ts）。byPart：选的是部件 */
export const isRightChoice = (question: PracticeQuestion, answer: string, byPart = false): boolean =>
  (question.order ? isRightOrder(question.order, answer) : answer === (byPart ? question.part?.answer : question.correctAnswer));

/** 补部件交上去的答案。单独的题记选的部件；填字题的答案是整个字：补对了记这个字，补错了记选了哪个部件（同手写写错时记笔画的说明） */
export const partAnswerText = (question: PracticeQuestion, picked: string): string =>
  (question.type === 'part' ? picked : picked === question.part?.answer ? question.correctAnswer : `[part ${picked}]`);

/** 能选的几项，连词成句是词块。填字题没有：它的 options 是另一种也对的写法（带补部件的，是那几个部件） */
export const choicesOf = (question: PracticeQuestion): string[] =>
  (question.part ? partsOf(question.part) : question.type === 'fill_word' ? [] : question.options);

/** 能选的几项换成这个先后 */
export const withChoices = <T extends PracticeQuestion>(question: T, choices: string[]): T => {
  const { part } = question;
  if (!part) return question.type === 'fill_word' ? question : { ...question, options: choices };
  const options = choices.map(name => part.options.find(option => option.part === name)!);
  return { ...question, part: { ...part, options }, ...(question.type === 'part' ? { options: choices } : {}) };
};

/** 重考时能选的几项换个顺序，不能靠记位置 */
export const mixedChoices = (question: PracticeQuestion, shuffle: <T>(items: T[]) => T[]): string[] =>
  (question.order ? scramble(question.order) : shuffle(choicesOf(question)));

/** 是不是题目给的一项；连词成句是每块正好用一次 */
export const isOffered = (question: PracticeQuestion, answer: string): boolean =>
  (question.order ? orderText([...question.options].sort()) === orderText(answer.split(' ').sort()) : choicesOf(question).indexOf(answer) >= 0);

/** 补部件要画的几个字：题干的那个，和四个部件各照着画的那个 */
export const partCharacters = (puzzle: PartPuzzle): string[] => [puzzle.char, ...puzzle.options.map(option => option.char)];
/** 笔画先取着，做到那道题时不用等 */
export const prefetchPart = (puzzle: PartPuzzle): void => partCharacters(puzzle).forEach(char => void loadCharacterData(char).catch(() => undefined));
