import { StyleSheet, Text, View } from 'react-native';
import Icon, { type IconName } from './Icon';
import { ios, spacing, textStyle } from '@/theme';

/** 分组标题（同 iOS 设置 App 的分组列表）：左边一个灰色小图标，只帮助扫读，不带颜色含义。 */
export default function SectionHeader({ title, icon }: { title: string; icon?: IconName }) {
  return (
    <View style={styles.row}>
      {icon ? (
        <View style={styles.icon}>
          <Icon name={icon} size={12} color={ios.secondaryLabel} weight="bold" />
        </View>
      ) : null}
      <Text style={styles.title} accessibilityRole="header">
        {title}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, paddingHorizontal: spacing.lg },
  icon: { width: 22, height: 22, borderRadius: 6, backgroundColor: ios.fill, alignItems: 'center', justifyContent: 'center' },
  title: { ...textStyle.subheadline, fontWeight: '600', color: ios.secondaryLabel },
});
