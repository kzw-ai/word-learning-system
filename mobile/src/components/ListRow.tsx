import { Children, createContext, useContext, type ReactNode } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import Icon, { type IconName } from './Icon';
import Panel from './Panel';
import Text from './Text';
import { ios, textStyle } from '@/theme';
import { useCarriedTapGuard } from '@/hooks/useTapSettle';

const First = createContext(true);

/** 分组列表：一块画板里几行，行间的细线从文字左边开始（自动加，不用每行自己写） */
export function ListCard({ children }: { children: ReactNode }) {
  return (
    <Panel style={styles.card}>
      {Children.toArray(children).map((child, i) => <First key={i} value={i === 0}>{child}</First>)}
    </Panel>
  );
}

/** 分组列表的一行：图标、标签、右侧灰字和箭头。点了不是去下一页的（退出登录、删除账号）不放箭头 */
export default function ListRow({
  icon,
  label,
  detail,
  accessibilityLabel,
  onPress,
  destructive = false,
  chevron = true,
  disabled = false,
}: {
  icon?: IconName;
  label: string;
  detail?: string;
  accessibilityLabel?: string;
  onPress: () => void;
  /** 删除账号这类撤不回来的操作：红字 */
  destructive?: boolean;
  chevron?: boolean;
  disabled?: boolean;
}) {
  const first = useContext(First);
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
      {icon ? <View style={styles.icon}><Icon name={icon} size={20} weight="medium" color={destructive ? ios.red : ios.secondary} /></View> : null}
      <View style={[styles.body, !first && styles.divider]}>
        <Text style={[styles.label, destructive && styles.destructive, disabled && styles.disabled]}>{label}</Text>
        {detail ? <Text style={styles.detail}>{detail}</Text> : null}
        {chevron && <Icon name="forward" size={14} color={ios.tertiary} />}
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  card: { overflow: 'hidden' },
  row: { flexDirection: 'row', alignItems: 'center', gap: 14, paddingLeft: 16 },
  pressed: { backgroundColor: ios.fill },
  icon: { minWidth: 24, alignItems: 'center' },
  body: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 56, paddingVertical: 10, paddingRight: 16 },
  divider: { borderTopWidth: 1, borderTopColor: ios.separator },
  label: { ...textStyle.body, flex: 1 },
  destructive: { color: ios.red },
  disabled: { color: ios.tertiary },
  detail: { ...textStyle.body, color: ios.secondary, flexShrink: 1, textAlign: 'right' },
});
