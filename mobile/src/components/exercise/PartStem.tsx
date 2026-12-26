import { useEffect, useMemo, useState } from 'react';
import { AccessibilityInfo, ActivityIndicator, Animated, Easing, StyleSheet, View, type ColorValue } from 'react-native';
import Svg, { ClipPath, Defs, G, Path, Rect } from 'react-native-svg';
import Text from '@/components/Text';
import { useShake } from '@/components/exercise/useShake';
import { curly } from '@/lib/definition';
import { bundledStrokes } from '@/lib/exercise/bundledStrokes';
import { cellSize, glyphView, IN_TILE, intoBox, slotRect, UPRIGHT } from '@/lib/exercise/glyph';
import { partCharacters } from '@/lib/exercise/kinds';
import type { CharacterData, Point } from '@/lib/handwriting';
import { loadCharacterData } from '@/lib/strokeData';
import type { PartOption, PartPuzzle } from '@/lib/types';
import { GUTTER, hanzi, ios, textStyle, tidyText, useScreenClass } from '@/theme';

const AnimatedPath = Animated.createAnimatedComponent(Path);

/** 一笔写多久、隔多久写下一笔（毫秒） */
const STROKE_MS = 340;
const STEP_MS = 300;
/** 选中的部件先淡淡地放进空位。用淡下来的实色，不用透明度：几笔交叠的地方不会更深 */
const FAINT = '#7d85a3';

export type StrokeData = Record<string, CharacterData>;
export type PartData = { data: StrokeData | null; failed: boolean };

/** 这几个字的笔画，都取到了才有；failed：有取不到的。打包了的当场就有，不闪一下 */
const useCharacterData = (characters: string[]): PartData => {
  const key = Array.from(new Set(characters)).join('');
  const bundled = useMemo(() => bundledStrokes(Array.from(key)), [key]);
  const [state, setState] = useState<{ key: string } & PartData>({ key: '', data: null, failed: false });
  useEffect(() => {
    if (!key || bundled) return;
    let cancelled = false;
    const all = Array.from(key);
    Promise.all(all.map(loadCharacterData)).then(
      list => { if (!cancelled) setState({ key, data: Object.fromEntries(all.map((char, i) => [char, list[i]])), failed: false }); },
      () => { if (!cancelled) setState({ key, data: null, failed: true }); });
    return () => { cancelled = true; };
  }, [key, bundled]);
  if (bundled) return { data: bundled, failed: false };
  return state.key === key ? { data: state.data, failed: state.failed } : { data: null, failed: false };
};

/** 没打包的笔画最多等多久，从这道题出来算：对着空格子等太久 */
const STROKES_WAIT_MS = 6000;

/** 要画的几个字（空数组：不用画）的笔画。failed：取不到，或者等太久了 */
export const useStrokes = (characters: string[]): PartData => {
  const key = characters.join('');
  const { data, failed } = useCharacterData(Array.from(key));
  const waiting = key !== '' && !data && !failed;
  // 记是哪一题等太久了：换成另一道补部件时重新等
  const [late, setLate] = useState('');
  useEffect(() => {
    if (!waiting) return;
    const timer = setTimeout(() => setLate(key), STROKES_WAIT_MS);
    return () => {
      clearTimeout(timer);
      setLate('');
    };
  }, [waiting, key]);
  return { data: key ? data : null, failed: failed || (waiting && late === key) };
};
/** 补部件的题要画的几个字。没到之前看不见部件，不能让人选、让人交 */
export const usePartData = (puzzle: PartPuzzle | undefined): PartData => useStrokes(puzzle ? partCharacters(puzzle) : []);

const Strokes = ({ data, strokes, color }: { data: CharacterData; strokes: number[]; color: ColorValue }) => (
  <>{strokes.map(i => <Path key={i} d={data.strokes[i]} fill={color} />)}</>
);

const toLine = (points: Point[]) => points.map(([x, y], i) => `${i ? 'L' : 'M'}${x} ${y}`).join(' ');
const lengthOf = (points: Point[]) => points.reduce((sum, [x, y], i) => (i ? sum + Math.hypot(x - points[i - 1][0], y - points[i - 1][1]) : 0), 0) || 1;

/** 补对的那几笔沿着中线写出来：粗线顺着中线走，只露出这一笔轮廓里面的部分；写完换成完整的轮廓，边角不缺（同笔顺动画） */
function Written({ data, strokes }: { data: CharacterData; strokes: number[] }) {
  const [progress] = useState(() => strokes.map(() => new Animated.Value(0)));
  useEffect(() => {
    let gone = false;
    let writing: Animated.CompositeAnimation | null = null;
    void AccessibilityInfo.isReduceMotionEnabled().catch(() => false).then(still => {
      if (gone) return;
      if (still) {
        progress.forEach(value => value.setValue(1));
        return;
      }
      writing = Animated.parallel(progress.map((value, i) =>
        Animated.timing(value, { toValue: 1, duration: STROKE_MS, delay: 120 + i * STEP_MS, easing: Easing.linear, useNativeDriver: false })));
      writing.start();
    });
    return () => {
      gone = true;
      writing?.stop();
    };
  }, [progress]);
  return (
    <>
      <Defs>{strokes.map((index, i) => <ClipPath key={index} id={`written-${i}`}><Path d={data.strokes[index]} /></ClipPath>)}</Defs>
      {strokes.map((index, i) => {
        const length = lengthOf(data.medians[index]);
        const value = progress[i];
        return (
          <G key={index}>
            <AnimatedPath
              d={toLine(data.medians[index])} clipPath={`url(#written-${i})`} fill="none" stroke={ios.label} strokeWidth={140} strokeLinecap="round" strokeLinejoin="round"
              strokeDasharray={[length, length]} strokeDashoffset={value.interpolate({ inputRange: [0, 1], outputRange: [length, 0] })}
              // 还没写到时，圆头会在起点留一个点
              opacity={value.interpolate({ inputRange: [0, 0.001, 1], outputRange: [0, 1, 1] })}
            />
            <AnimatedPath d={data.strokes[index]} fill={ios.label} opacity={value.interpolate({ inputRange: [0, 0.97, 1], outputRange: [0, 0, 1] })} />
          </G>
        );
      })}
    </>
  );
}

/** 空着的框同填字题的空位：蓝的虚线框，浅蓝底。每种一个 key：安卓上同一个框从虚线改成实线，画出来还是虚线 */
const SLOT = {
  empty: { fill: ios.tintBg, stroke: ios.tint, strokeWidth: 12, strokeDasharray: '34 26' },
  picked: { fill: ios.tintBg, stroke: ios.tint, strokeWidth: 14 },
  right: { fill: ios.greenBg, stroke: ios.green, strokeWidth: 14 },
};

const every = (data: CharacterData) => data.strokes.map((_, i) => i);

/** 一格白色田字格，里面的东西由 children 画（笔画坐标） */
const Tile = ({ size, children }: { size: number; children?: React.ReactNode }) => (
  <View style={[styles.tile, { width: size, height: size, borderRadius: size * 0.14 }]}>
    <Svg width={size} height={size} viewBox="0 0 1024 1024">
      <Path d="M512 92V932M92 512H932" fill="none" stroke={ios.grid} strokeWidth={10} strokeDasharray="30 30" />
      <G transform={IN_TILE}>{children}</G>
    </Svg>
  </View>
);

/** 词里别的字：也用笔画画，和旁边那个一个样子；笔画没取到时用楷体字 */
function Whole({ character, size }: { character: string; size: number }) {
  const { data } = useCharacterData([character]);
  return (
    <View>
      <Tile size={size}>{data && <Strokes data={data[character]} strokes={every(data[character])} color={ios.label} />}</Tile>
      {!data && <View style={styles.over}><Text style={[hanzi, { fontSize: size * 0.8, lineHeight: size }]} allowFontScaling={false}>{character}</Text></View>}
    </View>
  );
}

/**
 * 补部件的题干（同网页 PartStem）：整个词一字一格，缺的那一块留一个框。选中的部件先淡淡地放进去看看像不像；揭晓以后填的总是对的那块，
 * 答对时按笔顺写进去。下面是拼音和英文：考的是字形，读音和意思直接给。
 * 叠字词（爸爸）两个字缺同一块，一起补上：只缺一个的话，旁边那个就是答案。格子不跟系统字号变，下面的字变
 */
export default function PartStem({ word, pinyin, meaning, puzzle, data, picked, revealed, animate, missed }: {
  word: string;
  pinyin: string;
  meaning: string;
  puzzle: PartPuzzle;
  /** 笔画数据（usePartData），没取到时格子里转圈 */
  data: StrokeData | null;
  picked?: PartOption;
  revealed: boolean;
  /** 刚答对：那几笔写出来，不是直接出现 */
  animate: boolean;
  /** 选错过：错的那一下晃一晃 */
  missed: boolean;
}) {
  const { short, narrow, width } = useScreenClass();
  const shake = useShake(missed);
  const characters = Array.from(word);
  const size = cellSize(characters.length, width - GUTTER * 4, { short, narrow });
  const target = data?.[puzzle.char];
  const rest = target ? every(target).filter(i => !puzzle.strokes.includes(i)) : [];
  const slot = revealed ? 'right' : picked ? 'picked' : 'empty';
  const missing = `One part of the character ${puzzle.char} is missing${characters.length > 1 ? ` in the word ${word}` : ''}.`;
  return (
    <View style={styles.stem}>
      <View accessible accessibilityLabel={target ? missing : `Loading the parts… ${missing}`}>
        <Animated.View style={[styles.word, shake]}>
          {characters.map((character, i) => (character !== puzzle.char ? <Whole key={i} character={character} size={size} /> : (
            <View key={i}>
              <Tile size={size}>
                {target && data && (
                  <>
                    <Rect key={slot} {...slotRect(puzzle.box)} rx={64} {...SLOT[slot]} />
                    {picked && !revealed && <G transform={intoBox(picked.box, puzzle.box)}><Strokes data={data[picked.char]} strokes={picked.strokes} color={FAINT} /></G>}
                    <Strokes data={target} strokes={rest} color={ios.label} />
                    {revealed && (animate ? <Written data={target} strokes={puzzle.strokes} /> : <Strokes data={target} strokes={puzzle.strokes} color={ios.label} />)}
                  </>
                )}
              </Tile>
              {!target && <View style={styles.over}><ActivityIndicator color={ios.secondary} /></View>}
            </View>
          )))}
        </Animated.View>
      </View>
      <Text style={[styles.pinyin, short && styles.pinyinShort]}>{pinyin}</Text>
      <Text style={styles.meaning} {...tidyText}>{curly(meaning)}</Text>
    </View>
  );
}

/** 单独一个部件。side：四个选项一样大的方格（glyphSide），height 是格子的边长；不给就只有它自己那么宽，夹在一行字里用 */
export function PartGlyph({ option: { char, strokes, box }, data, side, height, color = ios.label }: { option: PartOption; data: StrokeData; side?: number; height: number; color?: ColorValue }) {
  const [left, bottom, right, top] = box;
  const width = side ? height : Math.min(height * 1.4, (height * (right - left)) / (top - bottom));
  return (
    <Svg width={width} height={height} viewBox={glyphView(box, side)} accessible={false}>
      <G transform={UPRIGHT}><Strokes data={data[char]} strokes={strokes} color={color} /></G>
    </Svg>
  );
}

const styles = StyleSheet.create({
  stem: { alignItems: 'center' },
  word: { flexDirection: 'row', justifyContent: 'center', gap: 8 },
  tile: { backgroundColor: ios.surface, overflow: 'hidden' },
  over: { ...StyleSheet.absoluteFill, alignItems: 'center', justifyContent: 'center' },
  pinyin: { ...textStyle.headline, lineHeight: 28, letterSpacing: 0, fontWeight: '600', color: ios.pinyin, textAlign: 'center', marginTop: 12 },
  pinyinShort: { marginTop: 8 },
  meaning: { ...textStyle.body, lineHeight: 24, textAlign: 'center', marginTop: 2 },
});
