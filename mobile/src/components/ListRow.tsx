import { Pressable, StyleSheet, Text, View } from 'react-native';
import Icon, { type IconName } from './Icon';
import { ios, spacing, textStyle } from '@/theme';
import { useCarriedTapGuard } from '@/hooks/useTapSettle';

/** 分组列表：白卡里几行，行间的细线从文字左边开始（同 iOS 列表） */
export function ListCard({ children }: { children: React.ReactNode }) {
  return <View style={styles.card}>{children}</View>;
}

/** 分组列表的一行：灰色小图标、标签、右侧灰字和箭头。不能去别处的（退出登录、删除账号）不带箭头 */
export default function ListRow({
  icon,
  label,
  detail,
  accessibilityLabel,
  onPress,
  divider = false,
  destructive = false,
  chevron = true,
  disabled = false,
}: {
  icon?: IconName;
  label: string;
  detail?: string;
  accessibilityLabel?: string;
  onPress: () => void;
  divider?: boolean;
  destructive?: boolean;
  chevron?: boolean;
  disabled?: boolean;
}) {
  // 连点的第二下会落到下一页的按钮上：行也要记（同主次按钮）
  const guard = useCarriedTapGuard();
  return (
    <Pressable
      style={({ pressed }) => [styles.row, pressed && styles.pressed]}
      onPress={guard(onPress)}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? (detail ? `${label}, ${detail}` : label)}
      accessibilityState={{ disabled }}
    >
      {icon ? (
        <View style={styles.icon}>
          <Icon name={icon} size={15} color={destructive ? ios.red : ios.secondaryLabel} />
        </View>
      ) : null}
      <View style={[styles.body, divider && styles.divider]}>
        <Text style={[styles.label, destructive && styles.destructive, disabled && styles.disabled]}>{label}</Text>
        {detail ? <Text style={styles.detail}>{detail}</Text> : null}
        {chevron && <Icon name="forward" size={14} color={ios.tertiaryLabel} />}
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  card: { backgroundColor: ios.surface, borderRadius: 16, overflow: 'hidden' },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, paddingLeft: spacing.lg },
  pressed: { backgroundColor: ios.fill },
  icon: { minWidth: 28, minHeight: 28, borderRadius: 7, backgroundColor: ios.fill, alignItems: 'center', justifyContent: 'center' },
  body: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: spacing.sm, minHeight: 52, paddingVertical: 10, paddingRight: spacing.lg },
  divider: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: ios.separator },
  label: { ...textStyle.body, color: ios.label, flex: 1 },
  destructive: { color: ios.red },
  disabled: { color: ios.tertiaryLabel },
  detail: { ...textStyle.body, color: ios.secondaryLabel, fontVariant: ['tabular-nums'], flexShrink: 1, textAlign: 'right' },
});
