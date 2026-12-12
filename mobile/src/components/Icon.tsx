import { SymbolView, type SymbolViewProps } from 'expo-symbols';
import type { ColorValue } from 'react-native';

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
  replay: { ios: 'arrow.counterclockwise', android: 'replay' },
} as const;

export type IconName = keyof typeof ICONS;

export default function Icon({
  name,
  size = 20,
  color,
  weight = 'semibold',
}: {
  name: IconName;
  size?: number;
  color: ColorValue;
  weight?: Extract<SymbolViewProps['weight'], string>;
}) {
  return (
    <SymbolView
      name={ICONS[name] as SymbolViewProps['name']}
      size={size}
      tintColor={color}
      weight={weight}
      // 图标都配有文字或无障碍标签，图标本身不单独读出
      accessible={false}
    />
  );
}
