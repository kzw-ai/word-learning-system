import { useEffect } from 'react';
import { StyleSheet, Text, View, type StyleProp, type ViewStyle } from 'react-native';
import Icon from './Icon';
import { announce } from '@/lib/announce';
import { ios, spacing, textStyle, tidyText } from '@/theme';

/**
 * 出错、提醒的一行：红色只在图标上，旁边的字是黑的（同网页 NoticeLine）。
 * 出现时读屏器念一遍：accessibilityRole="alert" 在 iOS 上不会自己念，安卓上也只多读一个「alert」
 */
export default function NoticeLine({ children, style }: { children: string; style?: StyleProp<ViewStyle> }) {
  // 服务器给的句子有的没句号，补上
  const message = /[.!?…]$/.test(children) ? children : `${children}.`;
  useEffect(() => {
    announce(message);
  }, [message]);
  return (
    <View style={[styles.row, style]} accessibilityRole="alert">
      <View style={styles.icon}>
        <Icon name="warning" size={18} color={ios.red} />
      </View>
      <Text style={styles.text} {...tidyText}>{message}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'flex-start', gap: 6 },
  // 和第一行字对齐
  icon: { minHeight: textStyle.subheadline.lineHeight, justifyContent: 'center' },
  text: { ...textStyle.subheadline, fontWeight: '600', color: ios.label, flexShrink: 1, paddingRight: spacing.xs },
});
