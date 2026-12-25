import { NativeTabs } from 'expo-router/native-tabs';
import { Platform } from 'react-native';
import { ios, latinFont, MAX_SCALE, useScale } from '@/theme';

/**
 * 底部标签栏：系统自带的（iOS 26 起是悬浮的玻璃胶囊，安卓是 Material 导航栏），四个主页面。
 * 学习、练习、自评、辨析是全屏任务，在这一层外面，不显示标签栏。
 * 加一页：在这里加 Trigger，页面放进 (tabs)/，外面包一层 TabPage（name 和文件名一样）
 */
const TABS = [
  { name: 'index', label: 'Learn', sf: { default: 'book', selected: 'book.fill' }, md: 'auto_stories' },
  { name: 'today-review', label: 'Review', sf: { default: 'calendar', selected: 'calendar' }, md: 'event_available' },
  { name: 'learning-dashboard', label: 'Progress', sf: { default: 'chart.bar', selected: 'chart.bar.fill' }, md: 'bar_chart' },
  { name: 'settings', label: 'Settings', sf: { default: 'gearshape', selected: 'gearshape.fill' }, md: 'settings' },
] as const;

export default function TabsLayout() {
  // 标签的字由系统画、跟着系统字号放大。安卓上放大到 1.35 倍为止：再大的话一格排不下，成了「Progre…」
  const scale = useScale();
  const size = Platform.OS === 'android' ? (12 * Math.min(scale, MAX_SCALE.nav)) / scale : 11;
  return (
    <NativeTabs
      tintColor={ios.tint}
      iconColor={{ default: ios.secondary, selected: ios.tint }}
      labelStyle={{
        default: { ...latinFont(500), fontSize: size, color: ios.secondary },
        selected: { ...latinFont(600), fontSize: size, color: ios.tint },
      }}
      // 下面几项只对安卓有用：iOS 26 起标签栏的底由系统画
      backgroundColor={ios.surface}
      indicatorColor={ios.tintBg}
      rippleColor={ios.tintBg}
      labelVisibilityMode="labeled"
      backBehavior="initialRoute"
    >
      {TABS.map(({ name, label, sf, md }) => (
        // 学过的位置、滚动都由各页自己管；再点一次当前标签回到顶部
        <NativeTabs.Trigger key={name} name={name} contentStyle={{ backgroundColor: ios.surface }}>
          <NativeTabs.Trigger.Label>{label}</NativeTabs.Trigger.Label>
          <NativeTabs.Trigger.Icon sf={sf} md={md} />
        </NativeTabs.Trigger>
      ))}
    </NativeTabs>
  );
}
