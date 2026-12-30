// 五级只在复习里出的两种题（接口的 face）：没见过的句子里选词（sentence），打出整个词（typed）。
// 判打的是哪一种、给第一个字、答完给学习者看的那句话。App 用同一份
import { needsHanzi, normaliseAnswer } from '@/src/lib/exercise/typedAnswer';
import type { AnswerText } from '@/src/lib/exercise/questions';
import type { ExerciseQuestionPayload } from '@/src/lib/types';

type Faced = { type: string; face?: ExerciseQuestionPayload['face'] };

/** 打出整个词。题型记的是填字题，但缺的是整个词：不能手写，也没有补部件 */
export const isWholeWord = ({ type, face }: Faced): boolean => type === 'fill_word' && face === 'typed';

/** 没见过的句子里选词。题型记的是搭配题 */
export const isSentenceChoice = ({ type, face }: Faced): boolean => type === 'collocation' && face === 'sentence';

/** 带上了旁边的字的（随时 → 随时都），最多多几个字还算对。同后端 TYPED_EXTRA_CHARACTERS */
const EXTRA_CHARACTERS = 2;

/** 比对以前：空格都去掉（有的输入法会在词中间、后面留空格），全角字母变半角，英文小写 */
export const tidyTyped = (typed: string): string => normaliseAnswer(typed).replace(/\s+/g, '');

/**
 * also：说得通的另一个词，请他换一个，不交、不算错；pinyin：还没打出汉字来，也不交；empty：什么都没打
 */
export type TypedVerdict = 'right' | 'also' | 'pinyin' | 'wrong' | 'empty';

export const gradeWholeWord = (typed: string, { correctAnswer, also = [] }: Pick<ExerciseQuestionPayload, 'correctAnswer' | 'also'>): TypedVerdict => {
  const given = tidyTyped(typed);
  const answer = tidyTyped(correctAnswer);
  if (!given) return 'empty';
  if (given.indexOf(answer) >= 0 && Array.from(given).length - Array.from(answer).length <= EXTRA_CHARACTERS) return 'right';
  if (also.some(word => tidyTyped(word) === given)) return 'also';
  return needsHanzi(given, correctAnswer) ? 'pinyin' : 'wrong';
};

/** 「Show the first character」给的那个字 */
export const firstCharacter = ({ correctAnswer }: Pick<ExerciseQuestionPayload, 'correctAnswer'>): string => Array.from(correctAnswer)[0] ?? '';

/** 答完看的、听的那一句（没有拼音）。别的题没有 */
export const facedSentence = (question: ExerciseQuestionPayload): AnswerText | null => (question.face && question.sentence
  ? { text: question.sentence, pinyin: '', translation: question.translation ?? '', audio: question.audio || undefined }
  : null);
