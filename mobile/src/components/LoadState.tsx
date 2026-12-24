import { useEffect, useState, type ReactNode } from 'react';
import { ActivityIndicator, StyleSheet, View } from 'react-native';
import Icon from './Icon';
import Panel from './Panel';
import SecondaryButton from './SecondaryButton';
import Text from './Text';
import { announce } from '@/lib/announce';
import { ios, textStyle, tidyText } from '@/theme';

/**
 * 没取到内容：各页同一块画板、同一个位置（顶栏下面）、同一个按钮（同网页）。标题说没取到什么，下面说怎么办，
 * 不把接口返回的原文显示出来
 */
export function LoadError({
  title,
  // 居中的短句，折行时后半句整个换到下一行，两行差不多长
  children = 'Check your connection and\u00a0try\u00a0again.',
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
    <Panel style={styles.card}>
      <Icon name="warning" size={30} color={ios.red} />
      <Text style={styles.title} {...tidyText}>{title}</Text>
      <Text style={styles.text} {...tidyText}>{children}</Text>
      <SecondaryButton title="Try again" onCard onPress={onRetry} loading={loading} style={styles.button} />
    </Panel>
  );
}

/** 等到 0.4 秒才为真：网快的时候「正在取」的字不闪一下 */
const useLate = (active = true) => {
  const [late, setLate] = useState(false);
  useEffect(() => {
    if (!active) return;
    const timer = setTimeout(() => setLate(true), 400);
    return () => {
      clearTimeout(timer);
      setLate(false);
    };
  }, [active]);
  return late;
};

/** 里面的字在 active（还在取）的头一会儿先占着位置不显示 */
export function Late({ active, children }: { active: boolean; children: ReactNode }) {
  const late = useLate(active);
  return <View style={active && !late && styles.hidden}>{children}</View>;
}

/** 正在取内容：过一小会儿才显示，网快的时候不闪一下 */
export function Loading({ children }: { children: string }) {
  const late = useLate();
  return (
    <View style={[styles.loading, !late && styles.hidden]} accessible accessibilityLabel={children}>
      <ActivityIndicator size="large" color={ios.secondary} />
      <Text style={styles.wait}>{children}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  card: { paddingHorizontal: 24, paddingVertical: 36, alignItems: 'center' },
  title: { ...textStyle.lead, fontWeight: '700', textAlign: 'center', marginTop: 12 },
  text: { ...textStyle.body, color: ios.secondary, textAlign: 'center', marginTop: 4 },
  button: { marginTop: 24, width: '100%', maxWidth: 320 },
  loading: { marginVertical: 'auto', paddingVertical: 64, alignItems: 'center', gap: 12 },
  wait: { ...textStyle.note, color: ios.secondary, textAlign: 'center' },
  hidden: { opacity: 0 },
});
