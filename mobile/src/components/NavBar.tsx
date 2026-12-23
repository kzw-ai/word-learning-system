import type { ReactNode } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import Icon from './Icon';
import { ios, MAX_SCALE, spacing, textStyle } from '@/theme';
import { useCarriedTapGuard } from '@/hooks/useTapSettle';

/**
 * 顶栏（同 iOS 导航栏）：标题居中，两侧是不带边框的文字按钮。
 * 导航控件用单色（同 iOS 26），主色只留给页面里的主要操作和内容里能点的东西。
 * center 不为空时代替标题文字放在中间（学习页放正在学的词）。
 * 系统字号调大时最多放大到 1.35 倍（同系统导航栏）：再大就放不下，返回去哪、这页叫什么都成了省略号。
 */
export default function NavBar({
  title,
  left,
  right,
  center,
}: {
  title: string;
  left?: ReactNode;
  right?: ReactNode;
  center?: ReactNode;
}) {
  return (
    <View style={styles.bar}>
      <View style={[styles.side, styles.sideLeft]}>{left}</View>
      {center ?? (
        <Text
          style={styles.title}
          numberOfLines={1}
          adjustsFontSizeToFit
          minimumFontScale={0.75}
          maxFontSizeMultiplier={MAX_SCALE.nav}
          accessibilityRole="header"
        >
          {title}
        </Text>
      )}
      <View style={[styles.side, styles.sideRight]}>{right}</View>
    </View>
  );
}

/** 顶栏两侧的文字按钮：back 在文字前加「‹」，forward 在文字后加「›」。 */
export function NavButton({
  label,
  onPress,
  direction = 'none',
  disabled = false,
  accessibilityLabel,
}: {
  label: string;
  onPress?: () => void;
  direction?: 'back' | 'forward' | 'none';
  disabled?: boolean;
  accessibilityLabel?: string;
}) {
  const guard = useCarriedTapGuard();
  return (
    <Pressable
      style={({ pressed }) => [styles.btn, direction === 'none' && styles.btnPlain, pressed && styles.pressed]}
      // 连点两下返回：第二下会落在上一层页面同一处的返回上，一路退到首页（练习 → 复习列表 → 首页）
      onPress={guard(() => onPress?.())}
      disabled={disabled}
      hitSlop={8}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityState={{ disabled }}
    >
      {direction === 'back' && <Icon name="back" size={17} maxScale={MAX_SCALE.nav} color={disabled ? ios.tertiaryLabel : ios.label} />}
      <Text style={[styles.btnText, disabled && styles.btnTextDisabled]} numberOfLines={1} maxFontSizeMultiplier={MAX_SCALE.nav}>
        {label}
      </Text>
      {direction === 'forward' && <Icon name="forward" size={17} maxScale={MAX_SCALE.nav} color={disabled ? ios.tertiaryLabel : ios.label} />}
    </Pressable>
  );
}

/** 顶栏右侧的说明文字（不能点），比如「3 due」「1 of 20」。 */
export function NavNote({ children, accessibilityLabel }: { children: ReactNode; accessibilityLabel?: string }) {
  return (
    <Text style={styles.note} numberOfLines={1} maxFontSizeMultiplier={MAX_SCALE.nav} accessibilityLabel={accessibilityLabel}>
      {children}
    </Text>
  );
}

const styles = StyleSheet.create({
  bar: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: spacing.md, minHeight: 44 },
  side: { flex: 1, flexDirection: 'row', alignItems: 'center' },
  sideLeft: { justifyContent: 'flex-start' },
  sideRight: { justifyContent: 'flex-end' },
  title: { ...textStyle.headline, color: ios.label, maxWidth: '50%' },
  btn: { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 2, paddingHorizontal: spacing.xs, flexShrink: 1 },
  // 没有箭头的文字按钮和右侧说明：离屏幕边 20，和下面卡片的边对齐（箭头图标自带留白，不用加）
  btnPlain: { paddingHorizontal: spacing.sm },
  pressed: { opacity: 0.5 },
  btnText: { fontSize: 17, color: ios.label, flexShrink: 1 },
  btnTextDisabled: { color: ios.tertiaryLabel },
  note: {
    ...textStyle.subheadline,
    fontWeight: '600',
    color: ios.secondaryLabel,
    fontVariant: ['tabular-nums'],
    paddingHorizontal: spacing.sm,
  },
});
