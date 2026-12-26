import { Children, isValidElement, type ComponentRef, type ReactNode, type Ref } from 'react';
import { Platform, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import Text from './Text';
import Zh from './Zh';
import { glue } from '@/lib/zhText';
import { hasHanzi, ios, textStyle, tidyText, useBigText, useScreenClass } from '@/theme';

/** 安卓上夹了汉字的那一行要更高：行高不够时上下各收一截，最后一行 g、y 的尾巴会被切掉（partway through 顺利） */
const ROOM = 4;

/**
 * 每页开头的大标题：左对齐，下面可以跟一句灰字说明。一页只有一个。里面夹的汉字不用另外处理（见 Text）。
 * center：只有一两行字、内容居中的页面（Screen 的 center）
 */
export default function PageTitle({ children, sub, center = false, style, ref }: { children: ReactNode; sub?: ReactNode; center?: boolean; style?: StyleProp<ViewStyle>; /** 大标题那一行，读屏焦点移过去用 */ ref?: Ref<ComponentRef<typeof Text>> }) {
  const { short } = useScreenClass();
  // 系统字号调得很大时，标题里的词（「Phrases with 高速公路」）不拆到两行
  const big = useBigText();
  const words = big && typeof children === 'string' ? children.replace(/[\u3400-\u9fff]{2,6}/g, glue) : null;
  const mixed = Platform.OS === 'android' && Children.toArray(children).some(child => (typeof child === 'string' ? hasHanzi(child) : isValidElement(child) && child.type === Zh));
  return (
    <View style={style}>
      <Text
        ref={ref}
        style={[styles.title, short && styles.titleShort, mixed && { lineHeight: (short ? 30 : 34) + ROOM }, center && styles.center]}
        accessibilityRole="header"
        accessibilityLabel={words === null ? undefined : String(children)}
        {...tidyText}
      >
        {words ?? children}
      </Text>
      {sub ? <Text style={[styles.sub, short && styles.subShort, center && styles.center]} {...tidyText}>{sub}</Text> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  title: textStyle.title,
  titleShort: { fontSize: 25, lineHeight: 30 },
  sub: { ...textStyle.body, color: ios.secondary, marginTop: 6 },
  subShort: { marginTop: 4 },
  center: { textAlign: 'center' },
});
