import { useEffect } from 'react';
import { Pressable, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import Icon from './Icon';
import Text from './Text';
import { announce } from '@/lib/announce';
import { ios, textStyle, tidyText } from '@/theme';

/**
 * 出错、提醒的一行：红色只在图标上，旁边的字是黑的（同网页 NoticeLine）。
 * 出现时读屏器念一遍：accessibilityRole="alert" 在 iOS 上不会自己念，安卓上也只多读一个「alert」。
 * onRetry：句子后面跟一个「Try again」。单独一个按钮，不嵌在句子里：嵌着的话安卓读屏器选不中
 */
export default function NoticeLine({ children, onRetry, style }: { children: string; onRetry?: () => void; style?: StyleProp<ViewStyle> }) {
  // 服务器给的句子有的没句号，补上
  const message = /[.!?…]$/.test(children) ? children : `${children}.`;
  // 末行不只剩一个词（系统的折行策略管不到每一种）
  const shown = message.replace(/(\S+ \S+ \S+) (\S+)$/, '$1\u00a0$2');
  useEffect(() => {
    announce(message);
  }, [message]);
  return (
    <View style={[styles.row, style]} accessibilityRole={onRetry ? undefined : 'alert'}>
      <View style={styles.icon}>
        <Icon name="warning" size={17} color={ios.red} />
      </View>
      <View style={styles.body}>
        <Text style={styles.text} {...tidyText}>{shown}</Text>
        {onRetry && (
          <Pressable onPress={onRetry} hitSlop={12} accessibilityRole="button" style={({ pressed }) => pressed && styles.pressed}>
            <Text style={[styles.text, styles.retry]}>Try again</Text>
          </Pressable>
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'flex-start', gap: 6 },
  // 和第一行字对齐
  icon: { minHeight: textStyle.note.lineHeight, justifyContent: 'center' },
  body: { flexShrink: 1, flexDirection: 'row', flexWrap: 'wrap', columnGap: 6 },
  text: { ...textStyle.note, fontWeight: '600', flexShrink: 1 },
  retry: { color: ios.tint },
  pressed: { opacity: 0.6 },
});
