// 网页版 src/lib/exercise/questions.ts 的移植，改动两边要一起改
import { cleanCollocation } from '@/components/CollocationText';
import type { WordData } from '@/hooks/useWordData';
import { definitionSenses } from '@/lib/definition';
import { completeSentence, parseFillHint } from '@/lib/fillHint';
import { pinyinLine } from '@/lib/pinyinLine';
import type { ExerciseQuestionPayload } from '@/lib/types';

/** 这一轮里的一道题。originIndex：在原来那几道题里排第几（从 0 起），最后再考的那次沿用，进度条按它找到自己那一段 */
export type RoundQuestion = ExerciseQuestionPayload & { originIndex: number };

/** 填字题用手写还是打字 */
export type FillMode = 'write' | 'type';

/** 再考一遍时选项打乱顺序，避免靠位置蒙对 */
export const shuffled = <T,>(items: T[]): T[] => {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
};

/** 题目上面那行小字：这一题要做什么 */
export const questionTitle = (type: ExerciseQuestionPayload['type'], mode: FillMode): string => ({
  definition: 'Which word means this?',
  collocation: 'Complete the phrase',
  choose_word: 'Complete the sentence',
  fill_word: `${mode === 'write' ? 'Write' : 'Type'} the missing character`,
})[type] ?? 'Practice';

export const isHanzi = (text: string): boolean => /[\u4e00-\u9fa5]/.test(text);

/** 选项排成两列大方块，还是一列长条：英文、四个字以上的中文，方块里放不下 */
export const hasLongOptions = (options: string[]): boolean => options.some(option => !isHanzi(option) || Array.from(option).length > 3);

/** 选项后面的括号注释（等级之类）不读、不算在词里 */
export const plainOption = (option: string): string => option.replace(/（[^）]*）/g, '');

const compact = (text: string) => text.replace(/\s+/g, '');

/** 答完以后要给学习者看、听的那一条：整条搭配、整句。没有拼音、翻译时为空 */
export interface AnswerText {
  text: string;
  pinyin: string;
  translation: string;
  audio?: string;
  /** 例句的拼音素材（带分词）：折行时不拆开词 */
  segmented?: string;
}

/** 填好的整句：正好是这个词的例句就带上它的拼音、翻译和录音，不是就只有原文（用系统朗读） */
export const answerSentence = (question: ExerciseQuestionPayload, word: WordData | null | undefined): AnswerText | null => {
  if (question.type !== 'choose_word' && question.type !== 'fill_word') return null;
  const stem = question.type === 'fill_word' ? parseFillHint(question.question).stem : question.question;
  const text = completeSentence(stem, question.correctAnswer);
  const example = word?.examples?.find(item => compact(item.sentence) === compact(text));
  return example
    ? { text: example.sentence, pinyin: example.pinyin ? pinyinLine(example.pinyin) : '', translation: example.translation ?? '', audio: example.audio || undefined, segmented: example.pinyin || undefined }
    : { text, pinyin: '', translation: '' };
};

/** 填好的整条搭配：词条里有这一条就带上它的拼音、翻译和录音 */
export const answerPhrase = (question: ExerciseQuestionPayload, word: WordData | null | undefined): AnswerText | null => {
  if (question.type !== 'collocation') return null;
  const text = completeSentence(question.question, question.correctAnswer);
  const item = word?.collocations?.find(({ collocation }) => compact(cleanCollocation(collocation)) === compact(cleanCollocation(text)));
  return {
    text: cleanCollocation(text),
    pinyin: item?.pinyin ? pinyinLine(item.pinyin, true) : '',
    translation: question.gloss || item?.translation || '',
    audio: item?.audio || undefined,
  };
};

/**
 * 顺带提一句这个词的意思：只取第一个词性的那几条。definitionSenses 把 18 个字母以内的一条粘住不折行，
 * 放进和田字格并排的窄栏会伸出去，所以窄栏里只粘 12 个字母以内的（narrow）
 */
export const firstSense = (definition: string, narrow = false): string => {
  const text = definitionSenses(definition)[0]?.text ?? '';
  return narrow ? text.split('; ').map(meaning => (meaning.length > 12 ? meaning.replace(/\u00a0/g, ' ') : meaning)).join('; ') : text;
};

/** 题目里已经写着英文时，矮屏的面板只写第一条意思，后面几条收起来：少一行，选项就不会被顶走。分号在括号里的不拆 */
export const firstMeaning = (text: string): string => {
  const at = text.indexOf('; ');
  const first = text.slice(0, at);
  return at < 0 || first.split('(').length !== first.split(')').length ? text : first;
};
