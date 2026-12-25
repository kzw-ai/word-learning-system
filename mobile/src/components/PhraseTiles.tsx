import { Fragment, type ReactNode } from 'react';
import { Platform, StyleSheet, View, type StyleProp, type TextStyle, type ViewStyle } from 'react-native';
import { cleanCollocation } from './CollocationText';
import Text from './Text';
import { GUTTER, ios, MAX_SCALE, useScale, useScreenClass, zhFont } from '@/theme';

/** 正在学的词：浅蓝底、一圈蓝边，和日历上「下次复习」那天同一个样子。字还是黑的：汉字染了色认得更慢 */
export const TARGET = { backgroundColor: ios.tintBg, borderColor: ios.tint, borderWidth: 2 } as const;
/** 答对、答错：揭晓以后题干空位里放的是正确的词，用 RIGHT；WRONG 只给选项 */
export const RIGHT = { backgroundColor: ios.greenBg, borderColor: ios.green, borderWidth: 2 } as const;
export const WRONG = { backgroundColor: ios.redBg, borderColor: ios.red, borderWidth: 2 } as const;

// large：搭配页一两条时，词块是主角；normal：练习题；small：一页有三四条搭配的列表。依次是平常、矮屏、高屏上的
const SIZES = { large: [52, 40, 62], normal: [40, 34, 40], small: [32, 26, 32] } as const;
const GAP = 6;
// 安卓的黑体字形在一行里偏下一点，大字看得出来：往上收回来才在块的正中
const LIFT = Platform.OS === 'android' ? -0.055 : 0;
const centered = (size: number) => ({ fontSize: size, lineHeight: Math.round(size * 1.3), transform: [{ translateY: size * LIFT }] });

const split = (text: string, target: string) => {
  const clean = cleanCollocation(text);
  // 少数搭配的原文里不含目标词，整条一块
  const parts = target && clean.includes(target) ? clean.split(target) : [clean];
  const tiles = parts.flatMap((part, i) => [...(i > 0 ? [{ text: target, target: true }] : []), ...(part.trim() ? [{ text: part.trim(), target: false }] : [])]);
  return { tiles, chars: tiles.reduce((n, tile) => n + Array.from(tile.text).length, 0) };
};

/** 一块：高 1.9 个字，两边各留半个字宽 */
const Tile = ({ size, look, children }: { size: number; look?: StyleProp<ViewStyle>; children?: ReactNode }) => (
  <View style={[styles.tile, { height: size * 1.9, paddingHorizontal: size * 0.5, borderRadius: size * 0.5 }, look]}>
    <Text style={[styles.text, centered(size)]} allowFontScaling={false} numberOfLines={1}>{children}</Text>
  </View>
);

export type Slot = { state: 'empty' } | { state: 'picked' | 'right'; word: string };

/**
 * 一条搭配拆成几块拼起来：目标词蓝圈，其余白块（「考试」「顺利」），放在浅灰画板里（同网页 PhraseTiles）。
 * slot：练习题，目标词的位置换成虚线空位、选中的词、答对的词；这时读屏器念的是带空位的（完整的搭配就是答案）。
 * beside：同一页的几条搭配，字都按其中最长的那条定，几块画板里的一样大。
 * room：有多宽可以用，默认是页面里一块左右留白 20 的画板
 */
export default function PhraseTiles({ text, target, slot, beside = [], size = 'normal', room }: {
  text: string;
  target: string;
  slot?: Slot;
  beside?: string[];
  size?: keyof typeof SIZES;
  room?: number;
}) {
  const { width, short, roomy } = useScreenClass();
  const scale = useScale(MAX_SCALE.hero);
  const { tiles } = split(text, target);
  const longest = [text, ...beside].map(item => split(item, target)).reduce((a, b) => (b.chars + b.tiles.length > a.chars + a.tiles.length ? b : a));
  // 长的按宽度缩小，不折行、不出界：每块两边合起来占一个字宽
  const fit = ((room ?? width - GUTTER * 4) - (longest.tiles.length - 1) * GAP) / (Math.max(longest.chars, 1) + longest.tiles.length);
  const font = Math.floor(Math.min(SIZES[size][short ? 1 : roomy ? 2 : 0] * scale, fit));
  const spoken = tiles.map(tile => (tile.target && slot?.state === 'empty' ? ' blank ' : tile.target && slot && slot.state !== 'empty' ? slot.word : tile.text)).join('');
  // 圈占的 2 从两边的留白里扣掉：有圈没圈一样宽
  const ringed = { paddingHorizontal: font * 0.5 - 2 };
  return (
    <View style={styles.row} accessible accessibilityLabel={spoken} accessibilityLanguage="zh-CN">
      {tiles.map((tile, i) => (
        <Fragment key={i}>
          {!tile.target ? <Tile size={font}>{tile.text}</Tile>
            : !slot ? <Tile size={font} look={[TARGET, ringed]}>{tile.text}</Tile>
              // 空位总是两个字宽：宽窄不漏出缺的是几个字
              : slot.state === 'empty' ? <View style={[styles.blank, { width: font * 2.9, height: font * 1.9, borderRadius: font * 0.5 }]} />
                // 填进去的词和空位至少一样宽：选一个字的词时后面的字不往回缩
                : <Tile size={font} look={[slot.state === 'right' ? RIGHT : TARGET, ringed, { minWidth: font * 2.9 }]}>{slot.word}</Tile>}
        </Fragment>
      ))}
    </View>
  );
}

/** 单独一个词块：辨析、列表里用。look 换成 null 是白块 */
export const WordChip = ({ children, size = 32, look = TARGET, style }: { children: string; size?: number; look?: StyleProp<ViewStyle>; style?: StyleProp<TextStyle> }) => {
  const scale = useScale(MAX_SCALE.hero);
  return (
    <View style={[styles.chip, look]} accessible accessibilityLabel={children} accessibilityLanguage="zh-CN">
      <Text style={[styles.text, centered(size * scale), style]} allowFontScaling={false} numberOfLines={1}>{children}</Text>
    </View>
  );
};

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: GAP },
  tile: { backgroundColor: ios.surface, alignItems: 'center', justifyContent: 'center' },
  text: { ...zhFont(500), color: ios.label, textAlign: 'center' },
  blank: { borderWidth: 2, borderStyle: 'dashed', borderColor: ios.blank },
  chip: { alignSelf: 'flex-start', backgroundColor: ios.surface, paddingHorizontal: 16, paddingVertical: 8, borderRadius: 20 },
});
