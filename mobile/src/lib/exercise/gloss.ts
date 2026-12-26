// 英文意思放不下时先去掉哪一条（同网页 components/exercise/Gloss.tsx 的 Gloss、fitGloss）
import { splitAsides, splitMeanings } from '@/lib/definition';

/**
 * 收了 cuts 次以后写哪几条。从最后一条起一条一条去掉；几个词性的（text 给一组，每个词性一条）先去各词性后面的，
 * 每个词性的头一个意思最后才去（面：side；noodles）。只剩第一条以后再收一次，去掉它括号里的补充。
 * canCut：还收得动；extra：只剩第一条了，它自己可以多占一行
 */
export const shownMeanings = (text: string | string[], cuts: number): { shown: string[]; canCut: boolean; extra: boolean } => {
  const all = (Array.isArray(text) ? text : [text]).map(splitMeanings).flatMap((meanings, i) => meanings.map((meaning, n) => ({ meaning, lead: i > 0 && n === 0 })));
  const [first = { meaning: '', lead: false }, ...more] = all;
  // 先去的排在前面
  const order = [...more.filter(({ lead }) => !lead).reverse(), ...more.filter(({ lead }) => lead).reverse()];
  const gone = new Set(order.slice(0, cuts));
  const left = more.filter(item => !gone.has(item));
  const plain = splitAsides(first.meaning).filter((_, i) => i % 2 === 0).join('');
  return {
    shown: [cuts > more.length ? plain : first.meaning, ...left.map(({ meaning }) => meaning)],
    canCut: cuts < more.length || (cuts === more.length && plain !== first.meaning),
    extra: left.length === 0,
  };
};
