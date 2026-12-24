import type { ComponentRef, Ref } from 'react';
import { StyleSheet, type Text as NativeText } from 'react-native';
import Text from './Text';
import { textStyle } from '@/theme';

/** 分组的小标题。只有标题要拿来移读屏焦点（ref）时单独用，平时用 Panel.tsx 的 Section */
export default function SectionHeader({ title, ref }: { title: string; ref?: Ref<ComponentRef<typeof NativeText>> }) {
  return <Text ref={ref} style={styles.title} accessibilityRole="header">{title}</Text>;
}

const styles = StyleSheet.create({
  title: { ...textStyle.lead, fontWeight: '700' },
});
