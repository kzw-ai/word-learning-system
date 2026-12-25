import { Platform, StyleSheet } from 'react-native';
import Text from './Text';
import { ios } from '@/theme';

// 数字只占行高的七成，多出来的用负边距收掉；它在行里偏上还是偏下，两个平台不一样，补到和右边的字居中对齐
const RAISE = Platform.OS === 'android' ? -0.135 : 0.015;

/** 深蓝画板里的一个大数字（到期几个词、还剩几道题），右边跟着说明 */
export default function BigCount({ children, size }: { children: number; size: number }) {
  return (
    <Text style={[styles.count, { fontSize: size, lineHeight: size, marginTop: size * RAISE, marginBottom: -size * (0.2 + RAISE) }]} maxFontSizeMultiplier={1.15}>{children}</Text>
  );
}

const styles = StyleSheet.create({
  count: { fontWeight: '700', letterSpacing: -2, color: ios.surface },
});
