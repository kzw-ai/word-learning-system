import type { ReactNode } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { ios, spacing, textStyle, tidyText } from '@/theme';

/** 一页只有一张说明卡时用（都学完了、都复习完了、先复习还是学新词）：图标、标题、一两句话，居中（同网页） */
export default function MessageCard({ icon, title, children }: { icon?: ReactNode; title: string; children: ReactNode }) {
  return (
    <View style={styles.card}>
      {icon}
      <Text style={styles.title} accessibilityRole="header" {...tidyText}>{title}</Text>
      <Text style={styles.text} {...tidyText}>{children}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: ios.surface,
    borderRadius: 22,
    paddingHorizontal: spacing['2xl'],
    paddingVertical: 32,
    gap: spacing.sm,
    alignItems: 'center',
  },
  title: { ...textStyle.title2, color: ios.label, textAlign: 'center' },
  text: { ...textStyle.body, color: ios.secondaryLabel, textAlign: 'center' },
});
