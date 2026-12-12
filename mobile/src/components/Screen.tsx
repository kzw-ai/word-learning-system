import type { ReactNode } from 'react';
import { StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { ios, spacing } from '@/theme';

/**
 * 页面底：iOS 分组浅灰底（systemGroupedBackground），内容在安全区里。
 * center：加载中、出错、空状态这类只有一两行字的页面，内容居中。
 */
export default function Screen({
  children,
  center = false,
  style,
}: {
  children: ReactNode;
  center?: boolean;
  style?: StyleProp<ViewStyle>;
}) {
  return (
    <View style={styles.root}>
      <SafeAreaView style={[styles.safe, center && styles.center, style]}>{children}</SafeAreaView>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: ios.groupedBg },
  safe: { flex: 1 },
  center: { alignItems: 'center', justifyContent: 'center', gap: spacing.md, paddingHorizontal: spacing.xl },
});
