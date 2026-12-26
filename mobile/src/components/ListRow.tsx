import { Children, createContext, useContext, type ReactNode } from 'react';
import { Pressable, StyleSheet, View, type StyleProp, type TextStyle } from 'react-native';
import Icon, { type IconName } from './Icon';
import Panel from './Panel';
import Text from './Text';
import { withZh, ZhWord } from './Zh';
import { ios, textStyle, useBigText } from '@/theme';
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
  labelStyle,
  accessibilityLabel,
  onPress,
  destructive = false,
  chevron = true,
  disabled = false,
}: {
  icon?: IconName;
  label: string;
  detail?: string;
  /** 标签是大一号的汉字时（复习的词单） */
  labelStyle?: StyleProp<TextStyle>;
  accessibilityLabel?: string;
  onPress: () => void;
  /** 删除账号这类撤不回来的操作：红字 */
  destructive?: boolean;
  chevron?: boolean;
  disabled?: boolean;
}) {
  const first = useContext(First);
  const big = useBigText();
  // 连点的第二下会落到下一页的按钮上：行也要记（同主次按钮）
  const guard = useCarriedTapGuard();
  // 大一号的汉字少放大一点，四个字的词不从中间断开
  const limit = labelStyle ? 1.2 : undefined;
  // 只有一个「一」的（复习的词单）：圆角淡底跟着字走，后面的空处另外撑开
  const name = label === '一'
    ? <View style={[styles.one, !big && styles.grow]}><ZhWord style={[styles.label, labelStyle]} maxFontSizeMultiplier={limit}>{label}</ZhWord></View>
    : <Text style={[styles.label, !big && styles.grow, labelStyle, destructive && styles.destructive, disabled && styles.disabled]} maxFontSizeMultiplier={limit}>{withZh(label)}</Text>;
  const note = detail ? <Text style={[styles.detail, big && styles.detailBelow]}>{detail}</Text> : null;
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
        {/* 系统字号调得很大时右侧灰字换到下一行：并排的话它先占满宽度，标签被挤没了 */}
        {big ? <View style={styles.stacked}>{name}{note}</View> : <>{name}{note}</>}
        {chevron && <Icon name="forward" size={14} color={ios.tertiary} />}
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  one: { flexDirection: 'row' },
  card: { overflow: 'hidden' },
  row: { flexDirection: 'row', alignItems: 'center', gap: 14, paddingLeft: 16 },
  pressed: { backgroundColor: ios.fill },
  icon: { minWidth: 24, alignItems: 'center' },
  body: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 56, paddingVertical: 10, paddingRight: 16 },
  divider: { borderTopWidth: 1, borderTopColor: ios.separator },
  stacked: { flex: 1, minWidth: 0, gap: 2 },
  grow: { flex: 1 },
  label: textStyle.body,
  destructive: { color: ios.red },
  disabled: { color: ios.tertiary },
  detail: { ...textStyle.note, color: ios.secondary, flexShrink: 1, textAlign: 'right' },
  detailBelow: { textAlign: 'left' },
});
