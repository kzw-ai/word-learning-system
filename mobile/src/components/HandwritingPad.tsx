// 源文件：components/learning/HandwritingPad.tsx（网页版，canvas + PointerEvent）。
// RN 版：react-native-svg + 原生手势采集，坐标仍按 240 见方记录（判分见 handwriting.ts）。
import React, { useCallback, useEffect, useImperativeHandle, useRef, useState, type ComponentRef, type Ref } from 'react';
import { ActivityIndicator, StyleSheet, View, type LayoutChangeEvent } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Text from '@/components/Text';
import Svg, { Circle, G, Line, Path } from 'react-native-svg';
import { useCarriedTap } from '@/lib/exercise/carriedTap';
import { IN_PAD } from '@/lib/exercise/glyph';
import type { Point, Stroke } from '@/lib/handwriting';
import { GUTTER, ios, radius, textStyle, useScreenClass } from '@/theme';

// 笔画坐标的范围：不管格子显示多大，都按 240 见方记录
const SIZE = 240;
const LINE_WIDTH = 9;
/** 手指点一下会滑开一点点，在这个范围里算点了一下，不算写了一笔（只用来认连点的第二下） */
const DOT = 12;
// 田字格虚线两头各留一截，不碰到边（同笔顺动画、WordTiles）
const EDGE = 22;
// 垫着描的字：同字页上别的部件的浅灰
const TRACE = '#d5dbec';

const Grid = ({ width }: { width: number }) => (
  <>
    <Line x1={EDGE} y1={SIZE / 2} x2={SIZE - EDGE} y2={SIZE / 2} stroke={ios.grid} strokeWidth={width} strokeDasharray="7 7" />
    <Line x1={SIZE / 2} y1={EDGE} x2={SIZE / 2} y2={SIZE - EDGE} stroke={ios.grid} strokeWidth={width} strokeDasharray="7 7" />
  </>
);

export interface PenHandle {
  /** 正在写的这一笔不要了（写着的时候点了撤销、清空）。没有正在写的返回 false */
  discard: () => boolean;
}

/**
 * 等在这之前写的笔画都记下。手势的事件是一条条单独排队的，和按钮的点按不在一处：手机忙的时候写完最后一笔马上点 Check，
 * 先处理到的是 Check，「抬笔」还排在后面。排到队尾再看，前面的就都到了
 */
export const penSettled = () => new Promise<void>(resolve => { setTimeout(resolve, 0); });

interface HandwritingPadProps {
  /** 已写下的笔画（父组件持有，CHECK 时拿去判分） */
  strokes: Stroke[];
  /** 写完一笔，接在当时最新的笔画后面：手机忙的时候两笔排在一起处理，照画出来的那份改会丢 */
  onChange: (update: (strokes: Stroke[]) => Stroke[]) => void;
  /** 只管样子：空格子上还写不写「Write here」 */
  disabled?: boolean;
  /** 现在还收不收新的一笔，落笔的那一刻问（不等画出来） */
  accepts: () => boolean;
  /** 手指在手写格上 / 离开（用于外层 ScrollView 关滚动，避免 iOS 回弹抢手势） */
  onWritingChange?: (writing: boolean) => void;
  ref?: Ref<PenHandle>;
  /** 手写格自己，读屏焦点移过去用 */
  area?: Ref<ComponentRef<typeof View>>;
  /** 照着描：垫在格子里的浅灰的字（hanzi-writer 的笔画轮廓）。空的：还没取到，转圈 */
  trace?: string[] | null;
  /** 矮屏上小按钮排在格子右边：格子定死大小，给它们留出宽度 */
  beside?: boolean;
}

const strokePath = (stroke: Stroke) =>
  stroke.map(([x, y], i) => `${i === 0 ? 'M' : 'L'}${x.toFixed(1)} ${y.toFixed(1)}`).join(' ');

export default function HandwritingPad({ strokes, onChange, disabled = false, accepts, onWritingChange, ref, area, trace, beside = false }: HandwritingPadProps) {
  const [currentStroke, setCurrentStroke] = useState<Stroke | null>(null);
  const currentStrokeRef = useRef<Stroke | null>(null);
  const acceptsRef = useRef(accepts);
  acceptsRef.current = accepts;
  const sizeRef = useRef(SIZE);
  const carried = useCarriedTap();
  const carriedRef = useRef(carried);
  carriedRef.current = carried;
  const suspectRef = useRef(false);
  const onWritingChangeRef = useRef(onWritingChange);
  onWritingChangeRef.current = onWritingChange;

  const onLayout = useCallback((e: LayoutChangeEvent) => {
    sizeRef.current = e.nativeEvent.layout.width || SIZE;
  }, []);

  const toPoint = useCallback((x: number, y: number): Point => {
    // locationX/Y 是 dp（相对手写格 View）。Svg 加了 pointerEvents="none"，
    // 触摸不会落到格线/笔画上，locationX/Y 一定相对手写格 View，按实际宽度缩放到 240 逻辑坐标。
    return [(x / sizeRef.current) * SIZE, (y / sizeRef.current) * SIZE];
  }, []);

  const finishStroke = useCallback(
    (stroke: Stroke | null) => {
      currentStrokeRef.current = null;
      // 点「Write it instead」换上手写格，同一处连点的第二下：留下的只是一个墨点，不算一笔。接着写开了的照算
      const dot = suspectRef.current && stroke?.every(([x, y]) => Math.hypot(x - stroke[0][0], y - stroke[0][1]) < DOT);
      suspectRef.current = false;
      if (stroke && stroke.length > 0 && !dot) onChange(strokes => [...strokes, stroke]);
      setCurrentStroke(null);
    },
    [onChange]
  );
  const finishStrokeRef = useRef(finishStroke);
  finishStrokeRef.current = finishStroke;

  useImperativeHandle(ref, () => ({
    discard: () => {
      const writing = currentStrokeRef.current !== null;
      currentStrokeRef.current = null;
      setCurrentStroke(null);
      return writing;
    },
  }), []);

  // 卸载时确保恢复外层 ScrollView 滚动，避免手指未松开就切换模式导致页面锁死；写到一半的不留给下一道题
  useEffect(() => {
    return () => {
      currentStrokeRef.current = null;
      onWritingChangeRef.current?.(false);
    };
  }, []);

  // 一笔的开始、经过、结束
  const pen = useRef({
    down: (x: number, y: number) => {
      onWritingChangeRef.current?.(true);
      // 同步写入 ref，不等 React 渲染提交，避免快写「点」笔画时抬手读到 null 被吞笔
      const next: Stroke = [toPoint(x, y)];
      currentStrokeRef.current = next;
      setCurrentStroke(next);
    },
    move: (x: number, y: number) => {
      const prev = currentStrokeRef.current;
      if (!prev) return;
      const p = toPoint(x, y);
      const last = prev[prev.length - 1];
      // 太近的点跳过，减少冗余坐标
      if (Math.hypot(p[0] - last[0], p[1] - last[1]) < 1.5) return;
      const next: Stroke = [...prev, p];
      currentStrokeRef.current = next;
      setCurrentStroke(next);
    },
    up: (lifted: boolean) => {
      onWritingChangeRef.current?.(false);
      const stroke = currentStrokeRef.current?.slice() ?? null;
      // 切到别的 App 时，iOS 打断之前会先报一两个很远的位置：去掉末尾落在格子外面的，不拉出一条斜线
      if (stroke && !lifted) while (stroke.length > 1 && stroke[stroke.length - 1].some(at => at < 0 || at > SIZE)) stroke.pop();
      finishStrokeRef.current(stroke);
    },
  }).current;

  // 用原生手势，不用 PanResponder：那个要等 JS 回应才拦得住滚动，等不及时（安卓小屏上页面高出屏幕一点点，或者手机正忙）
  // 手指一动就被 ScrollView 抢走，笔画只剩开头一截，写对也判错。原生手势手指一碰到手写格就归它，手机忙时经过的点也一个不少
  const writing = useRef(
    Gesture.Pan()
      .minDistance(0)
      .maxPointers(1)
      .shouldCancelWhenOutside(false)
      .runOnJS(true)
      .onBegin(({ x, y, absoluteX, absoluteY }) => {
        if (!acceptsRef.current()) return;
        suspectRef.current = carriedRef.current({ x: absoluteX, y: absoluteY });
        pen.down(x, y);
      })
      .onUpdate(({ x, y }) => pen.move(x, y))
      .onFinalize(({ x, y }, lifted) => {
        // 写得很快的短笔中间只来得及报一两个点：正常抬手时补上抬手的位置。被系统打断的不补，那时的位置不是写到的地方
        if (lifted) pen.move(x, y);
        pen.up(lifted);
      })
  ).current;

  // 高屏上大一号；矮屏上题干和按钮占掉以后有多高就多高，写得下一个字为止；不宽过画板里面（页面、画板左右各留 20）
  const { width, narrow, roomy } = useScreenClass();
  const smallest = narrow ? 180 : 196;
  const largest = Math.min(roomy ? 306 : 272, width - GUTTER * 4);
  const allStrokes = currentStroke ? [...strokes, currentStroke] : strokes;

  const pad = (
    <View
      ref={area}
      style={styles.pad}
      onLayout={onLayout}
      collapsable={false}
      accessible
      // 读屏开着时划动是换焦点，写不了字：告诉学习者可以改成打字
      accessibilityLabel={`Handwriting area: ${trace ? 'trace the character' : 'write the missing character here'}, or use “Type instead” ${beside ? 'next to it' : 'below'}`}
    >
      <Svg width="100%" height="100%" viewBox={`0 0 ${SIZE} ${SIZE}`} pointerEvents="none">
        <Grid width={1.8} />
        {trace && trace.length > 0 && <G transform={IN_PAD}>{trace.map((path, i) => <Path key={i} d={path} fill={TRACE} />)}</G>}
        {allStrokes.map((stroke, i) =>
          stroke.length === 1 ? (
            <Circle key={i} cx={stroke[0][0]} cy={stroke[0][1]} r={4.5} fill={ios.label} />
          ) : (
            <Path
              key={i}
              d={strokePath(stroke)}
              stroke={ios.label}
              strokeWidth={LINE_WIDTH}
              fill="none"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          )
        )}
      </Svg>
      {/* 放在格线上面、带底色：虚线不从字中间穿过 */}
      {allStrokes.length === 0 && !disabled && !trace && (
        <Text style={styles.placeholder} pointerEvents="none">
          Write here
        </Text>
      )}
      {trace?.length === 0 && <View style={styles.waiting}><ActivityIndicator color={ios.secondary} /></View>}
    </View>
  );
  return (
    <View style={beside ? { width: smallest, height: smallest } : [styles.room, { height: smallest, maxHeight: largest }]}>
      <GestureDetector gesture={writing}>{pad}</GestureDetector>
    </View>
  );
}

/** 答完以后把学习者写的字缩小显示（和手写格同一套坐标、同样的田字格），和标准写法并排对照 */
export function HandwritingThumb({ strokes, size, result }: { strokes: Stroke[]; size: number; result: 'correct' | 'wrong' }) {
  const borderColor = result === 'correct' ? ios.green : ios.red;
  return (
    // 边框/背景放在外层 View 上（style 放 <Svg> 上在 iOS 会导致尺寸为 0，缩略图一片空白）
    <View style={[styles.thumb, { width: size, height: size, borderColor }]} accessible accessibilityRole="image" accessibilityLabel="Your writing">
      <Svg width={size - 4} height={size - 4} viewBox={`0 0 ${SIZE} ${SIZE}`}>
        <Grid width={2} />
        {strokes.map((stroke, i) =>
          stroke.length === 1 ? (
            <Circle key={i} cx={stroke[0][0]} cy={stroke[0][1]} r={4.5} fill={ios.label} />
          ) : (
            <Path
              key={i}
              d={strokePath(stroke)}
              stroke={ios.label}
              strokeWidth={9}
              fill="none"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          )
        )}
      </Svg>
    </View>
  );
}

const styles = StyleSheet.create({
  // 从最小的高度长起，画板剩多少就长多少；里面的格子总是正方形
  room: { flexGrow: 1, alignSelf: 'stretch', alignItems: 'center' },
  pad: {
    height: '100%',
    aspectRatio: 1,
    borderRadius: radius.tile,
    backgroundColor: ios.surface,
    overflow: 'hidden',
    justifyContent: 'center',
    alignItems: 'center',
  },
  placeholder: {
    position: 'absolute',
    ...textStyle.body,
    color: ios.secondary,
    backgroundColor: ios.surface,
    paddingHorizontal: 10,
    paddingVertical: 4,
  },
  waiting: { ...StyleSheet.absoluteFill, alignItems: 'center', justifyContent: 'center', pointerEvents: 'none' },
  thumb: {
    borderRadius: radius.tile,
    borderWidth: 2,
    backgroundColor: ios.surface,
    overflow: 'hidden',
  },
});
