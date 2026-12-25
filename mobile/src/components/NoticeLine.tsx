import { useEffect, type ReactNode } from 'react';
import { Pressable, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import Icon from './Icon';
import Text from './Text';
import { announce } from '@/lib/announce';
import { ios, textStyle, tidyText, useTextScale } from '@/theme';

/**
 * 出错、提醒的一行：红色只在图标上，旁边的字是黑的（同网页 NoticeLine）。
 * 出现时读屏器念一遍：accessibilityRole="alert" 在 iOS 上不会自己念，安卓上也只多读一个「alert」。
 * onRetry：句子后面跟一个「Try again」。单独一个按钮，不嵌在句子里：嵌着的话安卓读屏器选不中。
 * detail：下面再写一行（选错的那个词是什么意思），detailLabel 是给读屏器念的
 */
export default function NoticeLine({ children, onRetry, detail, detailLabel, style }: {
  children: string;
  onRetry?: () => void;
  detail?: ReactNode;
  detailLabel?: string;
  style?: StyleProp<ViewStyle>;
}) {
  const scale = useTextScale(textStyle.note.fontSize);
  // 服务器给的句子有的没句号，补上
  const message = /[.!?…]$/.test(children) ? children : `${children}.`;
  // 末行不只剩一个词（系统的折行策略管不到每一种）
  const shown = message.replace(/(\S+ \S+ \S+) (\S+)$/, '$1\u00a0$2');
  // 收起来了还没念的就不念了：不然已经换到下一题，才听到上一题的「Not quite」
  useEffect(() => announce(detailLabel ? `${message} ${detailLabel}` : message), [message, detailLabel]);
  return (
    <View style={[styles.row, style]} accessibilityRole={onRetry ? undefined : 'alert'}>
      <View style={[styles.icon, { minHeight: textStyle.note.lineHeight * scale }]}>
        <Icon name="warning" size={17} color={ios.red} />
      </View>
      <View style={styles.body}>
        <Text style={styles.text} {...tidyText}>{shown}</Text>
        {onRetry && (
          <Pressable onPress={onRetry} hitSlop={12} accessibilityRole="button" style={({ pressed }) => pressed && styles.pressed}>
            <Text style={[styles.text, styles.retry]}>Try again</Text>
          </Pressable>
        )}
        {detail ? <View style={styles.detail}>{detail}</View> : null}
      </View>
    </View>
  );
}

/** 只是说一声、没有出错的（换了一道题、少了几个词）：图标是灰的，不和「答错了」一个样（同网页 InfoLine） */
export function InfoLine({ children, style }: { children: string; style?: StyleProp<ViewStyle> }) {
  const scale = useTextScale(textStyle.note.fontSize);
  useEffect(() => announce(children), [children]);
  return (
    <View style={[styles.row, style]} accessible>
      <View style={[styles.icon, { minHeight: textStyle.note.lineHeight * scale }]}>
        <Icon name="info" size={17} color={ios.secondary} />
      </View>
      <View style={styles.body}>
        <Text style={styles.text} {...tidyText}>{children}</Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'flex-start', gap: 6 },
  // 和第一行字对齐
  icon: { justifyContent: 'center' },
  body: { flexShrink: 1, flexDirection: 'row', flexWrap: 'wrap', columnGap: 6 },
  text: { ...textStyle.note, fontWeight: '600', flexShrink: 1 },
  retry: { color: ios.tint },
  // 单独占一行
  detail: { width: '100%', marginTop: 2 },
  pressed: { opacity: 0.6 },
});
