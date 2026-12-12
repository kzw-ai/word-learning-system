import { ActivityIndicator, Pressable, StyleSheet, Text, type StyleProp, type ViewStyle } from 'react-native';
import { ios, textStyle } from '@/theme';

/**
 * 次要按钮：白色胶囊、黑字，和主按钮同形状但不抢眼（一屏只有一个主按钮）。
 * destructive：删除这类不可撤销的操作，红字（同 iOS 的 destructive 样式）。
 */
export default function SecondaryButton({
  title,
  onPress,
  disabled = false,
  loading = false,
  destructive = false,
  style,
}: {
  title: string;
  onPress: () => void;
  disabled?: boolean;
  loading?: boolean;
  destructive?: boolean;
  style?: StyleProp<ViewStyle>;
}) {
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled || loading}
      accessibilityRole="button"
      accessibilityState={{ disabled: disabled || loading, busy: loading }}
      style={({ pressed }) => [styles.btn, style, pressed && styles.pressed, disabled && styles.disabled]}
    >
      {loading ? (
        <ActivityIndicator color={ios.secondaryLabel} />
      ) : (
        <Text style={[styles.text, destructive && styles.destructive]}>{title}</Text>
      )}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  btn: {
    minHeight: 52,
    borderRadius: 26,
    backgroundColor: ios.surface,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 24,
  },
  pressed: { backgroundColor: ios.fill },
  disabled: { opacity: 0.4 },
  text: { ...textStyle.headline, color: ios.label },
  destructive: { color: ios.red },
});
