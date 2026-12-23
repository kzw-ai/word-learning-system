import { Fragment } from 'react';
import { StyleSheet, Text, useWindowDimensions, View, type StyleProp, type TextStyle } from 'react-native';
import { definitionSenses } from '@/lib/definition';
import { ios, spacing, textStyle } from '@/theme';

/** 词性：灰底小标签，全站一个样。不能点，用灰色（主色只留给能点的东西） */
export const PosTag = ({ children }: { children: string }) => (
  <View style={styles.pill}>
    <Text style={styles.pillText}>{children}</Text>
  </View>
);

/** 给读屏器念的释义：标签是小方块，念不到，词性写进文字里 */
export const spokenSenses = (definition: string): string =>
  definitionSenses(definition).map(({ pos, text }) => (pos ? `${pos}: ${text}` : text)).join('; ');

/** 释义排成一段：每个词性前面带标签 */
export function Senses({ definition, style }: { definition: string; style?: StyleProp<TextStyle> }) {
  return (
    <Text style={style} accessibilityLabel={spokenSenses(definition)}>
      {definitionSenses(definition).map((sense, i) => (
        <Fragment key={i}>
          {i > 0 && '; '}
          {sense.pos && (
            <>
              <View style={[styles.pill, styles.inline]}>
                <Text style={styles.pillText}>{sense.pos}</Text>
              </View>
              {' '}
            </>
          )}
          {sense.text}
        </Fragment>
      ))}
    </Text>
  );
}

/** 词页的释义：一个词性一行，标签在左、释义在右。两条释义在小屏上少占两行，下面的「Characters」露得出来 */
export function SenseRows({ definition }: { definition: string }) {
  const senses = definitionSenses(definition);
  // 系统字号调得很大时标签和释义上下排：标签自己就占掉半行，并排的话释义一行只剩一个单词
  const stacked = useWindowDimensions().fontScale >= 1.5;
  if (senses.length === 0) return <Text style={styles.empty}>No definition yet.</Text>;
  return (
    <View style={styles.rows}>
      {senses.map((sense, i) => (
        <View key={i} style={[styles.row, stacked && styles.rowStacked]}>
          {sense.pos && <PosTag>{sense.pos}</PosTag>}
          <Text style={[styles.text, stacked && styles.textStacked]}>{sense.text}</Text>
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  rows: { gap: spacing.md },
  row: { flexDirection: 'row', alignItems: 'baseline', gap: 10 },
  rowStacked: { flexDirection: 'column', alignItems: 'flex-start', gap: 4 },
  textStacked: { flex: undefined },
  pill: { backgroundColor: ios.fill, borderRadius: 6, paddingHorizontal: 7, paddingVertical: 1 },
  pillText: { fontSize: 14, lineHeight: 19, fontWeight: '600', color: ios.secondaryLabel },
  // 夹在一行字中间的标签按底边对齐基线，往下挪一点，和旁边的字齐
  inline: { transform: [{ translateY: 5 }] },
  text: { ...textStyle.body, color: ios.label, flex: 1 },
  empty: { ...textStyle.body, color: ios.secondaryLabel },
});
