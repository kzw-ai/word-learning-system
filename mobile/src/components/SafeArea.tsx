import type { ReactNode } from 'react';
import { Platform, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import { SafeAreaView, useSafeAreaInsets, type Edge } from 'react-native-safe-area-context';

const ALL: Edge[] = ['top', 'right', 'bottom', 'left'];

/**
 * 让开状态栏、刘海和屏幕底部的横条，代替库里的 SafeAreaView（它在安卓上第一帧拿不到边距，
 * 每次换页顶栏先画在状态栏上、再跳下来）：安卓用根部已经量好的边距，直接写成内边距。
 * iOS 照旧用原生的：标签栏页面的底部边距要由系统给，第一帧就是对的
 */
export default function SafeArea({ edges = ALL, style, children }: { edges?: Edge[]; style?: StyleProp<ViewStyle>; children: ReactNode }) {
  const insets = useSafeAreaInsets();
  if (Platform.OS === 'ios') return <SafeAreaView edges={edges} style={style}>{children}</SafeAreaView>;
  const own = StyleSheet.flatten(style) ?? {};
  // 样式里自己写的内边距照样留着，边距加在它上面（和原生的一样）
  const pad = (edge: Edge, ...mine: ViewStyle['padding'][]) => Number(mine.find((value) => value !== undefined) ?? 0) + (edges.includes(edge) ? insets[edge] : 0);
  return (
    <View
      style={[own, {
        paddingTop: pad('top', own.paddingTop, own.paddingVertical, own.padding),
        paddingBottom: pad('bottom', own.paddingBottom, own.paddingVertical, own.padding),
        paddingLeft: pad('left', own.paddingLeft, own.paddingHorizontal, own.padding),
        paddingRight: pad('right', own.paddingRight, own.paddingHorizontal, own.padding),
      }]}
    >
      {children}
    </View>
  );
}
