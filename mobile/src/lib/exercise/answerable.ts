import type { PracticeQuestion } from '@/lib/types';

const PAPER = ['definition', 'collocation', 'choose_word', 'fill_word'];

/**
 * 这道题画得出来、答得了。服务器只给说过认得的（见 drawable.ts），以后加了新题型也不该发到这里来；
 * 万一收到，取题时就去掉：卡在一道答不了的题上，后面的都做不了
 */
export const isAnswerable = ({ type, audio, part, order }: PracticeQuestion): boolean => {
  if (type === 'listen') return Boolean(audio);
  if (type === 'part') return Boolean(part);
  if (type === 'order') return Boolean(order);
  return type === 'meaning' || PAPER.indexOf(type) >= 0;
};
