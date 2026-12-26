import { Pressable, StyleSheet, View } from 'react-native';
import Text from './Text';
import { hapticSelection } from '@/lib/haptics';
import { latinWidth } from '@/lib/textWidth';
import { GUTTER, ios, MAX_SCALE, radius, textStyle, useScale, useScreenClass } from '@/theme';

const GAP = 4;
/** 名字两边至少各留这么多 */
const SIDE = 3;

/**
 * 一行放几个：最长的名字在现在的字号下放得下就排成一行，放不下的对半分成两行（四个等级排成两行两列），
 * 不让「HSK 1」折成两行。room：整个控件多宽
 */
export const segmentColumns = (labels: string[], room: number, scale: number): number => {
  const longest = Math.max(...labels.map(latinWidth)) * textStyle.body.fontSize * scale;
  const each = (room - GAP * (labels.length + 1)) / labels.length;
  return longest + SIDE * 2 <= each ? labels.length : Math.ceil(labels.length / 2);
};

/** 分段控件（同 iOS）：几个选项选一个，选中的是白色滑块。占满页面的宽度（左右留白 GUTTER） */
export default function Segmented<T extends string | number>({ label, options, value, onChange, disabled = false }: {
  /** 给读屏器的名字 */
  label: string;
  options: { value: T; label: string }[];
  /** 还不知道选的是哪个时传 null，都不选中 */
  value: T | null;
  onChange: (value: T) => void;
  disabled?: boolean;
}) {
  const { width } = useScreenClass();
  const columns = segmentColumns(options.map(option => option.label), width - GUTTER * 2, useScale(MAX_SCALE.button));
  const rows = Array.from({ length: Math.ceil(options.length / columns) }, (_, i) => options.slice(i * columns, (i + 1) * columns));
  return (
    <View style={styles.track} accessibilityRole="radiogroup" accessibilityLabel={label}>
      {rows.map(row => (
        <View key={row[0].value} style={styles.row}>
          {row.map(option => {
            const selected = option.value === value;
            return (
              <Pressable
                key={option.value}
                style={[styles.option, selected && styles.selected]}
                disabled={disabled}
                onPress={() => {
                  hapticSelection();
                  onChange(option.value);
                }}
                accessibilityRole="radio"
                accessibilityState={{ selected, disabled }}
                accessibilityLabel={option.label}
              >
                <Text style={[styles.label, !selected && styles.idle]} maxFontSizeMultiplier={MAX_SCALE.button}>{option.label}</Text>
              </Pressable>
            );
          })}
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  track: { gap: GAP, padding: GAP, borderRadius: radius.chip + GAP, backgroundColor: ios.fill },
  row: { flexDirection: 'row', gap: GAP },
  option: { flex: 1, minHeight: 44, paddingVertical: 6, borderRadius: radius.chip, alignItems: 'center', justifyContent: 'center' },
  selected: { backgroundColor: ios.surface, boxShadow: '0 1px 4px rgba(18, 21, 28, 0.1)' },
  label: { ...textStyle.body, lineHeight: 22, fontWeight: '600' },
  idle: { color: ios.secondary },
});
