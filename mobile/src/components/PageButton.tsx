import { Pressable, StyleSheet } from 'react-native';
import Icon from './Icon';
import { BUTTON_HEIGHT, ios } from '@/theme';
import { useNoteUserActivity } from '@/context/LearningSessionContext';
import { useCarriedTapGuard } from '@/hooks/useTapSettle';

/** 主按钮旁边的圆形箭头按钮：上一个、下一个。和主按钮同高，浅灰底黑箭头（同次要按钮） */
export default function PageButton({ direction, label, onPress }: { direction: 'back' | 'forward'; label: string; onPress: () => void }) {
  const noteUserActivity = useNoteUserActivity();
  const guard = useCarriedTapGuard();
  return (
    <Pressable
      onPress={guard(() => {
        noteUserActivity();
        onPress();
      })}
      accessibilityRole="button"
      accessibilityLabel={label}
      style={({ pressed }) => [styles.btn, pressed && styles.pressed]}
    >
      <Icon name={direction} size={18} color={ios.label} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  btn: { width: BUTTON_HEIGHT, minHeight: BUTTON_HEIGHT, borderRadius: BUTTON_HEIGHT / 2, backgroundColor: ios.bg, alignItems: 'center', justifyContent: 'center' },
  pressed: { backgroundColor: ios.fill },
});
