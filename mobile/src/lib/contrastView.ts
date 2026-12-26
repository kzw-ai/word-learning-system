// 辨析页（一、二级标拼音的）只有 App 才要自己算的几样：网页由浏览器排，RN 要先算好。素材怎么拆在 contrastLayout.ts
import { keepParticles, type RubyWord } from './rubyPinyin';
import { latinWidth } from './textWidth';
import { textLimit } from '@/theme';

/** 标题下面的规则按句子分开，一句放得下就整句换行，不断在「了 =」后面。问句和它的答案（「Yes or no? Use 吗.」）算一句 */
export const ruleSentences = (text: string): string[] =>
  (text.match(/.+?(?:\.”?(?=\s+[^a-z\s])|$)\s*/g) ?? [text]).map(sentence => sentence.trim()).filter(Boolean);

/** 小测的空位（都是几个字宽）：最少多宽、字两边各留多少、框外面两边各空多少 */
export const BLANK = { min: 2.4, pad: 0.3, side: 0.12 };

/**
 * 小测的空位连两边的空一共几个字宽，按两个词里宽的那个定：答完句子不重新折行，也不会从宽窄看出是哪个词。
 * 只用来估一行放得下几个词，真正的宽度由藏在空位里的两个词撑开。pinyin：拼音的字号是汉字的几倍
 */
export const blankEms = (words: { hanzi: string | null; pinyin: string }[], pinyin: number): number =>
  Math.max(BLANK.min, ...words.map(word => Math.max(Array.from(word.hanzi ?? '').length + BLANK.pad * 2, latinWidth(word.pinyin) * pinyin))) + BLANK.side * 2;

export interface StemSize {
  /** 汉字、拼音现在的字号（已经跟着系统字号变过） */
  font: number;
  small: number;
  /** 一行有多宽 */
  room: number;
  /** 空位几个字宽，见 blankEms */
  blank: number;
}

const zhWidth = (zh: string) => Array.from(zh).reduce((sum, char) => sum + (/[!-~]/.test(char) ? 0.6 : 1), 0);
/** 词和词之间，同 RubySentence */
const GAP = 6;

/** 几个词连着排要多宽（同 RubySentence 的算法）。answer：空位里的词，它的宽度换成空位的 */
export const runWidth = (run: RubyWord[], answer: string, { font, small, blank }: Omit<StemSize, 'room'>): number =>
  run.reduce((sum, word) => sum + Math.max((zhWidth(word.zh) + (word.target ? blank - zhWidth(answer) : 0)) * font, latinWidth(word.pinyin) * small) + GAP, 0);

/**
 * 小测题干里哪几个词和空位排在同一行（stemRuby 的 joined）：那边按平常的字号算的，系统字号调大以后可能放不下，
 * 放不下时先松开后面那个，再松开前面那个。words 传填好以后的（空位有拼音）：答题前后照同样的分，句子不动
 */
export const joinStem = (words: RubyWord[], answer: string, size: StemSize): RubyWord[] => {
  const at = words.findIndex(word => word.target);
  const release = (...loose: number[]) => words.map((word, i) => (loose.includes(i) ? { ...word, joined: false } : word));
  const tries = [words, release(at + 1), release(at, at + 1)];
  // 「的、了、过」跟不跟前一个词要和 RubySentence 判断得一样，不然填上以后会换行
  const held = (list: RubyWord[]) => keepParticles(list, run => runWidth(run, answer, size) <= size.room).find(run => run.some(word => word.target)) ?? [];
  // 字宽是估的，差个百分之几：硬连着的留一点，免得伸进画板的留白
  const best = tries.find(list => runWidth(held(list), answer, size) <= size.room * 0.96) ?? tries[2];
  const run = held(best);
  const from = run.findIndex(word => word.target);
  // 「过、了、的」填上以后带着轻声的拼音，本来就跟着前一个词：没填时也要跟着
  return best.map((word, i) => (i === at ? { ...word, joined: from > 0 } : i === at + 1 ? { ...word, joined: from < run.length - 1 } : word));
};

/** 选项右上角的勾叉（同 OptionTile）：多大、最多放大几倍、离方块外边多远（连 2 的圈）。tight 是有三个字的词 */
const TICK = { plain: { size: 24, inset: 10 }, tight: { size: 20, inset: 6 }, scale: 1.3 };

/**
 * 系统字号调大以后，选项里的词放大到不碰勾叉为止，也不从中间断成两行：两边都让出勾叉的位置，词还在正中间。
 * tile：方块多宽。返回放大以前的字号，照常放大也碰不到的就是 base
 */
export const optionSize = (base: number, chars: number, tile: number, fontScale: number): number => {
  const { size: tick, inset } = chars > 2 ? TICK.tight : TICK.plain;
  const room = tile - 2 * (tick * Math.min(fontScale, TICK.scale) + inset);
  let size = base;
  while (size > 8 && size * chars * Math.min(fontScale, textLimit(size)) > room) size -= 0.25;
  return size;
};

/** 离内容顶端多远 */
export interface Span {
  top: number;
  bottom: number;
}

/** 顶上渐隐的那一条盖不到选项上的勾叉（勾叉离选项上边 4 到 8） */
const FADE = 12;

/**
 * 答完一题，结果面板升起来以后内容区矮了一截：滚到哪里，刚答的那道才看得见；已经看得见的返回 null。
 * 题目连同选项放不下时（矮屏、横屏、系统字号调大）让出题干，露出选项：勾叉在上面。选项自己也放不下的，露出上半截
 */
export const answeredScroll = ({ question, options, y, height, margin }: {
  question: Span;
  options: Span | null;
  /** 现在滚到哪、内容区多高 */
  y: number;
  height: number;
  /** 下面至少留多少 */
  margin: number;
}): number | null => {
  const tall = options !== null && question.bottom - question.top + margin > height;
  const box = tall ? options : question;
  const top = Math.max(0, box.top - (tall ? FADE : 0));
  const seen = tall ? y <= top : options === null || y <= options.top;
  if (box.bottom + margin <= y + height && seen) return null;
  const target = Math.max(0, Math.min(top, box.bottom + margin - height));
  return Math.abs(target - y) < 1 ? null : target;
};
