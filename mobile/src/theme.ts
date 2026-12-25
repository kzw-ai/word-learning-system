import { useMemo } from 'react';
import { Platform, useWindowDimensions, type TextStyle } from 'react-native';
import { initialWindowMetrics } from 'react-native-safe-area-context';

/**
 * 颜色，和网页同一套（网页仓库 tailwind.config.js 的 ios，改了要两边一起改）。灰都带一点蓝，和主色一家。
 * 一种颜色只表示一种意思：tint 蓝 = 能点的操作、正在学的这个词（蓝底托着的田字格、蓝圈）；
 * green = 答对；red = 答错；amber = 待重做；warm 暖橙 = 成就。
 * 汉字一律用 label，不染色（染了色认得更慢），颜色只放在底、圈、勾叉上
 */
export const ios = {
  surface: '#ffffff', // 页面底、画板里的白块
  bg: '#eff2fa', // 画板
  fill: '#e2e7f3', // 没到的进度、禁用的按钮、按下去的底色
  separator: '#dfe4f0',
  line: '#d9e0f0', // 画板里的细线
  edge: '#cfd6e8', // 选项、输入框这类白底控件的描边和厚底边
  grid: '#d3daef', // 田字格的虚线
  label: '#0e1433',
  pinyin: '#3a4263',
  secondary: '#5a6180',
  tertiary: '#767e96', // 只给禁用、变浅的
  tint: '#2347e5',
  tintPressed: '#1a37bd',
  tintSoft: '#a9b9fb', // 做过的步骤
  tintBg: '#d8e1ff', // 放在浅灰画板上也看得出来
  green: '#0d7a4e',
  greenBar: '#17a36b',
  greenBg: '#dcf6e8',
  red: '#c4282f',
  redBg: '#ffe8e8',
  amberBar: '#c2701a',
  warm: '#f97316',
  blank: '#b3bac9', // 空位的虚线
  scrim: 'rgba(14, 20, 51, 0.45)', // 提示层底下的遮罩
};

/** 成就色：只用于连对、都复习完、都学完 */
export const warm = { icon: ios.warm };

/** 输入框的光标、选中文字的底色、选择手柄：都用主色。不设的话安卓是系统的青绿色 */
export const caret = Platform.select({
  android: { cursorColor: ios.tint, selectionHandleColor: ios.tint, selectionColor: 'rgba(35, 71, 229, 0.25)' },
  default: { selectionColor: ios.tint }, // iOS 上这一个颜色管三处，选中的底色由系统调淡
});

/**
 * 三种字体，各管一类字（同网页的 font-sans、font-zh、font-hanzi）：
 * - 英文和拼音：WordSans（由 Lexend 改，拼音字母齐全），两个平台一个样子。四个字重是四个字体文件，安卓上只能按名字选，
 *   在常规体上写 fontWeight 是描粗的。所以界面文字都用 components/Text：样式里照常写 fontWeight，由它换成对应的字体；
 * - 认读的汉字（标题里夹的词、词块、选项、句子、列表、按钮）：系统黑体，字重 500 或 600，和手机、路牌、菜单上看到的一样。
 *   WordSans 没有汉字，components/Text 会把一行里的汉字分出来换成黑体，不用自己拆；
 * - 看字形、要写的大字（田字格里的词和单字、笔顺、书写对照，56 以上）：霞鹜文楷 GB 的子集，改名 WordKai，只有一种粗细，不要加粗。
 * 授权见 assets/fonts/OFL.txt、OFL-WordSans.txt；都在 app/_layout.tsx 里、启动画面收起之前加载好。
 */
export const HANZI_FONT = 'WordKai';
export const hanzi = { fontFamily: HANZI_FONT, fontWeight: 'normal' as const };

const WORD_SANS = { 400: 'WordSans-Regular', 500: 'WordSans-Medium', 600: 'WordSans-SemiBold', 700: 'WordSans-Bold' } as const;
export type Weight = keyof typeof WORD_SANS;

/** fontWeight 的各种写法归到四档 */
export const toWeight = (weight: TextStyle['fontWeight']): Weight => {
  const n = weight === 'bold' ? 700 : weight === undefined || weight === 'normal' ? 400 : Number(weight) || 400;
  return n >= 650 ? 700 : n >= 550 ? 600 : n >= 450 ? 500 : 400;
};

/**
 * 英文、拼音的字体。只有用不了 components/Text 的地方（TextInput、标签栏）才直接用。
 * fontWeight 和字体文件的字重写成一样的：英文不会被描粗，夹在里面的汉字（安卓退回系统黑体）才有同样的粗细
 */
export const latinFont = (weight: Weight = 400) => ({ fontFamily: WORD_SANS[weight], fontWeight: `${weight}` as const });

/**
 * 认读的汉字的字体，字距正常。苹方最粗是 600。安卓不写字体名：写了 sans-serif 就只有常规和粗体两种，
 * 不写的话系统黑体各种字重都有，套在 WordSans 里面时汉字也自动退回系统黑体
 */
export const zhFont = (weight: Weight = 500) => ({
  ...(Platform.OS === 'ios' ? { fontFamily: 'PingFang SC' } : null),
  fontWeight: `${Math.min(weight, 600) as 400 | 500 | 600}` as const,
  letterSpacing: 0,
});

/** useFonts 用 */
export const FONT_FILES = {
  [HANZI_FONT]: require('../assets/fonts/WordKai-Regular.ttf'),
  'WordSans-Regular': require('../assets/fonts/WordSans-Regular.ttf'),
  'WordSans-Medium': require('../assets/fonts/WordSans-Medium.ttf'),
  'WordSans-SemiBold': require('../assets/fonts/WordSans-SemiBold.ttf'),
  'WordSans-Bold': require('../assets/fonts/WordSans-Bold.ttf'),
};

export const hasHanzi = (s?: string | null) => !!s && /[㐀-鿿]/.test(s);

/**
 * 字号只用这几档（同网页，都带行高、字距）：最大的标题 display、页面标题 title、放大的释义 headline、引导语 lead、
 * 正文 body、次要说明 note、标签 cap（只给星期、步骤名）。大字汉字例外
 */
export const textStyle = {
  display: { fontSize: 34, lineHeight: 38, letterSpacing: -1.1, fontWeight: '700' as const },
  title: { fontSize: 28, lineHeight: 34, letterSpacing: -0.8, fontWeight: '700' as const },
  headline: { fontSize: 22, lineHeight: 29, letterSpacing: -0.45, fontWeight: '700' as const },
  lead: { fontSize: 19, lineHeight: 27, letterSpacing: -0.2, fontWeight: '400' as const },
  body: { fontSize: 17, lineHeight: 25, letterSpacing: -0.15, fontWeight: '400' as const },
  note: { fontSize: 15, lineHeight: 21, letterSpacing: 0, fontWeight: '400' as const },
  cap: { fontSize: 13, lineHeight: 17, letterSpacing: 0, fontWeight: '400' as const },
};

/** 拼音：字距正常，字重 500 */
export const pinyinStyle = { color: ios.pinyin, fontWeight: '500' as const, letterSpacing: 0 };

/** 圆角：画板 24、画板里的词块和选项 20、行内小块和输入框 14 */
export const radius = { panel: 24, tile: 20, chip: 14, full: 9999 };

export const spacing = { xs: 4, sm: 8, md: 12, lg: 16, xl: 20, '2xl': 24 };

/** 页面左右的留白、画板里面的留白 */
export const GUTTER = 20;

/** 主次按钮的高度 */
export const BUTTON_HEIGHT = 54;

/**
 * 屏幕的几种情况（同网页的断点）：short 矮屏（iPhone SE 这类）收紧间距，不用滚动就放得下；roomy 高屏，图形大一号；
 * narrow 窄屏（不到 360 宽，或开了放大显示的手机）。高度不算状态栏和底部横条，标签栏照算在里面
 */
export const useScreenClass = () => {
  const { width, height } = useWindowDimensions();
  return useMemo(() => {
    const insets = initialWindowMetrics?.insets;
    const usable = height - (insets?.top ?? 0) - (insets?.bottom ?? 0);
    return { short: usable <= 700, roomy: usable >= 760, narrow: width < 360, width, height, usable };
  }, [width, height]);
};

/**
 * 系统大字号（Dynamic Type）：正文、释义、例句、选项、题干的上限按字号定（见 textLimit）；控件另设上限，图标、圆圈跟着字一起变大。
 * nav：顶栏；badge：圆圈里的数字、字母；icon：图标；button：按钮文字；hero：56、80 号这类大汉字
 */
export const MAX_SCALE = { nav: 1.35, badge: 1.6, icon: 1.6, button: 1.8, hero: 1.5 };

/**
 * 系统字号调到辅助功能那几档（iPhone 1.79 到 3.57 倍；普通档最大 1.35 倍）。这时一行放不下的换成上下排、不再截断。
 * 普通档的样子不变：为大字号改的版式都要先看它
 */
export const BIG_TEXT = 1.4;
export const useBigText = () => useWindowDimensions().fontScale > BIG_TEXT;

/**
 * 一种字号最多放大几倍。正文 2 倍（17 到 34）；标题本来就大，少放大一点（28 到 43、34 到 48），还是比正文大。
 * 都跟着系统放大到 3.57 倍的话，一行只排得下几个字母，单词从中间断开。components/Text 自己按它来，写了 maxFontSizeMultiplier 的除外
 */
export const textLimit = (size: number) => Math.max(BIG_TEXT, size <= 17 ? 2 : (34 + (size - 17) * 0.8) / size);

/** 当前字号倍率，不超过 max（不传就是系统的倍率） */
export const useScale = (max = Infinity) => Math.min(useWindowDimensions().fontScale, max);
/** 这么大的字实际放大几倍：自己算字号、行高、宽度的地方用，和 components/Text 一致 */
export const useTextScale = (size: number) => useScale(textLimit(size));

/** 折行：标题、短句每行差不多长，最后一行不只剩一个词（网页的 text-balance） */
export const tidyText = { lineBreakStrategyIOS: 'push-out', textBreakStrategy: 'balanced' } as const;
/** 折行：成段的说明照常排满每一行，只是最后一行不只剩一个词（网页的 text-tidy） */
export const proseText = { lineBreakStrategyIOS: 'push-out', textBreakStrategy: 'highQuality' } as const;

/** 不超过这么多条搭配、例句时每条一块画板、词块放大；更多条的排成一块画板里的列表（同网页 WordBlocks） */
export const FEW = 2;
