import { ActivityIndicator, Pressable, StyleSheet, Text, View, type StyleProp, type ViewStyle } from 'react-native';
import { GlassView, isLiquidGlassAvailable } from 'expo-glass-effect';
import { ios, MAX_SCALE, textStyle } from '@/theme';
import { useNoteUserActivity } from '@/context/LearningSessionContext';
import { useCarriedTapGuard } from '@/hooks/useTapSettle';

// 只在启动时判断一次：iOS 26 起有液态玻璃，旧系统和安卓用实心按钮
const GLASS = isLiquidGlassAvailable();

/**
 * 页面底部的主按钮（Continue / Check）：胶囊形、高 52、文字用句首大写（iOS 不用全大写）。
 * iOS 26+ 是带主色的液态玻璃按钮，按下时有系统的玻璃反馈；其余平台是实心主色。
 */
export default function PrimaryButton({
  title,
  onPress,
  disabled = false,
  loading = false,
  style,
}: {
  title: string;
  onPress: () => void;
  disabled?: boolean;
  /** 提交中：按钮保持主色，文字换成转圈，不能再点 */
  loading?: boolean;
  style?: StyleProp<ViewStyle>;
}) {
  const label = loading ? (
    <ActivityIndicator color="#ffffff" />
  ) : (
    <Text style={[styles.text, disabled && styles.textDisabled]} maxFontSizeMultiplier={MAX_SCALE.button}>{title}</Text>
  );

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
      style={({ pressed }) => [styles.wrap, style, pressed && !GLASS && styles.pressed]}
    >
      {/* 提交中（loading）同时也传了 disabled 时仍用主色：灰底上的白色转圈几乎看不见，像一条空灰条 */}
      {disabled && !loading ? (
        <View style={[styles.shape, styles.disabled]}>{label}</View>
      ) : GLASS ? (
        <GlassView style={styles.shape} glassEffectStyle="regular" tintColor={ios.tint} isInteractive>
          {label}
        </GlassView>
      ) : (
        <View style={[styles.shape, styles.solid]}>{label}</View>
      )}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  wrap: { borderRadius: 26 },
  shape: {
    minHeight: 52,
    borderRadius: 26,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 24,
    // 系统字号调大、文字折行时上下不贴边
    paddingVertical: 12,
    overflow: 'hidden',
  },
  solid: { backgroundColor: ios.tint },
  disabled: { backgroundColor: ios.fill },
  pressed: { opacity: 0.85 },
  text: { ...textStyle.headline, color: '#ffffff', textAlign: 'center' },
  // 不可点时仍要读得清「Check」这个字，用二级文字色而不是三级
  textDisabled: { color: ios.secondaryLabel },
});
