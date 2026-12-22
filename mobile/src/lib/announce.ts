import { AccessibilityInfo } from 'react-native';

/**
 * 让读屏器念一句（没开读屏器时什么也不做）。屏幕上的变化不经过点按的地方时用：答案的对错、没存上的提示。
 * queue：排在按钮自己的朗读后面。iOS 上点完按钮焦点会动一下，不排队的话这句话常常被打断
 */
export const announce = (message: string): void => {
  AccessibilityInfo.announceForAccessibilityWithOptions(message, { queue: true });
};
