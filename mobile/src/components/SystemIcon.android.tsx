import symbols from 'expo-symbols/androidWeights/regular';
import { Text, View } from 'react-native';
import type { SystemIconProps } from './SystemIcon';

export const ICON_FONT: Record<string, number> = { [symbols.name]: symbols.font };

/** 用到的图标在字体里的编号，照 expo-symbols 的 symbols.json 抄的（它不对外给）；测试会对一遍 */
export const GLYPHS: Record<string, number> = {
  error: 0xe000,
  info: 0xe88e,
  close: 0xe5cd,
  arrow_back: 0xe5c4,
  chevron_left: 0xe5cb,
  chevron_right: 0xe5cc,
  menu_book: 0xea19,
  compare_arrows: 0xe915,
  schedule: 0xe8b5,
  history: 0xe889,
  auto_stories: 0xe666,
  calendar_today: 0xe935,
  bar_chart: 0xe26b,
  account_circle: 0xe853,
  tune: 0xe429,
  replay: 0xe042,
  login: 0xea77,
  person_add: 0xe7fe,
  help: 0xe887,
  logout: 0xe9ba,
  delete: 0xe872,
  verified_user: 0xe8e8,
};

/**
 * Material Symbols（expo-symbols 自带的字体）。不用它的 SymbolView：图标是一个字，它没关系统的字号放大，
 * 我们已经按倍数放大过的再被放大一次，比框大，缺一角
 */
export default function SystemIcon({ name, size, color }: SystemIconProps) {
  return (
    <View collapsable={false} accessible={false} style={{ width: size, height: size }}>
      <Text aria-hidden allowFontScaling={false} style={{ fontFamily: symbols.name, color, fontSize: size, lineHeight: size }}>
        {String.fromCharCode(GLYPHS[name.android])}
      </Text>
    </View>
  );
}
