// 网页版 src/lib/exercise/reading.ts 的移植，改动两边要一起改
// 一、二级题目的题干标拼音：考的那个词，答完以前不标
import { cleanCollocation, splitCollocation } from '@/components/CollocationText';
import { completeSentence, parseFillHint } from '@/lib/fillHint';
import { markTarget, rubyPinyin, type RubyWord } from '@/lib/rubyPinyin';
import type { ExerciseQuestionPayload } from '@/lib/types';

const BLANK = /\s*\(\s*\)\s*/;

/** 题干填好以后的整句（整条搭配）和它的每个词。没有拼音（三、四级的题）、和拼音对不上时为 null，照原来的样子只显示中文 */
export const stemWords = (question: ExerciseQuestionPayload, word: string, revealed: boolean): { text: string; words: RubyWord[] } | null => {
  if (!question.reading) return null;
  const stem = question.type === 'fill_word' ? parseFillHint(question.question).stem : question.question;
  const text = cleanCollocation(completeSentence(stem, question.correctAnswer)).replace(/\s+/g, '');
  const words = rubyPinyin(text, question.reading);
  if (!words) return null;
  // 搭配不是句子，开头不大写：照素材写的，中国、汉语、李先生 这样的专名本来就是大写（rubyPinyin 把句首都换成大写）
  const [, first = ''] = /^\s*(?:[^\s/]*\/)?(\S)/.exec(question.reading) ?? [];
  const phrase = question.type === 'collocation' && words[0] ? [{ ...words[0], pinyin: first + words[0].pinyin.slice(1) }, ...words.slice(1)] : words;
  return { text, words: markTarget(phrase, word, '').map(item => (item.target && !revealed
    ? { ...item, pinyin: '', ...(question.type === 'fill_word' ? { reserved: item.pinyin } : {}) } : item)) };
};

/** 搭配题的词块上面各标什么拼音，和 PhraseStem 拆出来的块一一对应；对不上时为 undefined，都不标 */
export const tilePinyin = (question: ExerciseQuestionPayload, word: string, revealed: boolean): string[] | undefined => {
  const found = stemWords(question, word, revealed);
  if (!found) return undefined;
  const queue = [...found.words];
  const out: string[] = [];
  for (const { text, target } of splitCollocation(question.question.replace(BLANK, ` ${word} `), word)) {
    const mine: RubyWord[] = [];
    while (queue.length && mine.map(item => item.zh).join('').length < text.length) mine.push(queue.shift()!);
    if (mine.map(item => item.zh).join('') !== text || mine.some(item => Boolean(item.target) !== target)) return undefined;
    out.push(mine.map(item => item.pinyin).join(' ').trim());
  }
  return queue.length ? undefined : out;
};
