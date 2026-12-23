import { Platform, useWindowDimensions } from 'react-native';

// 复用网页版的配色与规格（styles/globals.css、tailwind.config.js、各页面）。
// 界面文字为英文、学习内容为中文；正文字号不小于 14，按钮高度不小于 36。
export const colors = {
  bgStart: '#f8fafc', // slate-50
  bgEnd: '#f1f5f9', // slate-100
  primary: '#4f46e5', // indigo-600
  primaryDark: '#4338ca', // indigo-700
  primaryDeep: '#3730a3', // indigo-800
  primaryLight: '#6366f1', // indigo-500
  primaryBg: '#eef2ff', // indigo-50
  primaryBorder: '#e0e7ff', // indigo-100
  accent: '#7c3aed', // violet-600
  accentLight: '#8b5cf6', // violet-500
  text: '#0f172a', // slate-900
  textStrong: '#334155', // slate-700
  textMuted: '#475569', // slate-600
  textFaint: '#64748b', // slate-500
  border: '#e2e8f0', // slate-200
  borderStrong: '#cbd5e1', // slate-300
  white: '#ffffff',
  success: '#047857', // emerald-700
  successBg: '#ecfdf5', // emerald-50
  successBorder: '#a7f3d0', // emerald-200
  danger: '#e11d48', // rose-600
  dangerText: '#be123c', // rose-700
  dangerBg: '#fff1f2', // rose-50
  dangerBorder: '#fecdd3', // rose-200
  warning: '#b45309', // amber-700
  amberText: '#92400e', // amber-800
  amberBg: '#fffbeb', // amber-50
  amberBorder: '#fde68a', // amber-200
};

/**
 * iOS 风格（2026-12 改版，参照 Apple Human Interface Guidelines）：分组浅灰底 + 无边框白卡，
 * 文字用系统的 label / secondaryLabel 层级，主色仍是网页版的靛蓝。改版过的页面用这一组，
 * 还没改的页面继续用上面的 colors。
 */
export const ios = {
  groupedBg: '#f2f2f7', // systemGroupedBackground
  surface: '#ffffff', // secondarySystemGroupedBackground
  label: '#111114',
  secondaryLabel: '#67676d', // 白底、灰底、灰按钮上对比度都 ≥ 4.5（同网页）
  tertiaryLabel: '#a1a1a8',
  separator: '#e3e3e8',
  fill: '#e9e9ee', // 未选中的填充（进度条底、字母圆圈）
  // 清透亮雅配色：晴朗钴蓝主色、青玉绿对、珊瑚红错、暖琥珀待重做（避开高饱和红配绿，也不发暗）
  tint: '#2563eb',
  tintPressed: '#1d4ed8',
  tintBg: '#eaf1ff',
  green: '#1b8259', // 图标/字母对比度 ≥ 4.5
  greenBar: '#219167', // 进度条：和底色对比度 ≥ 3（同网页）
  greenBg: '#e8f6f0',
  red: '#c63b35', // 珊瑚红，白底、灰底上对比度都 ≥ 4.5（同网页）
  redBg: '#fdeeed',
  amberBar: '#c2701a', // 练习进度条「待重做」
};

/*
 * 颜色规则（2026-12 调研后定，见 .review/设计调研-UI与UX规范.md）：一种颜色只表示一种意思。
 * 靛蓝 = 这一页的主要操作，以及学习内容里能点的东西（发音、选项）；绿 = 答对；红 = 答错；暖橙 = 成就。
 * 导航栏、步骤条这类控件用单色（同 iOS 26 导航栏）；学习内容（汉字、拼音、释义）一律黑灰；背景不加光晕。
 */

/** 输入框的光标、选中文字的底色、选择手柄：都用主色。不设的话安卓是系统的青绿色 */
export const caret = Platform.select({
  android: { cursorColor: ios.tint, selectionHandleColor: ios.tint, selectionColor: 'rgba(37, 99, 235, 0.25)' },
  default: { selectionColor: ios.tint }, // iOS 上这一个颜色管三处，选中的底色由系统调淡
});

/** 拼音：比汉字浅一级的深灰，靠字号和调号区分，不用颜色 */
export const pinyinColor = '#3a3a40';

/**
 * 分层字体策略：
 * - 大号识字 / 书写示范（词学习主大字、自评大字、临摹对照字、词卡大字等）用霞鹜文楷 GB（WordKai），
 *   与笔顺动画字形一致，所见即所写；
 * - 句段阅读、搭配列表、练习题干与选项、顶栏小字用系统黑体（苹方 / Noto Sans），
 *   小字号更干脆耐读，也帮助学习者适应现实世界里的黑体中文。
 * 字体是霞鹜文楷 GB v1.530 的子集（GB2312 6763 字 + 学习内容用字），按 OFL 的保留名条款改名 WordKai，
 * 授权见 assets/fonts/OFL.txt；在 app/_layout.tsx 里加载。
 * 楷体只有一种粗细：不要加粗（iOS 会退回常规，安卓会生硬地描粗），重点靠字号和颜色。
 */
export const HANZI_FONT = 'WordKai';
export const hanzi = { fontFamily: HANZI_FONT, fontWeight: 'normal' as const };
/** 含汉字的文字才用楷体：题干、选项有时是英文（释义题） */
export const hasHanzi = (s?: string | null) => !!s && /[㐀-鿿]/.test(s);
export const hanziIf = (s?: string | null) => (hasHanzi(s) ? hanzi : null);

/** 成就色：只用于连对、打卡、完成目标 */
export const warm = { icon: '#f97316' };

/** iOS 文字样式（Dynamic Type 默认大小）。正文不低于 14。 */
export const textStyle = {
  largeTitle: { fontSize: 34, fontWeight: '700' as const, letterSpacing: 0.4 },
  title2: { fontSize: 22, fontWeight: '700' as const },
  title3: { fontSize: 20, fontWeight: '600' as const },
  headline: { fontSize: 17, fontWeight: '600' as const },
  body: { fontSize: 17, fontWeight: '400' as const, lineHeight: 24 },
  callout: { fontSize: 16, fontWeight: '400' as const, lineHeight: 22 },
  subheadline: { fontSize: 15, fontWeight: '400' as const, lineHeight: 20 },
};

export const radius = {
  sm: 6,
  md: 8, // lg
  lg: 12, // xl
  xl: 16, // 2xl
  '2xl': 20,
  '3xl': 24,
  full: 9999,
};

export const fontSize = {
  body: 14, // text-sm，正文最小字号
  base: 16, // text-base
  lg: 18, // text-lg
  xl: 20, // text-xl
  '2xl': 24, // text-2xl
  '3xl': 30, // text-3xl
};

export const buttonHeight = {
  min: 36, // h-9，最小触控高度
  md: 40, // h-10
  lg: 44, // h-11
  xl: 48, // h-12，主按钮
};

export const spacing = {
  xs: 4,
  sm: 8,
  md: 12,
  lg: 16,
  xl: 20,
  '2xl': 24,
};

/**
 * 系统大字号（Dynamic Type）：正文、释义、例句、选项、题干不设上限；控件设上限，图标、圆圈跟着字一起变大。
 * nav：顶栏；badge：圆圈里的数字、字母；icon：图标；button：按钮文字；hero：56、80 号这类大汉字
 */
export const MAX_SCALE = { nav: 1.35, badge: 1.6, icon: 1.6, button: 1.8, hero: 1.5 };

/** 当前字号倍率，不超过 max（不传就是系统的倍率） */
export const useScale = (max = Infinity) => Math.min(useWindowDimensions().fontScale, max);

/** 折行：英文说明、短句的最后一行不只剩一个词 */
export const tidyText = { lineBreakStrategyIOS: 'push-out', textBreakStrategy: 'balanced' } as const;

/**
 * 八成多的词只有一条例句、一两条搭配：照列表的字号排，一屏八成是空的，前一页的大字到这里突然变成小字。
 * 不超过这么多条时放大，和词页的主卡一个分量（同网页 WordBlocks）
 */
export const FEW = 2;
