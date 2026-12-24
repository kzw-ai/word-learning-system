import { StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { definitionSenses } from '@/lib/definition';
import { ios, pinyinColor, spacing, textStyle } from '@/theme';

/** 搭配页、例句页只有一两条时用的大卡（同网页 WordBlocks 的 FOCUS）：内容居中，一张占半屏，两张各占三成，内容更高时跟着长 */
export default function FocusCard({ only, children }: { only: boolean; children: React.ReactNode }) {
  const { height } = useWindowDimensions();
  const compact = height < 700;
  const share = only ? (compact ? 0.44 : 0.48) : compact ? 0.28 : 0.3;
  return <View style={[styles.card, compact && styles.cardCompact, { minHeight: Math.round(height * share) }]}>{children}</View>;
}

/** 按字数定字号（同网页）：短的一行放得下，长句不超过五行 */
export const useFocusSizes = () => {
  const { height, width } = useWindowDimensions();
  const compact = height < 700;
  const narrow = width < 360;
  const count = (text: string) => Array.from(text).length;
  return {
    phrase: (text: string) => (count(text) <= 6 ? (compact ? 30 : 36) : compact ? 24 : 28),
    sentence: (text: string, only: boolean) => {
      const length = only ? count(text) : Infinity;
      if (length <= 9) return compact || narrow ? 28 : 34;
      if (length <= 20) return compact || narrow ? 26 : 30;
      return compact ? 23 : 26;
    },
  };
};

/** 例句下面提一下这个词的意思：从例句回想词义时不用翻回词页 */
export function WordReminder({ word }: { word: { hanzi: string; pinyin: string; definition: string } }) {
  const [sense] = definitionSenses(word.definition);
  if (!sense) return null;
  return (
    <View style={styles.reminder}>
      <Text style={styles.word} accessibilityLanguage="zh-CN">{word.hanzi}</Text>
      <Text style={styles.pinyin}>{word.pinyin}</Text>
      <Text style={styles.meaning} numberOfLines={2}>{sense.text}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: ios.surface,
    borderRadius: 22,
    paddingHorizontal: spacing.xl,
    paddingVertical: spacing['2xl'],
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
  },
  cardCompact: { paddingVertical: spacing.lg, gap: 6 },
  reminder: {
    backgroundColor: ios.surface,
    borderRadius: 16,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'baseline',
    columnGap: 10,
  },
  word: { fontSize: 19, fontWeight: '500', color: ios.label },
  pinyin: { fontSize: 17, color: pinyinColor },
  meaning: { ...textStyle.subheadline, color: ios.secondaryLabel, flexShrink: 1 },
});
