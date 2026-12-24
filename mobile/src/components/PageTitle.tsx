import type { ReactNode } from 'react';
import { StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import Text from './Text';
import { ios, textStyle, tidyText, useScreenClass } from '@/theme';

/** 每页开头的大标题：左对齐，下面可以跟一句灰字说明。一页只有一个。里面夹的汉字不用另外处理（见 Text） */
export default function PageTitle({ children, sub, style }: { children: ReactNode; sub?: ReactNode; style?: StyleProp<ViewStyle> }) {
  const { short } = useScreenClass();
  return (
    <View style={style}>
      <Text style={[styles.title, short && styles.titleShort]} accessibilityRole="header" {...tidyText}>{children}</Text>
      {sub ? <Text style={[styles.sub, short && styles.subShort]} {...tidyText}>{sub}</Text> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  title: textStyle.title,
  titleShort: { fontSize: 25, lineHeight: 30 },
  sub: { ...textStyle.body, color: ios.secondary, marginTop: 6 },
  subShort: { marginTop: 4 },
});
