import { useState, type ComponentRef, type Ref } from 'react';
import { ScrollView, StyleSheet, View, type ScrollViewProps } from 'react-native';
import { ios } from '@/theme';

const CLEAR = 'rgba(255, 255, 255, 0)'; // ios.surface，全透明

/**
 * 顶栏和底栏之间能滚动的内容。滚到顶栏、底栏时渐隐，不硬切一刀：看得出那边还有内容（同网页 Screen）。
 * 渐隐的高度不超过内容自己的上下留白，滚到头时盖不到内容；上面的只在滚下去以后才有
 */
export default function ScrollArea({ style, onScroll, children, ref, fadeBottom = true, ...props }: Omit<ScrollViewProps, 'ref'> & {
  ref?: Ref<ComponentRef<typeof ScrollView>>;
  /** 下面接着带颜色的结果面板时不渐隐：面板有自己的边，贴着它的选项不能被盖淡 */
  fadeBottom?: boolean;
}) {
  const [scrolled, setScrolled] = useState(false);
  return (
    <View style={[styles.flex, style]} collapsable={false}>
      <ScrollView
        ref={ref}
        style={styles.flex}
        scrollEventThrottle={32}
        {...props}
        onScroll={event => {
          setScrolled(event.nativeEvent.contentOffset.y > 4);
          onScroll?.(event);
        }}
      >
        {children}
      </ScrollView>
      {scrolled && <View style={[styles.fade, styles.top]} />}
      {fadeBottom && <View style={[styles.fade, styles.bottom]} />}
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  fade: { position: 'absolute', left: 0, right: 0, height: 14, pointerEvents: 'none' },
  top: { top: 0, backgroundImage: `linear-gradient(to bottom, ${ios.surface}, ${CLEAR})` },
  bottom: { bottom: 0, backgroundImage: `linear-gradient(to top, ${ios.surface}, ${CLEAR})` },
});
