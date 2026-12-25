import { SymbolView, type SymbolViewProps } from 'expo-symbols';
import type { ColorValue } from 'react-native';

export interface SystemIconProps {
  name: { ios: string; android: string };
  size: number;
  color: ColorValue;
  weight?: Extract<SymbolViewProps['weight'], string>;
}

/** 图标用的字体，和界面字体一起在 app/_layout 里加载。iOS 的图标是系统画的，不用 */
export const ICON_FONT: Record<string, number> = {};

/** 系统图标（SF Symbols）。安卓的在 SystemIcon.android.tsx */
export default function SystemIcon({ name, size, color, weight }: SystemIconProps) {
  // 图标都配有文字或无障碍标签，图标本身不单独读出
  return <SymbolView name={name as SymbolViewProps['name']} size={size} tintColor={color} weight={weight} accessible={false} />;
}
