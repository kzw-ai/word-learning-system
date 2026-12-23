import { Platform } from 'react-native';

/**
 * 选项给读屏器念的：选项本身加上对错（屏幕上靠颜色和图标）。
 * iOS：名字只放选项，用中文念；对错放在 value 里，用界面语言念（一个标签只能有一种语言）。
 * 安卓：不能指定用什么语言念，而且 value 从有到没有时系统不清掉旧的——下一题还没答，就念出上一题这个位置的
 * 「The correct answer」。所以安卓把对错直接接在名字后面
 */
export const spokenOption = (option: string, verdict?: string, language?: string) =>
  Platform.OS === 'android'
    ? { accessibilityLabel: verdict ? `${option}, ${verdict}` : option }
    : { accessibilityLabel: option, accessibilityLanguage: language, accessibilityValue: { text: verdict } };
