import { Children, createContext, useContext, type ReactNode, type Ref, type ComponentRef } from 'react';
import { Platform, StyleSheet, Text as NativeText, type TextProps, type TextStyle } from 'react-native';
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

/**
 * 全站的文字都用它，不用 react-native 的 Text。样式照常写 fontWeight（400、500、600、700）：
 * - 英文、拼音换成对应字重的 WordSans（安卓上自带字体只能按名字选字重，写 fontWeight 是描粗的）；
 * - 一行里夹的汉字分出来用系统黑体、同样的字重，字距正常。不分的话安卓上「Continue 顺利」里的汉字是细的；
 * - 写了 fontFamily 的（楷体 hanzi）不动。
 */
export default function Text({ style, children, ref, ...props }: TextProps & { ref?: Ref<ComponentRef<typeof NativeText>>; children?: ReactNode }) {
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
