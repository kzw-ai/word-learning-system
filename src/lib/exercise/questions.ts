import { cleanCollocation } from '@/components/CollocationText';
import type { WordData } from '@/hooks/useWordData';
import { definitionSenses, loosen } from '@/src/lib/definition';
import { isRightOrder, orderText } from '@/src/lib/exercise/order';
import { facedSentence, isWholeWord } from '@/src/lib/exercise/upper';
import { completeSentence, parseFillHint } from '@/src/lib/fillHint';
import { pinyinLine } from '@/src/lib/pinyinLine';
import type { ExerciseQuestionPayload, PracticeQuestion } from '@/src/lib/types';

/** 这一轮里的一道题。originIndex：在原来那几道题里排第几（从 0 起），最后再考的那次沿用，进度条按它找到自己那一段 */
export type RoundQuestion = PracticeQuestion & { originIndex: number };

/** 连词成句答完以后看的、听的是整句；别的题没有。given：学习者排的那一串，排成另一种也对的顺序时说一声 */
export const sentenceToSay = ({ order }: PracticeQuestion, given: string): AnswerText | undefined =>
  (order ? {
    text: order.sentence, pinyin: order.pinyin ? pinyinLine(order.pinyin) : '', translation: order.translation, audio: order.audio || undefined,
    pieces: order.tiles.join('') === order.sentence ? order.tiles : undefined,
    another: isRightOrder(order, given) && given !== orderText(order.tiles)
  } : undefined);

/** 填字题用手写还是打字 */
export type FillMode = 'write' | 'type';

/** 再考时选项换个顺序，不能靠记位置 */
export const shuffled = <T,>(items: T[]): T[] => {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
};

/** 题目上面的大标题：这一题要做什么。tracing：格子里垫着字，照着描 */
export const questionTitle = (question: ExerciseQuestionPayload, mode: FillMode, tracing = false): string => ({
  definition: 'Which word means this?',
  collocation: question.face === 'sentence' ? 'Complete the sentence' : 'Complete the phrase',
  choose_word: 'Complete the sentence',
  fill_word: isWholeWord(question) ? 'Type the missing word' : tracing ? 'Trace the character' : `${mode === 'write' ? 'Write' : 'Type'} the missing character`
})[question.type];

export const isHanzi = (text: string): boolean => /[\u4e00-\u9fa5]/.test(text);

/** 选项排成两列大方块，还是一列长条：英文、四个字以上的中文，方块里放不下 */
export const hasLongOptions = (options: string[]): boolean => options.some(option => !isHanzi(option) || Array.from(option).length > 3);

const compact = (text: string) => text.replace(/\s+/g, '');

/** 答完以后要给学习者看、听的那一条：整条搭配、整句。没有拼音、翻译时为空 */
export interface AnswerText {
  text: string;
  pinyin: string;
  translation: string;
  audio?: string;
  /** 折行时不拆开的几块（连词成句的词块：「今天晴了」不断在「晴」后面）。没有的话自动分词 */
  pieces?: string[];
  /** 学习者答的是另一种也对的说法 */
  another?: boolean;
}

/** 填好的整句：正好是这个词的例句就带上它的拼音、翻译和录音，不是就只有原文（用浏览器朗读）。五级的两种题整句跟着题来 */
export const answerSentence = (question: ExerciseQuestionPayload, word: WordData | null): AnswerText | null => {
  const faced = facedSentence(question);
  if (faced) return faced;
  if (question.type !== 'choose_word' && question.type !== 'fill_word') return null;
  const stem = question.type === 'fill_word' ? parseFillHint(question.question).stem : question.question;
  const text = completeSentence(stem, question.correctAnswer);
  const example = word?.examples?.find(item => compact(item.sentence) === compact(text));
  return example
    ? { text: example.sentence, pinyin: example.pinyin ? pinyinLine(example.pinyin) : '', translation: example.translation ?? question.translation ?? '', audio: example.audio }
    : { text, pinyin: '', translation: question.translation ?? '' };
};

/** 填好的整条搭配：词条里有这一条就带上它的拼音、翻译和录音。句子里选词的不是搭配，用 answerSentence */
export const answerPhrase = (question: ExerciseQuestionPayload, word: WordData | null): AnswerText | null => {
  if (question.type !== 'collocation' || question.face) return null;
  const text = completeSentence(question.question, question.correctAnswer);
  const item = word?.collocations?.find(({ collocation }) => compact(cleanCollocation(collocation)) === compact(text));
  return {
    text: cleanCollocation(text),
    pinyin: item?.pinyin ? pinyinLine(item.pinyin, true) : '',
    translation: question.gloss || item?.translation || '',
    audio: item?.audio
  };
};

/**
 * 顺带提一句这个词的意思：只取第一条。definitionSenses 把 18 个字母以内的一条粘住不折行，
 * 放进和田字格并排的窄栏会伸出去被切掉，所以窄栏里只粘 12 个字母以内的（narrow）
 */
export const briefMeaning = (definition: string, narrow = false): string => {
  const text = definitionSenses(definition)[0]?.text ?? '';
  return narrow ? loosen(text) : text;
};

/** 每个词性的意思各一条，放在窄栏里（同 briefMeaning 的 narrow） */
export const everyMeaning = (definition: string): string[] => definitionSenses(definition).map(({ text }) => loosen(text));
