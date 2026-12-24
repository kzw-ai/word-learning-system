import type { ReactNode } from 'react';
import { StyleSheet } from 'react-native';
import Panel from './Panel';
import Text from './Text';
import { ios, textStyle, tidyText, useScreenClass } from '@/theme';

/** 一页只有一段说明时用（都学完了、没有到期的、先复习还是学新词）：图标、标题、一两句话，居中（同网页） */
export default function MessageCard({ icon, title, children }: { icon?: ReactNode; title: string; children: ReactNode }) {
  const { short } = useScreenClass();
  return (
    <Panel style={[styles.card, short && styles.cardShort]}>
      {icon}
      <Text style={styles.title} accessibilityRole="header" {...tidyText}>{title}</Text>
      <Text style={styles.text} {...tidyText}>{children}</Text>
    </Panel>
  );
}

const styles = StyleSheet.create({
  card: { paddingHorizontal: 24, paddingVertical: 40, gap: 8, alignItems: 'center' },
  cardShort: { paddingVertical: 28 },
  title: { ...textStyle.headline, textAlign: 'center' },
  text: { ...textStyle.body, color: ios.secondary, textAlign: 'center' },
});
