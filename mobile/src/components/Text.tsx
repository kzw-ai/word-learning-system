import { Children, createContext, useContext, useImperativeHandle, useLayoutEffect, useRef, useState, type ReactNode, type Ref, type ComponentRef } from 'react';
import { Platform, StyleSheet, Text as NativeText, useWindowDimensions, type TextProps, type TextStyle } from 'react-native';
import { balancedInset, keepLastWords } from '@/lib/balanceText';
import { ios, latinFont, toWeight, zhFont, type Weight } from '@/theme';

/** 汉字和全角标点。弯引号、省略号、破折号中英文共用：夹在汉字中间的跟汉字走。\u2060 是 zhText 插的零宽字符 */
const HAN = '\\u2e80-\\u9fff\\uf900-\\ufaff\\uff00-\\uffef';
const RUN = new RegExp(`[${HAN}](?:[${HAN}\\u2060\\u2018-\\u201d\\u2026\\u2014·]*[${HAN}])?`, 'g');
const ALL_HAN = new RegExp(`^[${HAN}\\u2060\\u2018-\\u201d\\u2026\\u2014·\\s]*[${HAN}][${HAN}\\u2060\\u2018-\\u201d\\u2026\\u2014·\\s]*$`);

/** 一段文字按「汉字」「其余」拆开。没有汉字时原样返回一段 */
export const splitHan = (text: string): { text: string; han: boolean }[] => {
  const parts: { text: string; han: boolean }[] = [];
  let at = 0;
  for (const match of text.matchAll(RUN)) {
    if (match.index > at) parts.push({ text: text.slice(at, match.index), han: false });
    let run = match[0];
    // 收尾的引号：前引号也在这一段里才跟着汉字走。英文句子里引着一个词（the word “顺利” means）时两边都用英文引号
    const next = text[match.index + run.length];
    if ((next === '”' && run.includes('“')) || (next === '’' && run.includes('‘'))) run += next;
    parts.push({ text: run, han: true });
    at = match.index + run.length;
  }
  if (at < text.length || parts.length === 0) parts.push({ text: text.slice(at), han: false });
  return parts;
};

/** 外层 Text 的字重：里面套的 Text 没写字重时跟着它。own：外层自己定了字体（楷体），里面不动 */
const Outer = createContext<{ weight: Weight; own: boolean } | null>(null);

type Props = TextProps & { ref?: Ref<ComponentRef<typeof NativeText>>; children?: ReactNode };

/** 只有字符串、数字的内容连成一段；里面还套着别的 Text 的是 null */
const plainText = (children: ReactNode): string | null => {
  const parts = Children.toArray(children);
  return parts.length > 0 && parts.every(part => typeof part === 'string' || typeof part === 'number') ? parts.join('') : null;
};

/**
 * iOS 的系统文字不会把几行排得差不多长（网页有 text-balance，安卓有 textBreakStrategy），lineBreakStrategyIOS 也常留下最后一个词单独一行。
 * 这里排好以后量一下宽度，按字体里的字宽算出右边（居中的是两边）要空出多少，再收窄。画到屏幕上以前就量好，看不到跳动。
 * 算得太窄、多排出一行时放回原来的宽度；旁边的东西晚一拍才占好位置、这里被挤窄了的，按新的宽度再算
 */
function BalancedText({ text, style, ref, onLayout, ...props }: Props & { text: string }) {
  const own = useRef<ComponentRef<typeof NativeText>>(null);
  useImperativeHandle(ref, () => own.current as ComponentRef<typeof NativeText>, []);
  const { width: screen, fontScale } = useWindowDimensions();
  const flat = (StyleSheet.flatten(style) ?? {}) as TextStyle;
  const scale = props.allowFontScaling === false ? 1 : Math.min(fontScale, props.maxFontSizeMultiplier || Infinity);
  const size = (flat.fontSize ?? 14) * scale;
  // 样式里自己写的左右留白：空出来的加在它上面
  const pad = flat.paddingHorizontal ?? flat.padding ?? 0;
  const [left, right] = [flat.paddingLeft ?? pad, flat.paddingRight ?? pad].map(Number);
  const weight = toWeight(flat.fontWeight);
  const shown = keepLastWords(text);
  const key = [shown, size, weight, screen].join('|');
  // room：收窄以后留给字的宽度；tries：量过几次（最多三次，免得和外面的布局来回推）
  const [fit, setFit] = useState<{ key: string; inset: number; room: number; height: number; tries: number } | null>(null);
  const measure = (width: number, height: number, tries: number) => {
    const inset = balancedInset(shown, width - left - right, { size, weight, letterSpacing: flat.letterSpacing, maxLines: props.numberOfLines });
    setFit({ key, height, inset, room: width - left - right - inset, tries });
  };
  // 每次重画都看一眼（宽度是 0 的，等排版好了再量）；同样的字只量一次、最多再放回一次，不会一直重画
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useLayoutEffect(() => {
    const box = own.current?.getBoundingClientRect?.();
    if (!box?.width) return;
    if (fit?.key !== key) measure(box.width, box.height, 1);
    else if (fit.inset > 0 && fit.tries < 3 && box.height > fit.height + 1) setFit({ ...fit, inset: 0, tries: 3 });
  });
  const inset = fit?.key === key ? fit.inset : 0;
  return (
    <PlainText
      {...props}
      ref={own}
      onLayout={event => {
        onLayout?.(event);
        const { width, height } = event.nativeEvent.layout;
        // 宽度跟着字走的（外面居中的）收窄以后框会小一点点，不算被挤窄
        if (fit?.key === key && fit.inset > 0 && fit.tries < 3 && width - left - right - fit.inset < fit.room * 0.975) measure(width, height, fit.tries + 1);
      }}
      style={[style, inset > 0 && (flat.textAlign === 'center' ? { paddingLeft: left + inset / 2, paddingRight: right + inset / 2 } : { paddingRight: right + inset })]}
    >
      {shown}
    </PlainText>
  );
}

/**
 * 全站的文字都用它，不用 react-native 的 Text。样式照常写 fontWeight（400、500、600、700）：
 * - 英文、拼音换成对应字重的 WordSans（安卓上自带字体只能按名字选字重，写 fontWeight 是描粗的）；
 * - 一行里夹的汉字分出来用系统黑体、同样的字重，字距正常。不分的话安卓上「Continue 顺利」里的汉字是细的；
 * - 写了 fontFamily 的（楷体 hanzi）不动。
 * 写了 tidyText 的，iOS 上由 BalancedText 折行
 */
export default function Text(props: Props) {
  const text = Platform.OS === 'ios' && props.textBreakStrategy === 'balanced' ? plainText(props.children) : null;
  return text !== null ? <BalancedText {...props} text={text} /> : <PlainText {...props} />;
}

function PlainText({ style, children, ref, ...props }: Props) {
  const outer = useContext(Outer);
  const flat = (StyleSheet.flatten(style) ?? {}) as TextStyle;
  const own = flat.fontFamily !== undefined || (outer?.own ?? false);
  const weight = flat.fontWeight === undefined && outer ? outer.weight : toWeight(flat.fontWeight);

  // 整段都是汉字：整个换成黑体，不再套一层（缩字、行高都按它算）
  const only = typeof children === 'string' ? children : null;
  const pure = !own && only !== null && ALL_HAN.test(only);
  // 里面套的、没写字重的：字体跟着外层，不重新设（设了会把外层的粗体盖成常规）
  const font = own ? null : pure ? zhFont(weight) : outer && flat.fontWeight === undefined ? null : latinFont(weight);

  const content = own || pure ? children : Children.map(children, child => {
    if (typeof child !== 'string') return child;
    const parts = splitHan(child);
    if (parts.length === 1 && !parts[0].han) return child;
    return parts.map((part, i) => (part.han ? <NativeText key={i} style={zhFont(weight)}>{part.text}</NativeText> : part.text));
  });

  return (
    <Outer value={{ weight, own }}>
      <NativeText ref={ref} {...props} style={[outer ? null : styles.base, style, font]}>{content}</NativeText>
    </Outer>
  );
}

const styles = StyleSheet.create({
  // 安卓默认在字的上下多留一截，按钮、圆圈里的字会偏低
  base: { color: ios.label, ...(Platform.OS === 'android' ? { includeFontPadding: false } : null) },
});
