import type { ReactNode } from 'react';
import { StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import Animated from 'react-native-reanimated';
import Text from './Text';
import { ios, textStyle, tidyText } from '@/theme';

/** 一条进度：学过几个、掌握几个。读屏器念 label；外面那层自己念的（整行能点）不传 */
export default function Meter({ value, max, label, style }: { value: number; max: number; label?: string; style?: StyleProp<ViewStyle> }) {
  const share = max > 0 ? Math.min(1, value / max) : 0;
  return (
    <View style={[styles.track, style]} accessible={Boolean(label)} accessibilityLabel={label}>
      {/* 学了一个也要看得见：最少占一个圆点 */}
      <Animated.View style={[styles.bar, { width: `${share * 100}%`, minWidth: value > 0 && max > 0 ? 10 : 0 }]} />
    </View>
  );
}

/** 一个大数字和它的说明，并排放两三个。value 还没取到时放一块占位的（Blank） */
export const Stat = ({ value, children }: { value: ReactNode; children: ReactNode }) => (
  <View style={styles.stat} accessible accessibilityLabel={typeof value === 'string' && typeof children === 'string' ? `${value} ${children}` : undefined}>
    {typeof value === 'string' ? <Text style={styles.value}>{value}</Text> : value}
    <Text style={styles.note} {...tidyText}>{children}</Text>
  </View>
);

const styles = StyleSheet.create({
  track: { height: 10, borderRadius: 5, backgroundColor: ios.fill, overflow: 'hidden' },
  bar: { height: 10, borderRadius: 5, backgroundColor: ios.tint, transitionProperty: 'width', transitionDuration: 500 },
  stat: { flex: 1, minWidth: 0 },
  value: { ...textStyle.headline, fontSize: 24 },
  note: { ...textStyle.note, color: ios.secondary },
});
