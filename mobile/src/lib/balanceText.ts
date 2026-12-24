import { balancedWidth, lineCount } from './balanceLines';
import { latinWidth } from './textWidth';

/** 占一个字宽的：汉字、全角标点，和系统字体画的箭头 */
const HAN = /[\u2192\u2e80-\u9fff\uff00-\uffef]/;

/**
 * WordSans 每个字母的宽度（千分之几字号），常规、粗体各一份，中间两档字重按比例算（和字体文件差不到千分之三）。
 * 收窄用的是「刚好放得下」的宽度，差一点就多排一行，所以不用 textWidth 里估算的。改了字体（网页仓库 scripts/build_ui_font.py）要跟着重量
 */
const LETTERS = ' !"#$%&\'()*+,-./0123456789:;<=>?@ABCDEFGHIJKLMNOPQRSTUVWXYZ[\\]^_`abcdefghijklmnopqrstuvwxyz{|}~’‘“”…–—';
const REGULAR = [280, 236, 412, 678, 624, 839, 739, 205, 366, 366, 387, 591, 267, 394, 228, 557, 607, 500, 548, 529, 620, 568, 557, 542, 579, 551, 228, 262, 524, 566, 524, 511, 965, 700, 681, 679, 748, 614, 602, 766, 761, 478, 642, 732, 599, 864, 793, 782, 634, 782, 695, 624, 576, 740, 715, 996, 685, 660, 659, 403, 557, 403, 579, 690, 500, 633, 630, 535, 634, 586, 393, 649, 595, 278, 265, 568, 251, 921, 595, 615, 631, 630, 403, 479, 384, 605, 573, 800, 562, 581, 484, 411, 231, 411, 510, 241, 241, 448, 445, 605, 514, 868];
const BOLD = [320, 309, 477, 734, 634, 968, 776, 252, 390, 390, 440, 597, 287, 448, 257, 595, 675, 561, 548, 591, 662, 596, 579, 553, 599, 577, 257, 291, 525, 623, 526, 536, 965, 694, 701, 694, 772, 645, 618, 782, 779, 555, 665, 739, 609, 878, 807, 812, 662, 812, 702, 634, 655, 765, 712, 993, 705, 689, 683, 420, 584, 420, 592, 687, 500, 659, 658, 545, 654, 586, 393, 669, 635, 319, 316, 626, 304, 962, 635, 641, 659, 658, 455, 495, 398, 642, 605, 834, 606, 620, 550, 427, 318, 427, 558, 276, 276, 506, 505, 736, 595, 933];

const letterWidth = (letter: string, weight: number): number => {
  const at = LETTERS.indexOf(letter === '\u00a0' ? ' ' : letter === '\u2011' ? '-' : letter);
  return at < 0 ? latinWidth(letter) : (REGULAR[at] + (BOLD[at] - REGULAR[at]) * ((weight - 400) / 300)) / 1000;
};

/** 一个词大约多宽：汉字、全角标点一个字宽，字母、数字照字体 */
const wordWidth = (word: string, size: number, weight: number, letterSpacing: number): number =>
  Array.from(word).reduce((sum, letter) => sum + (HAN.test(letter) ? size : letterWidth(letter, weight) * size + letterSpacing), 0);

/** 多留一点（四舍五入、字母之间的微调），免得多排出一行 */
const SLACK = 1.015;

/**
 * 一段英文折成几行时，右边要空出多少，每行才差不多长（网页的 text-balance）。
 * 一行放得下、自己写了换行、或者被行数上限截掉的，返回 0
 */
export const balancedInset = (
  text: string,
  room: number,
  { size, weight, letterSpacing = 0, maxLines }: { size: number; weight: number; letterSpacing?: number; maxLines?: number }
): number => {
  if (room <= 0 || text.includes('\n')) return 0;
  const widths = text.split(' ').filter(Boolean).map(word => wordWidth(word, size, weight, letterSpacing));
  const gap = wordWidth(' ', size, weight, letterSpacing);
  if (maxLines && lineCount(widths, room, gap) > maxLines) return 0;
  const width = balancedWidth(widths, room, gap);
  return width === null ? 0 : Math.max(0, Math.floor(room - width * SLACK));
};

/** 连在一起不折行的最多这么多个字母：再长的一行放不下，会从中间断开 */
const LONGEST_RUN = 16;

/** 最后两个词连着，最后一行不只剩一个词。前面至少还有两个词才连（短语自己就是一行）；前一个词已经和别的连着、加起来太长的不连 */
export const keepLastWords = (text: string): string =>
  text.replace(/( )([^ ]+) ([^\s\u3400-\u9fff]{1,10})$/, (all, before: string, run: string, last: string) =>
    (run.length + 1 + last.length > LONGEST_RUN ? all : `${before}${run}\u00a0${last}`));

/**
 * 释义只给这么几行：放不下时留开头几条完整的意思，不截在单词中间（「deep; (of relations or feelings) cl…」只写「deep」）。
 * 第一条自己就放不下的原样返回，由 numberOfLines 截。分号在括号里的不拆
 */
export const fitMeanings = (text: string, room: number, { size, weight, letterSpacing = 0, maxLines }: { size: number; weight: number; letterSpacing?: number; maxLines: number }): string => {
  const gap = wordWidth(' ', size, weight, letterSpacing);
  const fits = (part: string) =>
    lineCount(part.split(' ').filter(Boolean).map(word => wordWidth(word, size, weight, letterSpacing)), room / SLACK, gap) <= maxLines
    && part.split(' ').every(word => wordWidth(word, size, weight, letterSpacing) <= room / SLACK);
  if (room <= 0 || fits(text)) return text;
  const meanings = text.split(/; (?![^(]*\))/);
  for (let count = meanings.length - 1; count > 0; count -= 1) {
    const part = meanings.slice(0, count).join('; ');
    if (fits(part)) return part;
  }
  return text;
};
