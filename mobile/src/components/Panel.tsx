import type { ComponentRef, ReactNode, Ref } from 'react';
import { StyleSheet, View, type StyleProp, type ViewProps, type ViewStyle } from 'react-native';
import Text from './Text';
import { ios, radius, textStyle } from '@/theme';

/**
 * 画板：白页面上的一块底，托住这一页的主角（大字、日历、题干）或一组列表。没有边框和阴影，高度跟着内容走，画板不套画板。
 * tone brand：深蓝实底，一屏最多一块，只给正在学的词（里面的汉字放在白色田字格上，见 WordTiles）和今天要复习几个；里面的字写白色
 */
export default function Panel({ tone = 'plain', style, ...props }: ViewProps & { tone?: 'plain' | 'brand' }) {
  return <View {...props} style={[styles.panel, tone === 'brand' && styles.brand, style]} />;
}

/** 分组：小标题下面跟内容。action 放标题右边（蓝字按钮）；ref 是小标题，展开以后把读屏焦点移过去用 */
export function Section({ ref, title, action, style, children }: { ref?: Ref<ComponentRef<typeof Text>>; title: string; action?: ReactNode; style?: StyleProp<ViewStyle>; children: ReactNode }) {
  return (
    <View style={[styles.section, style]}>
      <View style={styles.head}>
        <Text ref={ref} style={styles.title} accessibilityRole="header">{title}</Text>
        {action}
      </View>
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  panel: { backgroundColor: ios.bg, borderRadius: radius.panel },
  brand: { backgroundColor: ios.tint },
  section: { gap: 10 },
  // 系统字号调大、一行放不下时 action 换到下一行，不把小标题挤成两行
  head: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'baseline', justifyContent: 'space-between', columnGap: 12 },
  title: { ...textStyle.lead, fontWeight: '700', flexShrink: 1 },
});
