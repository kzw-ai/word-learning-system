import { Pressable, StyleSheet, type StyleProp, type ViewStyle } from 'react-native';
import Text from '@/components/Text';
import { useNoteUserActivity } from '@/context/LearningSessionContext';
import { noteTap, spotOf, useCarriedTap } from '@/lib/exercise/carriedTap';
import { ios, MAX_SCALE, textStyle } from '@/theme';

/** 题目下面的蓝字小按钮（I can’t listen right now、Write it instead）：没有底色，不和主按钮抢（同网页 PillButton 的 TextButton） */
export default function TextButton({ title, disabled = false, onPress, style }: { title: string; disabled?: boolean; onPress: () => void; style?: StyleProp<ViewStyle> }) {
  const noteUserActivity = useNoteUserActivity();
  // 点了它，题换了、手写格换上来了：同一处连点的第二下不算（见 carriedTap）
  const carried = useCarriedTap();
  return (
    <Pressable
      style={({ pressed }) => [styles.button, style, pressed && styles.pressed]}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      onPress={event => {
        const spot = spotOf(event);
        if (carried(spot)) return;
        noteTap(spot);
        noteUserActivity();
        onPress();
      }}
    >
      <Text style={[styles.text, disabled && styles.off]} maxFontSizeMultiplier={MAX_SCALE.button}>{title}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  button: { marginTop: 12, minHeight: 44, paddingHorizontal: 16, alignSelf: 'center', alignItems: 'center', justifyContent: 'center' },
  pressed: { opacity: 0.6 },
  text: { ...textStyle.note, fontWeight: '600', color: ios.tint, textAlign: 'center' },
  off: { color: ios.tertiary },
});
