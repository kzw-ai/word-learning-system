import { useLayoutEffect, useRef, useState, type ComponentRef } from 'react';
import { StyleSheet, useWindowDimensions, type Text as NativeText, type StyleProp, type TextStyle } from 'react-native';
import Text from './Text';
import { fitMeanings } from '@/lib/balanceText';
import { tidyText, toWeight } from '@/theme';

/**
 * 顺带提一下的释义，最多 lines 行：放不下时只写开头几条完整的意思（见 fitMeanings），读屏器念全部的。
 * 画到屏幕上以前就量好宽度，看不到跳动；旁边的东西晚一拍才占好位置、宽度变了的，再算一次。lines 不传就不限行数
 */
export default function BriefMeaning({ children: text, lines, style }: { children: string; lines?: number; style?: StyleProp<TextStyle> }) {
  const own = useRef<ComponentRef<typeof NativeText>>(null);
  const { width: screen, fontScale } = useWindowDimensions();
  const [room, setRoom] = useState(0);
  useLayoutEffect(() => {
    setRoom(own.current?.getBoundingClientRect?.().width ?? 0);
  }, [text, screen, fontScale]);
  const flat = (StyleSheet.flatten(style) ?? {}) as TextStyle;
  const shown = lines
    ? fitMeanings(text, room, { size: (flat.fontSize ?? 14) * fontScale, weight: toWeight(flat.fontWeight), letterSpacing: flat.letterSpacing, maxLines: lines })
    : text;
  return (
    <Text
      ref={own}
      style={style}
      numberOfLines={lines}
      onLayout={event => setRoom(event.nativeEvent.layout.width)}
      accessibilityLabel={shown === text ? undefined : text}
      {...tidyText}
    >
      {shown}
    </Text>
  );
}
