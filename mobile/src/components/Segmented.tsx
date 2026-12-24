import { Pressable, StyleSheet, View } from 'react-native';
import Text from './Text';
import { hapticSelection } from '@/lib/haptics';
import { ios, MAX_SCALE, radius, textStyle } from '@/theme';

/** 分段控件（同 iOS）：几个选项选一个，选中的是白色滑块。note 是选项下面的小灰字 */
export default function Segmented<T extends string | number>({ label, options, value, onChange, disabled = false }: {
  /** 给读屏器的名字 */
  label: string;
  options: { value: T; label: string; note?: string }[];
  /** 还不知道选的是哪个时传 null，都不选中 */
  value: T | null;
  onChange: (value: T) => void;
  disabled?: boolean;
}) {
  return (
    <View style={styles.track} accessibilityRole="radiogroup" accessibilityLabel={label}>
      {options.map(option => {
        const selected = option.value === value;
        return (
          <Pressable
            key={option.value}
            style={[styles.option, option.note !== undefined && styles.optionTall, selected && styles.selected]}
            disabled={disabled}
            onPress={() => {
              hapticSelection();
              onChange(option.value);
            }}
            accessibilityRole="radio"
            accessibilityState={{ selected, disabled }}
            accessibilityLabel={option.note ? `${option.label}, ${option.note}` : option.label}
          >
            <Text style={[styles.label, !selected && styles.idle]} maxFontSizeMultiplier={MAX_SCALE.button}>{option.label}</Text>
            {option.note ? <Text style={styles.note} maxFontSizeMultiplier={MAX_SCALE.button}>{option.note}</Text> : null}
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  track: { flexDirection: 'row', gap: 4, padding: 4, borderRadius: radius.chip + 4, backgroundColor: ios.fill },
  option: { flex: 1, minHeight: 44, paddingVertical: 6, borderRadius: radius.chip, alignItems: 'center', justifyContent: 'center' },
  optionTall: { minHeight: 56 },
  selected: { backgroundColor: ios.surface, boxShadow: '0 1px 4px rgba(18, 21, 28, 0.1)' },
  label: { ...textStyle.body, lineHeight: 22, fontWeight: '600' },
  idle: { color: ios.secondary },
  note: { ...textStyle.note, lineHeight: 19, color: ios.secondary },
});
