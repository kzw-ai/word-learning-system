// 汉字页的部件、同部件的字，和词页照片旁边的意思怎么排。网页由浏览器按内容分宽度，RN 不会替文字留出最长那个单词的宽度
// （挤窄了会从单词中间断开），所以先按字宽算好。都是纯计算，画的在 CharacterParts、WordBlocks
import { longestWord } from './balanceText';

const HAN = /[\u2e80-\u9fff\uff00-\uffef]/g;

/** 整段排成一行有几个字号宽。声调去掉再量：字宽表里只有不带声调的字母，两种一样宽 */
export const lineEms = (text: string, weight = 400): number =>
  (text.match(HAN)?.length ?? 0)
  + longestWord(text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(HAN, '').replace(/ /g, '\u00a0').replace(/-/g, '\u2011'), weight);

/** 一个部件旁边的两行字 */
export interface PartText {
  label: string;
  value?: string;
  /** 只剩字形、古时表音的：没有白底 */
  quiet?: boolean;
}

export interface PartsLayout {
  /** column：图在上、字在下，居中；row：图在左、字在右 */
  style: 'column' | 'row';
  /** 每一块多宽，按顺序排，一行放不下的换到下一行 */
  widths: number[];
}

interface Block { natural: number; min: number; grow: boolean }

/**
 * 一行里几块分宽度：放得下时把多出来的分给要撑开的。放不下时谁也不窄过自己最长的那个词，剩下的先给差得最少的那块，
 * 让它不折行，只折另一块（大家一起匀的话，差一点点也两块都折）
 */
const share = (blocks: Block[], room: number): number[] => {
  const natural = blocks.reduce((sum, block) => sum + block.natural, 0);
  if (natural <= room) {
    const growing = blocks.filter(block => block.grow).length;
    return blocks.map(block => Math.floor(block.natural + (block.grow ? (room - natural) / growing : 0)));
  }
  let spare = room - blocks.reduce((sum, block) => sum + block.min, 0);
  const widths = blocks.map(block => block.min);
  const short = (i: number) => blocks[i].natural - blocks[i].min;
  for (const i of blocks.map((_, at) => at).sort((a, b) => short(a) - short(b))) {
    const more = Math.max(0, Math.min(short(i), spare));
    widths[i] += more;
    spare -= more;
  }
  return widths.map(Math.floor);
};

/** 几块一样宽；有一块不够宽的先给够，其余的平分 */
const equal = (mins: number[], room: number): number[] => {
  const fixed = new Set<number>();
  for (;;) {
    const left = room - Array.from(fixed).reduce((sum, i) => sum + mins[i], 0);
    const each = left / (mins.length - fixed.size || 1);
    const tight = mins.findIndex((min, i) => !fixed.has(i) && min > each);
    if (tight < 0) return mins.map((min, i) => Math.floor(fixed.has(i) ? min : each));
    fixed.add(tight);
  }
};

const sum = (values: number[], gap: number) => values.reduce((all, value) => all + value, 0) + gap * (values.length - 1);

/** 部件卡片之间的空 */
export const partGap = (large: boolean) => (large ? 10 : 8);

/**
 * 部件卡片。单字词的大（large），图在上、字在下，几块一样宽；多字词的小，图在左、字在右，宽度跟着字数分。
 * 大的在矮屏上、或者系统字号调大排不下时也改成图在左。两块还排不下就一块占一行，三块的放得下几块是几块。
 * room：有多宽可以用；glyph：图多大；scale：标签、第二行的字各放大几倍
 */
export const layoutParts = (texts: PartText[], room: number, { large, short, narrow, glyph, scale }: {
  large: boolean; short: boolean; narrow: boolean; glyph: number; scale: { label: number; value: number };
}): PartsLayout => {
  const label = 15 * scale.label;
  const value = (large ? 17 : 15) * scale.value;
  const weight = (text: PartText) => (text.quiet ? 400 : 600);
  const whole = (text: PartText) => Math.max(lineEms(text.label) * label, text.value ? lineEms(text.value, weight(text)) * value : 0) + 1;
  const longest = (text: PartText, keepLabel: boolean, keepValue: number) => Math.max(
    (keepLabel ? lineEms(text.label) : longestWord(text.label, 400)) * label,
    text.value ? (text.value.length <= keepValue ? lineEms(text.value, weight(text)) : longestWord(text.value, weight(text))) * value : 0,
  ) + 1;
  if (large && !short) {
    const mins = texts.map(text => Math.max(glyph, longest(text, !(narrow && text.quiet), 10)) + PART.column.x * 2);
    if (sum(mins, partGap(true)) <= room) return { style: 'column', widths: equal(mins, room - partGap(true) * (texts.length - 1)) };
  }
  const gap = partGap(large);
  const { left, right, between } = partPadding(large, narrow);
  const blocks = texts.map((text): Block => {
    // 没有底色的两边不留空，少折一些行
    const around = glyph + between + (text.quiet ? 0 : left + right);
    return { natural: Math.min(room, around + whole(text)), min: Math.min(room, around + longest(text, false, large ? 0 : 8)), grow: large || !text.quiet };
  });
  const rows: Block[][] = [];
  const width = (row: Block[], key: 'natural' | 'min') => sum(row.map(block => block[key]), gap);
  // 两块的挤一挤排在一行；三块的按原来的宽度排，排不下的换行
  if (blocks.length <= 2 && width(blocks, 'min') <= room) rows.push(blocks);
  else {
    for (const block of blocks) {
      const last = rows[rows.length - 1];
      if (last && blocks.length > 2 && width([...last, block], 'natural') <= room) last.push(block);
      else rows.push([block]);
    }
  }
  return { style: 'row', widths: rows.flatMap(row => share(row, room - gap * (row.length - 1))) };
};

/** 卡片里面的留白。图在左的，没有底色的（quiet）左右不留 */
export const PART = { column: { x: 8, y: 10, between: 6 } } as const;
export const partPadding = (large: boolean, narrow: boolean) =>
  (large ? { left: 6, right: narrow ? 6 : 10, between: narrow ? 6 : 8 } : { left: 4, right: 6, between: 6 });

/** 部件的图多大。不跟着系统字号变 */
export const partGlyph = (large: boolean, { short, roomy, width }: { short: boolean; roomy: boolean; width: number }): number => {
  if (width < 360) return 36;
  if (!large) return width < 375 ? 36 : 40;
  return short ? 48 : roomy ? 76 : 56;
};

/** 同部件的字（单字词的）一行排几个：平常三个，读音、意思里最长的词放不下时两个、一个 */
export const familyColumns = (chars: { pinyin: string; definition: string }[], room: number, scale: number): number => {
  const need = Math.max(...chars.map(({ pinyin, definition }) => Math.max(
    24 + 4 + lineEms(pinyin) * 15,
    (definition.length <= 10 ? lineEms(definition) : longestWord(definition, 400)) * 15,
  ))) * scale;
  return [3, 2].find(columns => need <= (room - 10 * (columns - 1)) / columns) ?? 1;
};

/**
 * 带讲解的字，画板里的第一行：左边田字格，右边拼音、意思。
 * size：田字格的边长。单字词的大（150 以内），多字词的 92，右边最长的词放不下时再小一点；
 * below：缩小了还是放不下（系统字号调大、窄屏）：意思挪到田字格下面，占满整块
 * inner：画板里面的宽度；pinyin、word：拼音、意思里最长的一段各多宽；scale：系统字号的倍数
 */
export const notedCard = ({ inner, single, narrow, pinyin, word, scale }: { inner: number; single: boolean; narrow: boolean; pinyin: number; word: number; scale: number }): { size: number; below: boolean } => {
  // 单字词的喇叭在拼音那一行，意思占满右边一栏（平常 162）；多字词的喇叭在最右边
  const around = single ? (narrow ? 12 : 16) : narrow ? 60 : 64;
  const need = single ? Math.max(pinyin + 8 + 44, word) : Math.max(pinyin, word);
  const [least, most] = single ? [96, 150] : [72, 92];
  const size = Math.round(Math.max(least, Math.min(most, inner - around - Math.max(need, single ? 48 + 114 * scale : 0))));
  return { size, below: inner - around - size < need };
};

/** 词页的照片多大。不跟着系统字号变 */
export const photoSize = ({ roomy, width }: { roomy: boolean; width: number }): number => (width < 375 ? 100 : roomy ? 128 : 116);

/**
 * 照片旁边的意思用第几档字号：从 from 那一档起，最长的一段放得下为止；整条粘着放不下、拆开单词就放得下的，拆开（loose）。
 * 最小的一档也放不下返回 null：照片挪到意思下面。sizes：每一档现在的字号（已经跟着系统字号变过）和字重
 */
export const besidePhoto = (text: string, column: number, sizes: { size: number; weight: number }[], from: number): { step: number; loose: boolean } | null => {
  for (let step = from; step < sizes.length; step += 1) {
    const { size, weight } = sizes[step];
    // 每条意思后面跟着分号
    const fits = (words: string) => longestWord(`${words};`, weight) * size + 1 <= column;
    if (fits(text)) return { step, loose: false };
    if (fits(text.replace(/\u00a0/g, ' '))) return { step, loose: true };
  }
  return null;
};
