import { SymbolView, type SymbolViewProps } from 'expo-symbols';
import { Platform, type ColorValue } from 'react-native';
import Svg, { Circle, Path } from 'react-native-svg';
import { MAX_SCALE, useScale } from '@/theme';

/**
 * 系统图标：iOS 用 SF Symbols，安卓用 Material Symbols（expo-symbols 自带字体）。
 * 只列用到的图标，两边各取最接近的一个，避免页面里到处写平台判断。
 */
const ICONS = {
  speaker: { ios: 'speaker.wave.2.fill', android: 'volume_up' },
  stop: { ios: 'stop.fill', android: 'stop' },
  warning: { ios: 'exclamationmark.circle', android: 'error' },
  back: { ios: 'chevron.left', android: 'chevron_left' },
  forward: { ios: 'chevron.right', android: 'chevron_right' },
  correct: { ios: 'checkmark.circle.fill', android: 'check_circle' },
  wrong: { ios: 'xmark.circle.fill', android: 'cancel' },
  flame: { ios: 'flame.fill', android: 'local_fire_department' },
  meaning: { ios: 'book.fill', android: 'menu_book' },
  characters: { ios: 'square.grid.2x2.fill', android: 'grid_view' },
  reason: { ios: 'questionmark.circle.fill', android: 'help' },
  difference: { ios: 'arrow.left.arrow.right', android: 'compare_arrows' },
  examples: { ios: 'text.quote', android: 'format_quote' },
  tip: { ios: 'lightbulb.fill', android: 'lightbulb' },
  quiz: { ios: 'checklist', android: 'checklist' },
  review: { ios: 'clock.arrow.circlepath', android: 'history' },
  learn: { ios: 'text.book.closed.fill', android: 'auto_stories' },
  done: { ios: 'checkmark.seal.fill', android: 'verified' },
  today: { ios: 'calendar', android: 'calendar_today' },
  progress: { ios: 'chart.bar.fill', android: 'bar_chart' },
  person: { ios: 'person.crop.circle.fill', android: 'account_circle' },
  level: { ios: 'graduationcap.fill', android: 'school' },
  settings: { ios: 'slider.horizontal.3', android: 'tune' },
  replay: { ios: 'arrow.counterclockwise', android: 'replay' },
  signOut: { ios: 'rectangle.portrait.and.arrow.right', android: 'logout' },
  remove: { ios: 'trash.fill', android: 'delete' },
  privacy: { ios: 'hand.raised.fill', android: 'privacy_tip' },
  steps: { ios: 'list.number', android: 'format_list_numbered' },
} as const;

export type IconName = keyof typeof ICONS;

// 安卓的箭头字形只占图标框的三分之一，同样的字号看着比 iOS 小一圈
const ARROW = Platform.OS === 'android' ? 1.45 : 1;

// 安卓的 Material Symbols 只有细线空心的一套，对错、完成、火苗看着比 iPhone 和网页轻一截：这四个照网页（components/app/icons.tsx）画实心的
const SOLID = Platform.OS === 'android' ? {
  correct: 'M7.2 12.4l3.2 3.2 6.4-6.8',
  wrong: 'M8.4 8.4l7.2 7.2M15.6 8.4l-7.2 7.2',
  done: 'M23 12l-2.44-2.79.34-3.69-3.61-.82-1.89-3.2L12 2.96 8.6 1.5 6.71 4.69 3.1 5.5l.34 3.7L1 12l2.44 2.79-.34 3.7 3.61.82L8.6 22.5l3.4-1.47 3.4 1.46 1.89-3.19 3.61-.82-.34-3.69L23 12zm-12.91 4.72l-3.8-3.81 1.48-1.48 2.32 2.33 5.85-5.87 1.48 1.48-7.33 7.35z',
  flame: 'M19.48 12.35c-1.57-4.08-7.16-4.3-5.81-10.23.1-.44-.37-.78-.75-.55C9.29 3.71 6.68 8 8.87 13.62c.18.46-.36.89-.75.59-1.81-1.37-2-3.34-1.84-4.75.06-.52-.62-.77-.91-.34C4.69 10.16 4 11.84 4 14.37c.38 5.6 5.11 7.32 6.81 7.54 2.43.31 5.06-.14 6.95-1.87 2.08-1.93 2.84-5.01 1.72-7.69z',
} as Partial<Record<IconName, string>> : {};

export default function Icon({
  name,
  size = 20,
  color,
  weight = 'semibold',
  maxScale = MAX_SCALE.icon,
}: {
  name: IconName;
  size?: number;
  color: ColorValue;
  weight?: Extract<SymbolViewProps['weight'], string>;
  /** 系统字号调大时图标跟着旁边的字变大，最多这么多倍 */
  maxScale?: number;
}) {
  const scale = useScale(maxScale) * (name === 'back' || name === 'forward' ? ARROW : 1);
  const solid = SOLID[name];
  if (solid) {
    return (
      <Svg width={size * scale} height={size * scale} viewBox="0 0 24 24" accessible={false}>
        {name === 'correct' || name === 'wrong' ? (
          <>
            <Circle cx={12} cy={12} r={11} fill={color} />
            <Path d={solid} fill="none" stroke="#fff" strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round" />
          </>
        ) : <Path d={solid} fill={color} />}
      </Svg>
    );
  }
  return (
    <SymbolView
      name={ICONS[name] as SymbolViewProps['name']}
      size={size * scale}
      tintColor={color}
      weight={weight}
      // 图标都配有文字或无障碍标签，图标本身不单独读出
      accessible={false}
    />
  );
}
