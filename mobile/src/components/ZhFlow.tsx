import type { ComponentRef, Ref } from 'react';
import { StyleSheet, View, type StyleProp, type TextStyle, type ViewStyle } from 'react-native';
import { TARGET } from './PhraseTiles';
import Text from './Text';
import { balancedWidth, lineCount } from '@/lib/balanceLines';
import { findWords } from '@/lib/contrastLayout';
import { ios, zhFont } from '@/theme';

/** 一段中文里的一小块。look：有底色、圆角、描边的画成小块（空位也是，text 留空） */
export interface ZhPiece {
  text: string;
  look?: StyleProp<ViewStyle>;
  textStyle?: StyleProp<TextStyle>;
  /** 小块比里面的字多占多宽（留白、边距） */
  extra?: number;
}

/** 收尾的标点跟着前一个字，不落到行首 */
const CLOSING = /^[，。！？、；：”’）》…,.!?;:)]/;
/** 开头的标点跟着后一个字，不落到行尾 */
const OPENING = /[“‘（《(]$/;

const widthOf = ({ text, extra = 0 }: ZhPiece, size: number) =>
  Array.from(text).reduce((sum, char) => sum + (/[!-~\s]/.test(char) ? 0.58 : 1), 0) * size + extra;

/** 一行放得下时这几块一共多宽 */
export const flowWidth = (groups: ZhPiece[][], size: number) => groups.flat().reduce((sum, piece) => sum + widthOf(piece, size), 0);

/** 普通文字切成能换行的一块一块：汉字一个一块，字母数字连着的一块，标点跟着前一块 */
export const flowPieces = (text: string): ZhPiece[][] => {
  const groups: ZhPiece[][] = [];
  for (const [part] of text.matchAll(/[\u3400-\u9fff]|[A-Za-z0-9]+|[^\u3400-\u9fffA-Za-z0-9]/g)) {
    const last = groups[groups.length - 1];
    if (last && (CLOSING.test(part) || OPENING.test(last[last.length - 1].text))) last.push({ text: part });
    else groups.push([{ text: part }]);
  }
  return groups;
};

/** 按逗号、句号分成几节，一节里不换行 */
const clauses = (groups: ZhPiece[][]): ZhPiece[][] => {
  const merged: ZhPiece[][] = [];
  let open = false;
  for (const group of groups) {
    if (open) merged[merged.length - 1].push(...group);
    else merged.push([...group]);
    open = !/[，。！？；：、]$/.test(group[group.length - 1].text);
  }
  return merged;
};

/**
 * 一段中文，里面有几块要画底色、圆角、蓝圈（RN 行内的字只能有方的底色）：一块一块排开，自己折行，每行差不多宽。
 * 同一组的不拆到两行。读屏器念整句 label
 */
export default function ZhFlow({ groups: pieces, size, lineHeight, room, weight = 500, label, ref }: {
  groups: ZhPiece[][];
  /** 已经乘过系统字号倍率的字号 */
  size: number;
  lineHeight: number;
  /** 有多宽可以用 */
  room: number;
  weight?: 500 | 600;
  label: string;
  ref?: Ref<ComponentRef<typeof View>>;
}) {
  const widths = (parts: ZhPiece[][]) => parts.map(part => flowWidth([part], size));
  // 在标点后面换行不多占一行的，只在标点后面换：App 里没有分词，别处换行可能把一个词拆开（怎 / 么）
  const phrases = clauses(pieces);
  const byPhrase = Math.max(...widths(phrases)) <= room && lineCount(widths(phrases), room, 0) === lineCount(widths(pieces), room, 0);
  const groups = byPhrase ? phrases : pieces;
  const width = balancedWidth(widths(groups), room, 0);
  const text = [zhFont(weight), { fontSize: size, lineHeight }];
  // 小块只包住字，不撑到一整行高
  const inside = { lineHeight: Math.round(size * 1.35) };
  return (
    <View
      ref={ref}
      style={[styles.flow, { maxWidth: width === null ? room : Math.min(room, Math.ceil(width) + groups.length) }]}
      accessible
      accessibilityLabel={label}
      accessibilityLanguage="zh-CN"
    >
      {groups.map((group, i) => (
        <View key={i} style={styles.group}>
          {group.map((piece, j) => {
            const character = <Text key={j} style={[text, piece.textStyle, piece.look !== undefined && inside]} allowFontScaling={false}>{piece.text}</Text>;
            return piece.look ? <View key={j} style={piece.look}>{character}</View> : character;
          })}
        </View>
      ))}
    </View>
  );
}

/**
 * 把正在讲的两个词标出来：垫白底，一眼看出这一对换的是哪个词（只加粗看不出来，字色又不能变）。
 * target：正在学的是第几个，它用蓝圈（例句里用；搭配、对错对照一行挨一行，都圈就太花）
 */
export const markWords = (text: string, words: string[], target?: number): ZhPiece[][] => {
  const groups: ZhPiece[][] = [];
  let from = 0;
  for (const [start, end, word] of findWords(text, words)) {
    groups.push(...flowPieces(text.slice(from, start)));
    groups.push([{ text: text.slice(start, end), textStyle: styles.bold, ...(word === target ? { look: styles.target, extra: 12 } : { look: styles.word, extra: 4 }) }]);
    from = end;
  }
  const rest = flowPieces(text.slice(from));
  // 词后面紧跟着的标点不落到行首
  if (rest[0] && groups.length > 0 && CLOSING.test(rest[0][0].text)) groups[groups.length - 1].push(...(rest.shift() ?? []));
  return [...groups, ...rest];
};

const styles = StyleSheet.create({
  flow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center' },
  group: { flexDirection: 'row', alignItems: 'center' },
  bold: { fontWeight: '600' },
  word: { paddingHorizontal: 2, borderRadius: 6, backgroundColor: ios.surface },
  target: { ...TARGET, marginHorizontal: 2, paddingHorizontal: 2, borderRadius: 8 },
});
