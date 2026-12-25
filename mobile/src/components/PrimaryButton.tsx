import { useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, type StyleProp, type ViewStyle } from 'react-native';
import Text from './Text';
import { BUTTON_HEIGHT, ios, MAX_SCALE, textStyle } from '@/theme';
import { useNoteUserActivity } from '@/context/LearningSessionContext';
import { useCarriedTapGuard } from '@/hooks/useTapSettle';

/**
 * 主按钮（同网页）：蓝色胶囊形、高 54，文字句首大写。一屏只有一个，各页都在屏幕底部同一处。
 * onBrand：放在深蓝画板（Panel tone="brand"）里时白底蓝字、矮一点：蓝按钮挨着蓝画板像两个按钮
 */
export default function PrimaryButton({
  title,
  onPress,
  disabled = false,
  loading = false,
  onBrand = false,
  style,
}: {
  title: string;
  onPress: () => void;
  disabled?: boolean;
  /** 提交中：按钮保持主色，文字换成转圈，不能再点 */
  loading?: boolean;
  onBrand?: boolean;
  style?: StyleProp<ViewStyle>;
}) {
  // 读屏器的点击不经过触摸事件：按下时自己告诉学习位置「用户动了」
  const noteUserActivity = useNoteUserActivity();
  // 上一页（或刚才那个按钮）连点的第二下不收
  const guard = useCarriedTapGuard();
  // 提交中（loading）同时也传了 disabled 时仍用主色：灰底上的转圈几乎看不见，像一条空灰条
  const off = disabled && !loading;
  const press = () => {
    noteUserActivity();
    onPress();
  };
  // 选完马上点：手机忙的时候两下会排在一起处理，处理到这一下时「选中」还没画出来、按钮还算停用，这一下就丢了
  // （屏幕上选项已经选中、按钮也变蓝，像是点了没反应）。停用时按下的先记着，等刚才的改动画出来，按钮能用了就算数
  const [lateTaps, setLateTaps] = useState(0);
  useEffect(() => {
    if (lateTaps > 0 && !disabled && !loading) press();
    // 只在记下这一下之后的那次渲染看一眼：还停用就作罢，不留到以后
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lateTaps]);

  return (
    <Pressable
      onPress={guard(() => {
        if (off) setLateTaps(taps => taps + 1);
        else press();
      })}
      // 停用时也收点击（见上），停用由 accessibilityState 告诉读屏器：这里写成 false 会把它盖掉
      disabled={loading || undefined}
      accessibilityRole="button"
      accessibilityLabel={title}
      accessibilityState={{ disabled: disabled || loading, busy: loading }}
      style={({ pressed }) => [
        styles.shape,
        onBrand ? [styles.onBrand, off && styles.offBrand] : off ? styles.off : styles.on,
        pressed && !off && (onBrand ? styles.pressedBrand : styles.pressed),
        style,
      ]}
    >
      {loading ? (
        <ActivityIndicator color={onBrand ? ios.tint : ios.surface} />
      ) : (
        <Text style={[styles.text, onBrand ? !off && styles.textBrand : off && styles.textOff]} maxFontSizeMultiplier={MAX_SCALE.button}>{title}</Text>
      )}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  shape: {
    minHeight: BUTTON_HEIGHT,
    borderRadius: BUTTON_HEIGHT / 2,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 24,
    // 系统字号调大、文字折行时上下不贴边
    paddingVertical: 12,
  },
  on: { backgroundColor: ios.tint },
  off: { backgroundColor: ios.fill },
  pressed: { backgroundColor: ios.tintPressed, transform: [{ scale: 0.98 }] },
  onBrand: { minHeight: 48, backgroundColor: ios.surface },
  offBrand: { backgroundColor: 'rgba(255, 255, 255, 0.25)' },
  pressedBrand: { backgroundColor: ios.tintBg, transform: [{ scale: 0.98 }] },
  text: { ...textStyle.body, fontWeight: '600', color: ios.surface, textAlign: 'center' },
  textBrand: { color: ios.tint },
  // 不可点时仍要读得清「Check」这个字
  textOff: { color: ios.secondary },
});
