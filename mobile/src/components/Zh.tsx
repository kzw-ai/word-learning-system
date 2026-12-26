import type { ReactNode } from 'react';
import { StyleSheet, View, type StyleProp, type TextStyle } from 'react-native';
import Text from './Text';

/**
 * 夹在英文里的一个中文词（同网页 components/app/PageTitle.tsx 的 Zh）。别的词不用它也一样，汉字由 Text 自己分出来；
 * 「一」单独夹着像破折号（The character —），垫一小块淡底，看得出是一个字。放在 Text 里用。light：深色底上，垫浅色的
 */
export default function Zh({ children, light = false }: { children: string; light?: boolean }) {
  return <Text style={children === '一' && (light ? styles.oneLight : styles.one)} accessibilityLanguage="zh-CN">{children === '一' ? '\u2009一\u2009' : children}</Text>;
}

/** 单独一个「一」，前后都不是汉字：「一下」里的不算 */
const ALONE = /(?<![\u3400-\u9fff])一(?![\u3400-\u9fff])/;

/** 夹着中文的一段英文：里面单独的「一」垫上底。没有的（几乎都是）原样返回这段文字，折行、字体都照旧 */
export const withZh = (text: string, light = false): ReactNode => {
  const pieces = text.split(ALONE);
  return pieces.length < 2 ? text : pieces.flatMap((piece, i) => (i === 0 ? [piece] : [<Zh key={i} light={light}>一</Zh>, piece]));
};

/** 列表里单独占一行的一个中文词：「一」像一条横线、一块占位的灰条，垫一小块圆角的淡底。别的词就是一段文字 */
export function ZhWord({ children, style, maxFontSizeMultiplier }: { children: string; style?: StyleProp<TextStyle>; maxFontSizeMultiplier?: number }) {
  const word = <Text style={[style, children === '一' && styles.plain]} maxFontSizeMultiplier={maxFontSizeMultiplier} accessibilityLanguage="zh-CN">{children}</Text>;
  return children === '一' ? <View style={styles.tile}>{word}</View> : word;
}

const styles = StyleSheet.create({
  one: { backgroundColor: 'rgba(14, 20, 51, 0.1)' },
  oneLight: { backgroundColor: 'rgba(255, 255, 255, 0.22)' },
  tile: { alignSelf: 'center', borderRadius: 7, paddingHorizontal: 4, backgroundColor: 'rgba(14, 20, 51, 0.1)' },
  // 外面那一块跟着字走，不撑满一行
  plain: { flex: undefined, flexGrow: 0, flexShrink: 0, flexBasis: 'auto' },
});
