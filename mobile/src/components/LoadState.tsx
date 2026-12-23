import { useEffect, useState } from 'react';
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';
import Icon from './Icon';
import SecondaryButton from './SecondaryButton';
import { announce } from '@/lib/announce';
import { ios, spacing, textStyle, tidyText } from '@/theme';

/**
 * 没取到内容：各页同一张卡、同一个位置（顶栏下面）、同一个按钮（同网页）。标题说没取到什么，下面说怎么办，
 * 不把接口返回的原文显示出来
 */
export function LoadError({
  title,
  children = 'Check your connection and try again.',
  onRetry,
  loading = false,
}: {
  title: string;
  children?: string;
  onRetry: () => void;
  loading?: boolean;
}) {
  useEffect(() => {
    announce(`${title}. ${children}`);
  }, [title, children]);
  return (
    <View style={styles.card}>
      <Icon name="warning" size={30} color={ios.red} />
      <Text style={styles.title} {...tidyText}>{title}</Text>
      <Text style={styles.text} {...tidyText}>{children}</Text>
      <SecondaryButton title="Try again" onCard onPress={onRetry} loading={loading} style={styles.button} />
    </View>
  );
}

/** 正在取内容：过一小会儿才显示，网快的时候不闪一下 */
export function Loading({ children }: { children: string }) {
  const [late, setLate] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setLate(true), 400);
    return () => clearTimeout(timer);
  }, []);
  return (
    <View style={[styles.loading, !late && styles.hidden]} accessible accessibilityLabel={children}>
      <ActivityIndicator size="large" color={ios.secondaryLabel} />
      <Text style={styles.text}>{children}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  card: { backgroundColor: ios.surface, borderRadius: 16, paddingHorizontal: spacing['2xl'], paddingVertical: 32, alignItems: 'center' },
  title: { ...textStyle.headline, color: ios.label, textAlign: 'center', marginTop: spacing.md },
  text: { ...textStyle.subheadline, color: ios.secondaryLabel, textAlign: 'center', marginTop: spacing.xs },
  button: { marginTop: spacing['2xl'], width: '100%', maxWidth: 320 },
  loading: { marginTop: 64, alignItems: 'center', gap: spacing.sm },
  hidden: { opacity: 0 },
});
