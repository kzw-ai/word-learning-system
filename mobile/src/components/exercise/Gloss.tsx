import { createContext, useContext, useLayoutEffect, useRef, useState, type ComponentRef, type ReactNode } from 'react';
import { StyleSheet, type Text as NativeText, type StyleProp, type TextStyle } from 'react-native';
import Text from '@/components/Text';
import { curly, splitMeanings } from '@/lib/definition';
import { textStyle, tidyText, useScale } from '@/theme';

/** 外面那块还要再短一点时给（见 AnswerSheet）：atMost 每处最多几行；还在收的那一次叫 onShrink，外面等收好了再量 */
export const GlossFit = createContext<{ atMost: number; onShrink: () => void } | null>(null);

/**
 * 英文意思，最多 lines 行，放不下时从最后一条起整条去掉，写出来的都是完整的，不出现「…」（同网页 Gloss）。
 * 最少留第一条，它自己太长就折行。before、after 是同一行里前后跟着的（词、拼音，「Missed 2」），一直都在。
 * style 里要写 lineHeight：按它算几行
 */
export function Gloss({ text, lines = Infinity, before, after, style }: { text: string; lines?: number; before?: ReactNode; after?: string; style?: StyleProp<TextStyle> }) {
  const fit = useContext(GlossFit);
  const scale = useScale();
  const ref = useRef<ComponentRef<typeof NativeText>>(null);
  const meanings = splitMeanings(text);
  const limit = Math.min(lines, fit?.atMost ?? Infinity);
  // 后面多跟了一句（查到时间以后才知道要不要写「Missed 2」）也重新量
  const all = text + (after ?? '');
  const [stored, setStored] = useState({ all, count: meanings.length });
  const count = stored.all === all ? stored.count : meanings.length;
  const lineHeight = (StyleSheet.flatten(style)?.lineHeight ?? textStyle.body.lineHeight) * scale;
  const onShrink = fit?.onShrink;
  // 新架构上当场就量得到，画出来时已经收好，看不到先长后短地跳一下
  useLayoutEffect(() => {
    if (limit === Infinity || count <= 1) return;
    ref.current?.measure((_x, _y, _width, height) => {
      // 多算半行：行里夹着的汉字可能把一行撑高一点
      if (height <= lineHeight * (limit + 0.5)) return;
      onShrink?.();
      setStored({ all, count: count - 1 });
    });
  }, [all, limit, count, lineHeight, onShrink]);
  return <Text ref={ref} style={style} {...tidyText}>{before}{meanings.slice(0, count).map(curly).join('; ')}{after}</Text>;
}
