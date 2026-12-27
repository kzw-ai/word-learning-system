import React from 'react';
import { FILLED, type FilledTone } from '@/components/learning/Stem';
import { PhraseTiles } from '@/components/learning/WordChip';

const BLANK = /\s*\(\s*\)\s*/;
// 占住空位的符号，只用来分块、算字号，不会显示出来
const HOLD = '▢';

/** 空位外的字加上最长的选项超过这么多个，词块里的字就小得不像大字了：改用 Stem 排成一行 */
const MAX_CHARS = 8;

const slotChars = (options: string[]) => Math.max(2, ...options.map(option => Array.from(option).length));

/** 排不下词块、照一行写的题干：汉字之间分词用的空格去掉，空位两边的不动（正则不用后顾断言，旧 Safari 不认） */
export const joined = (stem: string): string => stem.replace(/([\u3400-\u9fff\uff0c\u3002]) +(?=[\u3400-\u9fff])/g, '$1');

/** 搭配题的题干能不能拆成词块：正好一个空位、整条不长、缺的是整个词 */
export const fitsTiles = (stem: string, options: string[], answer: string, word: string): boolean =>
  stem.split(BLANK).length === 2
  && !(word !== answer && word.includes(answer))
  && Array.from(stem.replace(BLANK, '')).length + slotChars(options) <= MAX_CHARS;

/**
 * 搭配题的题干：一块一块的词，空位是虚线框，选中的词直接填进去，揭晓以后填正确的词（同学习页的搭配卡）。
 * 字号按最长的选项算，选哪一项都不变；空位的宽窄也不变，看不出缺的是几个字
 */
export default function PhraseStem({ stem, options, filled, tone = 'picked', pinyin }: {
  stem: string;
  options: string[];
  /** 填进空位的词；没有就是虚线框 */
  filled?: string | null;
  tone?: FilledTone;
  /** 一、二级：每一块上面的拼音（tilePinyin） */
  pinyin?: string[];
}) {
  const hold = HOLD.repeat(slotChars(options));
  return (
    <PhraseTiles
      text={stem.replace(BLANK, ` ${hold} `)}
      target={hold}
      pinyin={pinyin}
      slot={filled ? (
        <span className={`min-w-[2.9em] h-[1.9em] px-5 rounded-tile inline-flex items-center justify-center font-zh font-medium whitespace-nowrap ${FILLED[tone]}`}>{filled}</span>
      ) : (
        <span className="w-[2.9em] h-[1.9em] shrink-0 rounded-tile border-2 border-dashed border-[#b3bac9]"><span className="sr-only" lang="en"> (blank) </span></span>
      )}
    />
  );
}
