// 网页版 src/lib/exercise/order.ts 的移植，改动两边要一起改
// 连词成句：打乱、判对错、说得出哪几块不在位置上，和学习者排到一半的那一行
import type { OrderPuzzle, PracticeQuestion } from '@/lib/types';

/** 作答记成一串字：词块之间一个空格 */
export const orderText = (tiles: string[]): string => tiles.join(' ');

/** 所有算对的顺序 */
const accepted = ({ tiles, accept }: OrderPuzzle): string[][] => [tiles, ...accept];

export const isRightOrder = (puzzle: OrderPuzzle, answer: string): boolean => accepted(puzzle).some(tiles => orderText(tiles) === answer);

/** 哪几个位置上的词块不对（从 0 起）：和最接近的那种顺序比，位置对的不算。两块放反了就只有这两块 */
export const wrongPlaces = (puzzle: OrderPuzzle, tiles: string[]): number[] =>
  accepted(puzzle).map(right => tiles.map((_, i) => i).filter(i => tiles[i] !== right[i])).reduce((best, wrong) => (wrong.length < best.length ? wrong : best));

/** 排到一半的一行。每格是一块词块（选项里的第几块），或者从中间拿走以后留下的空位（gap：原来放的是哪一块，空位照它那么宽） */
export type Slot = number | { gap: number };
export const isTile = (slot: Slot): slot is number => typeof slot === 'number';

const withoutLastGaps = (row: Slot[]): Slot[] => row.slice(0, row.reduce<number>((end, slot, i) => (isTile(slot) ? i + 1 : end), 0));
/** 放上一块：先补最前面的空位，没有空位接在后面 */
export const placeTile = (row: Slot[], tile: number): Slot[] => {
  if (row.includes(tile)) return row;
  const at = row.findIndex(slot => !isTile(slot));
  return at < 0 ? [...row, tile] : row.map((slot, i) => (i === at ? tile : slot));
};
/** 拿回一块：原处留一个空位，别的不动；最后面的空位不留 */
export const takeTile = (row: Slot[], tile: number): Slot[] => withoutLastGaps(row.map(slot => (slot === tile ? { gap: tile } : slot)));
/** 退格键：拿回最后面那块 */
export const takeLast = (row: Slot[]): Slot[] => withoutLastGaps(row.slice(0, -1));
/** 排好的一整句，还缺几块、中间有空位时为 null */
export const arrangedTiles = (row: Slot[], tiles: string[]): string[] | null =>
  (row.length === tiles.length && row.every(isTile) ? row.map(i => tiles[i as number]) : null);

/**
 * 打乱的词块（tiles）上面各标什么拼音，一块一个。含要考的词的那块答完再标，和题干拼音的规矩一样，先空着；
 * 和它一样的另一块（两个「他」）也空着。后端没给、对不上时为 undefined，都不标
 */
export const pinyinOnTiles = ({ tiles: right, tilePinyin, target }: OrderPuzzle, tiles: string[], revealed: boolean): string[] | undefined => {
  if (!tilePinyin || tilePinyin.length !== right.length || tiles.length !== right.length) return undefined;
  const left = right.map((_, i) => i);
  const places = tiles.map(tile => left.splice(left.findIndex(i => right[i] === tile), 1)[0]);
  if (places.some((place, i) => right[place] !== tiles[i])) return undefined;
  return places.map(place => (!revealed && target !== undefined && right[place] === right[target] ? '' : tilePinyin[place]));
};

const orders = (count: number): number[][] =>
  Array.from({ length: count }, (_, i) => i).reduce<number[][]>(
    all => all.flatMap(some => Array.from({ length: count }, (_, i) => i).filter(i => !some.includes(i)).map(i => [...some, i])), [[]]);

/**
 * 打乱：挨在一起就是对的那几对（「很热，」后面是「多喝」）尽量拆开，读下去就不会直接是答案。词块最多六七个，一种一种排出来挑，
 * 一样好的里面随机。pick 从几种里挑一个
 */
export const scramble = (puzzle: OrderPuzzle, pick: (count: number) => number = count => Math.floor(Math.random() * count)): string[] => {
  const { tiles } = puzzle;
  const pairs = new Set(accepted(puzzle).flatMap(right => right.slice(1).map((tile, i) => `${right[i]} ${tile}`)));
  const scored = orders(tiles.length).map(order => order.map(i => tiles[i])).filter(order => !isRightOrder(puzzle, orderText(order)))
    // 开头就是对的也算漏了一点
    .map(order => ({ order, given: order.slice(1).filter((tile, i) => pairs.has(`${order[i]} ${tile}`)).length * 2 + (accepted(puzzle).some(right => right[0] === order[0]) ? 1 : 0) }));
  const least = Math.min(...scored.map(({ given }) => given));
  const best = scored.filter(({ given }) => given === least);
  return best.length ? best[pick(best.length)].order : tiles;
};

/** 练习页和混合复习用的题目：选项是打乱的词块 */
export const orderQuestion = <T extends PracticeQuestion>(question: T): T =>
  (question.order ? { ...question, options: scramble(question.order) } : question);
