import { useEffect, useState, type RefObject } from 'react';
import { ActivityIndicator, Platform, Pressable, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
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
  chosen,
  onBrand = false,
  style,
}: {
  title: string;
  onPress: () => void;
  disabled?: boolean;
  /** 提交中：按钮保持主色，文字换成转圈，不能再点 */
  loading?: boolean;
  /**
   * 选了、写了才能点的（Check）：现在选好没有，点选项的那一刻就写进去，不等画出来。
   * 手机忙的时候「选项、Check」两下排在一起处理，处理到 Check 时按钮还没画成可点，靠它知道这一下算数
   */
  chosen?: RefObject<boolean>;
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
  // 已经选好、按钮还没画成可点时按下的（见 chosen）：等画出来再执行，交的才是刚选的
  const [earlyTaps, setEarlyTaps] = useState(0);
  useEffect(() => {
    if (earlyTaps > 0 && !disabled && !loading) press();
    // 只在记下这一下之后的那次渲染看一眼：还停用（别的原因）就作罢，不留到以后
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [earlyTaps]);

  return (
    <Pressable
      onPress={event => {
        if (!off) guard(press)(event);
        else if (chosen?.current) guard(() => setEarlyTaps(taps => taps + 1))(event);
      }}
      // 传了 chosen 的停用时也收点击，停用由 accessibilityState 告诉读屏器：这里写成 false 会把它盖掉
      disabled={loading || (disabled && !chosen) || undefined}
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
      {/* 安卓上停用的按钮自己收不到点击，只有里面的东西收得到：不垫这一层，只有点在字上才算 */}
      {Platform.OS === 'android' && chosen && <View style={StyleSheet.absoluteFill} collapsable={false} />}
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
