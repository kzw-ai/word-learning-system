import { createContext, useContext, useLayoutEffect, useRef, useState, type ComponentRef, type ReactNode } from 'react';
import { StyleSheet, useWindowDimensions, type Text as NativeText, type StyleProp, type TextStyle } from 'react-native';
import Text from '@/components/Text';
import { curly, splitAsides, splitMeanings } from '@/lib/definition';
import { textStyle, tidyText, useTextScale } from '@/theme';

/** 外面那块还要再短一点时给（见 AnswerSheet）：atMost 每处最多几行；还在收的那一次叫 onShrink，外面等收好了再量 */
export const GlossFit = createContext<{ atMost: number; onShrink: () => void } | null>(null);

/**
 * 英文意思，最多 lines 行，放不下时从最后一条起整条去掉，写出来的都是完整的，不出现「…」（同网页 Gloss）。
 * 最少留第一条，它自己放不下就多占一行，还不够（「classifier for things with mouths (people, domestic animals, …)」）
 * 才去掉括号里的补充：短的补充往往要紧（以为：think (mistakenly)）。
 * before、after 是同一行里前后跟着的（词、拼音，「Missed 2」），一直都在。
 * style 里要写 lineHeight：按它算几行
 */
export function Gloss({ text, lines = Infinity, before, after, style }: { text: string; lines?: number; before?: ReactNode; after?: string; style?: StyleProp<TextStyle> }) {
  const fit = useContext(GlossFit);
  const flat = StyleSheet.flatten(style);
  const scale = useTextScale(flat?.fontSize ?? textStyle.body.fontSize);
  const ref = useRef<ComponentRef<typeof NativeText>>(null);
  const meanings = splitMeanings(text);
  const limit = Math.min(lines, fit?.atMost ?? Infinity);
  const { width } = useWindowDimensions();
  const lineHeight = (flat?.lineHeight ?? textStyle.body.lineHeight) * scale;
  // 这几样变了就从头量：后面多跟了一句（查到时间以后才知道要不要写「Missed 2」）、转了屏幕或分屏、换了系统字号
  const all = [text, after, width, lineHeight].join('\n');
  // 收了几次：先从最后一条起一条一条去掉，只剩第一条以后再收，就是去掉它括号里的补充
  const [stored, setStored] = useState({ all, cuts: 0 });
  const cuts = stored.all === all ? stored.cuts : 0;
  const rest = Math.max(meanings.length - 1 - cuts, 0);
  const [first, plain] = [meanings[0] ?? '', splitAsides(meanings[0] ?? '').filter((_, i) => i % 2 === 0).join('')];
  const canCut = cuts < meanings.length - 1 || (cuts === meanings.length - 1 && plain !== first);
  // 第一条自己可以多占一行
  const allowed = rest > 0 ? limit : limit + 1;
  const onShrink = fit?.onShrink;
  // 新架构上当场就量得到，画出来时已经收好，看不到先长后短地跳一下
  useLayoutEffect(() => {
    if (allowed === Infinity || !canCut) return;
    ref.current?.measure((_x, _y, _width, height) => {
      // 多算半行：行里夹着的汉字可能把一行撑高一点
      if (height <= lineHeight * (allowed + 0.5)) return;
      onShrink?.();
      setStored({ all, cuts: cuts + 1 });
    });
  }, [all, allowed, cuts, canCut, lineHeight, onShrink]);
  const shown = [cuts >= meanings.length ? plain : first, ...meanings.slice(1, 1 + rest)];
  return <Text ref={ref} style={style} {...tidyText}>{before}{shown.map(curly).join('; ')}{after}</Text>;
}
