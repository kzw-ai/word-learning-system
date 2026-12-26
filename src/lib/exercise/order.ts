// 连词成句：打乱、判对错、说得出从第几块起不对
import type { OrderPuzzle, PracticeQuestion } from '@/src/lib/types';

/** 作答记成一串字：词块之间一个空格 */
export const orderText = (tiles: string[]): string => tiles.join(' ');

/** 所有算对的顺序 */
const accepted = ({ tiles, accept }: OrderPuzzle): string[][] => [tiles, ...accept];

export const isRightOrder = (puzzle: OrderPuzzle, answer: string): boolean => accepted(puzzle).some(tiles => orderText(tiles) === answer);

/** 开头有几块是对的：和最像的那种顺序比 */
export const rightSoFar = (puzzle: OrderPuzzle, tiles: string[]): number =>
  Math.max(...accepted(puzzle).map(right => {
    const wrong = tiles.findIndex((tile, i) => tile !== right[i]);
    return wrong < 0 ? tiles.length : wrong;
  }));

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
