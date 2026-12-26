import { ActivityIndicator, Pressable, StyleSheet, type StyleProp, type ViewStyle } from 'react-native';
import Text from './Text';
import { withZh } from './Zh';
import { BUTTON_HEIGHT, ios, MAX_SCALE, textStyle } from '@/theme';
import { useNoteUserActivity } from '@/context/LearningSessionContext';
import { useCarriedTapGuard } from '@/hooks/useTapSettle';

/**
 * 次要按钮：浅灰胶囊、黑字，和主按钮同形状但不抢眼。
 * onCard：放在画板（浅灰底）里时用白底，不然看不出是按钮。
 * destructive：删除这类撤不回来的操作，红字。
 */
export default function SecondaryButton({
  title,
  onPress,
  disabled = false,
  loading = false,
  destructive = false,
  onCard = false,
  style,
}: {
  title: string;
  onPress: () => void;
  disabled?: boolean;
  loading?: boolean;
  destructive?: boolean;
  onCard?: boolean;
  style?: StyleProp<ViewStyle>;
}) {
  // 读屏器的点击不经过触摸事件：按下时自己告诉学习位置「用户动了」
  const noteUserActivity = useNoteUserActivity();
  // 上一页（或刚才那个按钮）连点的第二下不收
  const guard = useCarriedTapGuard();

  return (
    <Pressable
      onPress={guard(() => {
        noteUserActivity();
        onPress();
      })}
      disabled={disabled || loading}
      accessibilityRole="button"
      accessibilityLabel={title}
      accessibilityState={{ disabled: disabled || loading, busy: loading }}
      style={({ pressed }) => [styles.shape, onCard && styles.onCard, pressed && styles.pressed, disabled && !loading && styles.disabled, style]}
    >
      {loading ? (
        <ActivityIndicator color={ios.secondary} />
      ) : (
        <Text style={[styles.text, destructive && styles.destructive]} maxFontSizeMultiplier={MAX_SCALE.button}>{withZh(title)}</Text>
      )}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  shape: {
    minHeight: BUTTON_HEIGHT,
    borderRadius: BUTTON_HEIGHT / 2,
    backgroundColor: ios.bg,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 24,
    // 系统字号调大、文字折行时上下不贴边
    paddingVertical: 12,
  },
  onCard: { backgroundColor: ios.surface },
  pressed: { backgroundColor: ios.fill, transform: [{ scale: 0.98 }] },
  disabled: { opacity: 0.4 },
  text: { ...textStyle.body, fontWeight: '600', textAlign: 'center' },
  destructive: { color: ios.red },
});
