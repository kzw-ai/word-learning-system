import type { ReactNode } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import Icon from './Icon';
import Text from './Text';
import { ios, MAX_SCALE, textStyle } from '@/theme';
import { useCarriedTapGuard } from '@/hooks/useTapSettle';

/**
 * 顶栏（同网页）：高 52，左边一个圆按钮（返回或退出），右边放这一页的附加操作或说明。
 * 标题不放在顶栏里，用 PageTitle 写在内容开头，大字、左对齐。
 * center：学习和练习页的进度条放这里，和退出按钮在同一行，省一行高度
 */
export default function NavBar({ left, center, right }: { left?: ReactNode; center?: ReactNode; right?: ReactNode }) {
  return (
    <View style={styles.bar}>
      {left}
      <View style={styles.center}>{center}</View>
      {right}
    </View>
  );
}

/** 顶栏左边的按钮：close 退出学习或练习（全屏任务），back 回上一页。图标没有字，label 给读屏器（「Back to home」） */
export function NavIconButton({ kind, label, onPress, disabled = false }: { kind: 'close' | 'back'; label: string; onPress: () => void; disabled?: boolean }) {
  // 连点两下返回：第二下会落在上一层页面同一处的返回上，一路退到首页（练习 → 复习列表 → 首页）
  const guard = useCarriedTapGuard();
  return (
    <Pressable
      style={({ pressed }) => [styles.icon, pressed && styles.iconPressed, disabled && styles.disabled]}
      onPress={guard(onPress)}
      disabled={disabled}
      hitSlop={4}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
    >
      <Icon name={kind === 'close' ? 'close' : 'arrowBack'} size={22} maxScale={MAX_SCALE.nav} color={ios.label} />
    </Pressable>
  );
}

/** 顶栏右边的文字按钮（How it works、Skip）：蓝字，能点。系统字号最多放大到 1.35 倍（同系统导航栏） */
export function NavButton({ label, onPress, disabled = false, accessibilityLabel }: { label: string; onPress: () => void; disabled?: boolean; accessibilityLabel?: string }) {
  const guard = useCarriedTapGuard();
  return (
    <Pressable
      style={({ pressed }) => [styles.text, pressed && styles.textPressed]}
      onPress={guard(onPress)}
      disabled={disabled}
      hitSlop={4}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityState={{ disabled }}
    >
      <Text style={[styles.link, disabled && styles.linkDisabled]} numberOfLines={1} maxFontSizeMultiplier={MAX_SCALE.nav}>{label}</Text>
    </Pressable>
  );
}

/** 顶栏右侧的说明文字（不能点），比如「2 of 4」 */
export function NavNote({ children, accessibilityLabel }: { children: ReactNode; accessibilityLabel?: string }) {
  return (
    <Text style={styles.note} numberOfLines={1} maxFontSizeMultiplier={MAX_SCALE.nav} accessibilityLabel={accessibilityLabel}>{children}</Text>
  );
}

const styles = StyleSheet.create({
  bar: { minHeight: 52, paddingHorizontal: 12, flexDirection: 'row', alignItems: 'center', gap: 8 },
  center: { flex: 1, minWidth: 0 },
  icon: { width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center' },
  iconPressed: { backgroundColor: ios.fill },
  disabled: { opacity: 0.4 },
  text: { minHeight: 44, minWidth: 44, paddingHorizontal: 8, alignItems: 'center', justifyContent: 'center' },
  textPressed: { opacity: 0.6 },
  link: { ...textStyle.note, fontWeight: '600', color: ios.tint },
  linkDisabled: { color: ios.tertiary },
  note: { ...textStyle.note, fontWeight: '600', color: ios.secondary, paddingLeft: 4, paddingRight: 8 },
});
