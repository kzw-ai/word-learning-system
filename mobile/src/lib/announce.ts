import { AccessibilityInfo, Platform } from 'react-native';
import { afterFocusMoves, screenReaderOn } from './screenReader';

/**
 * 让读屏器念一句（没开读屏器时什么也不做）。屏幕上的变化不经过点按的地方时用：答案的对错、没存上的提示。
 * 同时换了题、换了页的，焦点会移到新内容上（见 useReaderFocus），焦点一动正在念的就断了：排在它后面。
 * queue：排在焦点那一处自己的朗读后面。返回的函数取消还没念的
 */
export const announce = (message: string): (() => void) => {
  const say = () => AccessibilityInfo.announceForAccessibilityWithOptions(message, { queue: true });
  if (screenReaderOn()) return afterFocusMoves(say);
  say();
  return () => undefined;
};

/** 答完一题给读屏器念的：对错，错了的连正确答案一起 */
export const resultText = (correct: boolean, answer: string): string => (correct ? 'Correct.' : `Not quite. The answer is ${answer}.`);

/**
 * 结果从底部升起来时念一遍。iOS 上不念：焦点移到面板的标题，标题念的就是这句（见 ResultSheet）。
 * 两样都做的话，焦点一动，后半句的答案就被打断了
 */
export const announceResult = (correct: boolean, answer: string): void => {
  if (Platform.OS !== 'ios') announce(resultText(correct, answer));
};
