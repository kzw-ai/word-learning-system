import type { ComponentRef, Ref } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import Icon, { type IconName } from './Icon';
import { ios, spacing, textStyle } from '@/theme';

/** 分组标题（同 iOS 设置 App 的分组列表）：左边一个灰色小图标，只帮助扫读，不带颜色含义。 */
export default function SectionHeader({ title, icon, ref }: { title: string; icon?: IconName; ref?: Ref<ComponentRef<typeof Text>> }) {
  return (
    <View style={styles.row}>
      {icon ? (
        <View style={styles.icon}>
          <Icon name={icon} size={12} color={ios.secondaryLabel} weight="bold" />
        </View>
      ) : null}
      <Text ref={ref} style={styles.title} accessibilityRole="header">
        {title}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, paddingHorizontal: spacing.lg },
  icon: { minWidth: 22, minHeight: 22, borderRadius: 6, backgroundColor: ios.fill, alignItems: 'center', justifyContent: 'center' },
  // 占满这一行：按文字宽度收窄时，安卓量出来的宽度偶尔差一点，最后一个词换到第二行就看不见了（「Where you left off」少了 off）
  title: { ...textStyle.subheadline, fontWeight: '600', color: ios.secondaryLabel, flex: 1 },
});
