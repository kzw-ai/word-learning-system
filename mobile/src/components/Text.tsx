import { Children, createContext, isValidElement, useContext, useImperativeHandle, useLayoutEffect, useRef, useState, type ReactNode, type Ref, type ComponentRef } from 'react';
import { Platform, StyleSheet, Text as NativeText, useWindowDimensions, type TextProps, type TextStyle } from 'react-native';
import { balancedInset, keepLastWords, longestWord } from '@/lib/balanceText';
import { BIG_TEXT, ios, latinFont, textLimit, toWeight, useBigText, zhFont, type Weight } from '@/theme';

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

/** 外层 Text 的字重：里面套的 Text 没写字重时跟着它。own：外层自己定了字体（楷体），里面不动。scale：安卓上放大了几倍 */
const Outer = createContext<{ weight: Weight; own: boolean; scale: number } | null>(null);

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
  // 字很大时不连：连着的两个词一行放不下，会从中间断开
  const shown = fontScale > BIG_TEXT ? text : keepLastWords(text);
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

/** 里面的文字都连起来，套在别的 Text 里的也算 */
const allText = (children: ReactNode): string =>
  Children.toArray(children).map(child => (
    typeof child === 'string' || typeof child === 'number' ? String(child)
      : isValidElement<{ children?: ReactNode }>(child) ? allText(child.props.children) : ''
  )).join('');

/** 不换行空格两边连着算一个词；换成普通空格就能在这里换行 */
const loosen = (child: ReactNode) => (typeof child === 'string' ? child.replace(/\u00a0/g, ' ') : child);
const LETTER_END = /[a-z\u00c0-\u024f]$/i;
const LETTER_START = /^[a-z\u00c0-\u024f]/i;

/**
 * 系统字号调得很大时（见 useBigText）：放大到这种字号的上限（textLimit）为止；最长的单词一行还放不下时再缩一点，
 * 单词不从中间断开（progre / ss）。缩之前先放开不换行的空格：连着的两个词放不下，也会断在单词中间。
 * 明显放不下的画到屏幕上以前就按字宽算好，看不到跳动；差一点点的估不准（字母之间有微调），看系统排出来的行里有没有断开的单词
 */
function FittedText({ style, children, maxFontSizeMultiplier, ref, onLayout, onTextLayout, ...props }: Props) {
  const own = useRef<ComponentRef<typeof NativeText>>(null);
  useImperativeHandle(ref, () => own.current as ComponentRef<typeof NativeText>, []);
  const { width: screen, fontScale } = useWindowDimensions();
  const flat = (StyleSheet.flatten(style) ?? {}) as TextStyle;
  const size = flat.fontSize ?? 14;
  const most = Math.min(fontScale, maxFontSizeMultiplier || textLimit(size));
  const text = allText(children);
  // 换了字、换了系统字号、转了屏幕：从头量
  const key = [text, most, screen].join('|');
  const [stored, setFit] = useState({ key, scale: most, loose: false });
  const fit = stored.key === key ? stored : { key, scale: most, loose: false };
  const shown = !fit.loose ? children : typeof children === 'string' ? loosen(children) : Children.map(children, loosen);
  const pad = flat.paddingHorizontal ?? flat.padding ?? 0;
  const sides = Number(flat.paddingLeft ?? pad) + Number(flat.paddingRight ?? pad);
  const shrink = (scale: number) => {
    if (!fit.loose && text.includes('\u00a0')) setFit({ ...fit, loose: true });
    else if (fit.scale > 1) setFit({ ...fit, scale: Math.max(1, scale) });
  };
  const check = (width: number) => {
    const room = width - sides;
    // 里面套着别的 Text 的，有的更粗：都按最粗的算
    const weight = plainText(children) === null ? 700 : toWeight(flat.fontWeight);
    const longest = size * longestWord(allText(shown), weight, (flat.letterSpacing ?? 0) / size);
    if (room > 0 && longest * fit.scale > room * 1.05) shrink((room / longest) * 0.985);
  };
  // 每次重画都看一眼：旁边的东西晚一拍才占好位置、这里被挤窄了的也接得住
  useLayoutEffect(() => check(own.current?.getBoundingClientRect?.().width ?? 0));
  return (
    <FlowText
      {...props}
      ref={own}
      style={style}
      maxFontSizeMultiplier={fit.scale}
      onLayout={event => {
        onLayout?.(event);
        check(event.nativeEvent.layout.width);
      }}
      onTextLayout={event => {
        onTextLayout?.(event);
        const { lines } = event.nativeEvent;
        if (lines.some((line, i) => i > 0 && LETTER_START.test(line.text) && LETTER_END.test(lines[i - 1].text))) shrink(fit.scale * 0.95);
      }}
    >
      {shown}
    </FlowText>
  );
}

/**
 * 全站的文字都用它，不用 react-native 的 Text。样式照常写 fontWeight（400、500、600、700）：
 * - 英文、拼音换成对应字重的 WordSans（安卓上自带字体只能按名字选字重，写 fontWeight 是描粗的）；
 * - 一行里夹的汉字分出来用系统黑体、同样的字重，字距正常。不分的话安卓上「Continue 顺利」里的汉字是细的；
 * - 写了 fontFamily 的（楷体 hanzi）不动。
 * 写了 tidyText 的，iOS 上由 BalancedText 折行。系统字号调得很大时由 FittedText 定放大几倍；套在里面的跟着外层
 */
export default function Text(props: Props) {
  const big = useBigText();
  const outer = useContext(Outer);
  return big && !outer && props.allowFontScaling !== false ? <FittedText {...props} /> : <FlowText {...props} />;
}

function FlowText(props: Props) {
  const text = Platform.OS === 'ios' && props.textBreakStrategy === 'balanced' ? plainText(props.children) : null;
  return text !== null ? <BalancedText {...props} text={text} /> : <PlainText {...props} />;
}

/**
 * 安卓上字号自己放大，不交给系统：安卓 14 起，字号越大放大得越少，行高的数总比字号大，就比字放大得少，几行字挤在一起，
 * 最后一行的下半截被切掉。自己乘就和 iOS 一样，字号、行高、字距同一个倍数，useScale 这些算出来的也才对得上
 */
const enlarged = ({ fontSize, lineHeight, letterSpacing }: TextStyle, scale: number): TextStyle => ({
  ...(fontSize !== undefined && { fontSize: fontSize * scale }),
  ...(lineHeight !== undefined && { lineHeight: lineHeight * scale }),
  ...(letterSpacing !== undefined && { letterSpacing: letterSpacing * scale }),
});

function PlainText({ style, children, ref, ...props }: Props) {
  const outer = useContext(Outer);
  const { fontScale } = useWindowDimensions();
  const flat = (StyleSheet.flatten(style) ?? {}) as TextStyle;
  const android = Platform.OS === 'android';
  const scale = !android || props.allowFontScaling === false ? 1
    : outer && !props.maxFontSizeMultiplier ? outer.scale : Math.min(fontScale, props.maxFontSizeMultiplier || Infinity);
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
    <Outer value={{ weight, own, scale }}>
      <NativeText
        ref={ref}
        {...props}
        {...(android ? { allowFontScaling: false } : null)}
        style={[outer ? null : styles.base, style, scale !== 1 && enlarged(outer ? flat : { fontSize: 14, ...flat }, scale), font]}
      >
        {content}
      </NativeText>
    </Outer>
  );
}

const styles = StyleSheet.create({
  // 安卓默认在字的上下多留一截，按钮、圆圈里的字会偏低
  base: { color: ios.label, ...(Platform.OS === 'android' ? { includeFontPadding: false } : null) },
});
