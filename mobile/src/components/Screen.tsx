import { useContext, type ComponentRef, type ReactNode, type Ref } from 'react';
import { KeyboardAvoidingView, Platform, ScrollView, StyleSheet, View, type ScrollViewProps, type StyleProp, type ViewStyle } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import SafeArea from './SafeArea';
import ScrollArea from './ScrollArea';
import { InTabs } from './TabPage';
import { GUTTER, ios, spacing, useScreenClass } from '@/theme';

/**
 * 页面外壳（同网页的 Screen）：白底，顶栏 nav、内容、底栏 footer 从上到下，内容自己滚，主按钮贴住屏幕底部。
 * 内容那一层至少和内容区一样高、是纵向排列：要把东西推到底的写 flex: 1。
 * 在标签栏的四个页面里（外面有 TabPage）不用另外说明：底栏自动停在标签栏上面；没有底栏时内容从标签栏后面滚过去
 */
export default function Screen({ nav, footer, sheet, children, center = false, bare = false, keyboard = false, style, scrollRef, scroll }: {
  nav?: ReactNode;
  /** 主按钮。各页的主按钮都在屏幕底部同一处 */
  footer?: ReactNode;
  /** 代替 footer 的结果面板（答完一题从底部升起），自己带颜色、圆角和底部安全区，见 ResultSheet */
  sheet?: ReactNode;
  children: ReactNode;
  /** 加载中、空状态这类只有一两行字的页面：内容居中 */
  center?: boolean;
  /** 自己排顶栏、滚动和底栏：只给还没换成新写法的页面用 */
  bare?: boolean;
  /** 页面里有输入框、按钮在底栏里：键盘弹出来时底栏跟着上移 */
  keyboard?: boolean;
  /** 内容那一层的样式（gap 之类） */
  style?: StyleProp<ViewStyle>;
  scrollRef?: Ref<ComponentRef<typeof ScrollView>>;
  /** 传给里面滚动视图的：keyboardShouldPersistTaps、scrollEnabled 等 */
  scroll?: Omit<ScrollViewProps, 'contentContainerStyle' | 'children'>;
}) {
  const { short } = useScreenClass();
  const inTabs = useContext(InTabs);
  const insets = useSafeAreaInsets();
  if (bare) {
    return (
      <View style={styles.root}>
        <SafeArea style={[styles.flex, center && styles.bareCenter, style]}>{children}</SafeArea>
      </View>
    );
  }
  const bottom = sheet || footer;
  // 底栏要让开屏幕底部的横条；在标签栏里 iOS 要让开的是标签栏，安卓的标签栏自己占位置，不用再让
  const footerEdge = Boolean(footer) && !sheet && !(inTabs && Platform.OS === 'android');
  // 没有底栏：滚到底时让开标签栏、屏幕底部的横条。iOS 由系统加（见下面 contentInsetAdjustmentBehavior）；
  // 安卓的标签栏自己占位置，只有不在标签栏里的页面要自己让
  const clear = !bottom && !inTabs && Platform.OS === 'android' ? { paddingBottom: GUTTER + insets.bottom } : null;
  return (
    <View style={styles.root}>
      <SafeArea style={styles.flex} edges={footerEdge ? ['top', 'left', 'right', 'bottom'] : ['top', 'left', 'right']}>
        {nav}
        <ScrollArea
          ref={scrollRef}
          {...scroll}
          fadeBottom={!sheet}
          contentInsetAdjustmentBehavior={bottom ? 'never' : 'automatic'}
          contentContainerStyle={[styles.content, short && styles.contentShort, bottom ? styles.fill : clear, !nav && styles.contentNoNav, center && styles.center, style]}
        >
          {children}
        </ScrollArea>
        {sheet || (footer && (
          <KeyboardAvoidingView behavior="padding" enabled={keyboard}>
            <View style={[styles.footer, inTabs && styles.footerInTabs]}>{footer}</View>
          </KeyboardAvoidingView>
        ))}
      </SafeArea>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: ios.surface },
  flex: { flex: 1 },
  bareCenter: { alignItems: 'center', justifyContent: 'center', gap: spacing.md, paddingHorizontal: GUTTER },
  fill: { flexGrow: 1 },
  content: { paddingHorizontal: GUTTER, paddingTop: spacing.md, paddingBottom: GUTTER },
  contentShort: { paddingBottom: spacing.md },
  contentNoNav: { paddingTop: spacing.xl },
  center: { flexGrow: 1, alignItems: 'center', justifyContent: 'center', gap: spacing.md },
  footer: { paddingHorizontal: GUTTER, paddingTop: spacing.xs, paddingBottom: spacing.sm },
  footerInTabs: { paddingBottom: spacing.md },
});
