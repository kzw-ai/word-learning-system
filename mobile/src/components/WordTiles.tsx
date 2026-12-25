import type { ComponentRef, Ref } from 'react';
import { StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import Svg, { Line } from 'react-native-svg';
import Text from './Text';
import { GUTTER, hanzi, ios, useScreenClass } from '@/theme';

const DASH = { stroke: ios.grid, strokeWidth: 1.5, strokeDasharray: '4 3' };

/** 三个字以内排一行；四个字也排一行；五个字以上排成两行（一行太小） */
const columnsOf = (count: number) => (count <= 4 ? count : Math.ceil(count / 2));

/**
 * 正在学的词：一个字一格白色田字格，楷体大字，黑字（同网页 WordTiles）。全站凡是「这个词」当主角的地方都用它
 * （词页、首页、自评、小结），放在深蓝画板（Panel tone="brand"）上，学习者一眼认得出是哪个词。
 * max：一格最大多少。room：有多宽可以用，默认是页面里一块左右留白 20 的画板；放在窄处（小结左边）时自己传。
 * 格子按宽度缩小，不出界。已经占满宽度，不再跟着系统字号变大。读屏器念整个词
 */
export default function WordTiles({ word, max = 148, room, style, ref }: { word: string; max?: number; room?: number; style?: StyleProp<ViewStyle>; ref?: Ref<ComponentRef<typeof View>> }) {
  const { width } = useScreenClass();
  const characters = Array.from(word);
  const columns = columnsOf(characters.length);
  const gap = max > 90 ? 8 : 5;
  const size = Math.floor(Math.min(max, ((room ?? width - GUTTER * 4) - (columns - 1) * gap) / columns));
  const font = Math.round(size * 0.8);
  const cell = { width: size, height: size, borderRadius: size * 0.14 };
  return (
    <View
      ref={ref}
      style={[styles.word, { gap, maxWidth: columns * size + (columns - 1) * gap + 1 }, style]}
      accessible
      accessibilityLabel={word}
      accessibilityLanguage="zh-CN"
    >
      {characters.map((character, i) => (
        <View key={i} style={[styles.cell, cell]}>
          {/* 虚线用 SVG 画：只有一条边的虚线边框在 iOS 上画不出来 */}
          <Svg width={size} height={size} style={styles.grid} accessible={false}>
            <Line x1={size / 2} y1={size * 0.09} x2={size / 2} y2={size * 0.91} {...DASH} />
            <Line x1={size * 0.09} y1={size / 2} x2={size * 0.91} y2={size / 2} {...DASH} />
          </Svg>
          <Text style={[styles.character, { fontSize: font, lineHeight: size }]} allowFontScaling={false}>{character}</Text>
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  word: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center' },
  cell: { backgroundColor: ios.surface, alignItems: 'center', justifyContent: 'center' },
  grid: { position: 'absolute', left: 0, top: 0 },
  character: { ...hanzi, textAlign: 'center' },
});
