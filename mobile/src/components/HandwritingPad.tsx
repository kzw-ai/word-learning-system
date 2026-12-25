// 源文件：components/learning/HandwritingPad.tsx（网页版，canvas + PointerEvent）。
// RN 版：react-native-svg + PanResponder 手势采集，坐标仍按 240 见方记录（判分见 handwriting.ts）。
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { PanResponder, Platform, StyleSheet, View, type LayoutChangeEvent } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Text from '@/components/Text';
import Svg, { Circle, Line, Path } from 'react-native-svg';
import type { Point, Stroke } from '@/lib/handwriting';
import { GUTTER, ios, radius, textStyle, useScreenClass } from '@/theme';

// 笔画坐标的范围：不管格子显示多大，都按 240 见方记录
const SIZE = 240;
const LINE_WIDTH = 9;
// 田字格虚线两头各留一截，不碰到边（同笔顺动画、WordTiles）
const EDGE = 22;

const Grid = ({ width }: { width: number }) => (
  <>
    <Line x1={EDGE} y1={SIZE / 2} x2={SIZE - EDGE} y2={SIZE / 2} stroke={ios.grid} strokeWidth={width} strokeDasharray="7 7" />
    <Line x1={SIZE / 2} y1={EDGE} x2={SIZE / 2} y2={SIZE - EDGE} stroke={ios.grid} strokeWidth={width} strokeDasharray="7 7" />
  </>
);

interface HandwritingPadProps {
  /** 已写下的笔画（父组件持有，CHECK 时拿去判分） */
  strokes: Stroke[];
  onChange: (strokes: Stroke[]) => void;
  disabled?: boolean;
  /** 手指在手写格上 / 离开（用于外层 ScrollView 关滚动，避免 iOS 回弹抢手势） */
  onWritingChange?: (writing: boolean) => void;
}

const strokePath = (stroke: Stroke) =>
  stroke.map(([x, y], i) => `${i === 0 ? 'M' : 'L'}${x.toFixed(1)} ${y.toFixed(1)}`).join(' ');

export default function HandwritingPad({ strokes, onChange, disabled = false, onWritingChange }: HandwritingPadProps) {
  const [currentStroke, setCurrentStroke] = useState<Stroke | null>(null);
  const strokesRef = useRef(strokes);
  strokesRef.current = strokes;
  const currentStrokeRef = useRef<Stroke | null>(null);
  const disabledRef = useRef(disabled);
  disabledRef.current = disabled;
  const sizeRef = useRef(SIZE);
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
      if (stroke && stroke.length > 0) {
        // 当场记下，不等画出来：手机忙的时候两笔排在一起处理，下一笔要接在这一笔后面，不然这一笔就丢了
        strokesRef.current = [...strokesRef.current, stroke];
        onChange(strokesRef.current);
      }
      setCurrentStroke(null);
    },
    [onChange]
  );
  const finishStrokeRef = useRef(finishStroke);
  finishStrokeRef.current = finishStroke;

  // 卸载时确保恢复外层 ScrollView 滚动，避免手指未松开就切换模式导致页面锁死
  useEffect(() => {
    return () => {
      onWritingChangeRef.current?.(false);
    };
  }, []);

  // 一笔的开始、经过、结束，两个平台共用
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
    up: () => {
      onWritingChangeRef.current?.(false);
      finishStrokeRef.current(currentStrokeRef.current);
    },
  }).current;

  const panResponder = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => !disabledRef.current,
      onMoveShouldSetPanResponder: () => !disabledRef.current,
      // iOS 的 ScrollView 默认回弹，竖向拖动会被它抢走、终止我们的手势（竖笔画丢失）。
      // 不让出手势；外层 ScrollView 也会在写字时 scrollEnabled=false 双保险。
      onPanResponderTerminationRequest: () => false,
      onPanResponderGrant: ({ nativeEvent }) => pen.down(nativeEvent.locationX, nativeEvent.locationY),
      onPanResponderMove: ({ nativeEvent }) => pen.move(nativeEvent.locationX, nativeEvent.locationY),
      onPanResponderRelease: pen.up,
      onPanResponderTerminate: pen.up,
    })
  ).current;

  // 安卓：上面那套要等 JS 回应才拦得住滚动，页面高出屏幕一点点（小屏加两行的句子）时，手指一动就被 ScrollView 抢走，
  // 笔画只剩开头一截，写对也判错。改用原生手势，手指一碰到手写格就归它
  const androidPan = useRef(
    Gesture.Pan()
      .minDistance(0)
      .maxPointers(1)
      .shouldCancelWhenOutside(false)
      .runOnJS(true)
      .onBegin(({ x, y }) => {
        if (!disabledRef.current) pen.down(x, y);
      })
      .onUpdate(({ x, y }) => pen.move(x, y))
      .onFinalize(pen.up)
  ).current;

  // 高屏上大一号；矮屏上题干和按钮占掉以后有多高就多高，写得下一个字为止；不宽过画板里面（页面、画板左右各留 20）
  const { width, narrow, roomy } = useScreenClass();
  const smallest = narrow ? 180 : 196;
  const largest = Math.min(roomy ? 306 : 272, width - GUTTER * 4);
  const allStrokes = currentStroke ? [...strokes, currentStroke] : strokes;

  const pad = (
    <View
      style={styles.pad}
      onLayout={onLayout}
      {...(Platform.OS === 'android' ? null : panResponder.panHandlers)}
      collapsable={false}
      accessible
      // 读屏开着时划动是换焦点，写不了字：告诉学习者可以改成打字
      accessibilityLabel="Handwriting area: write the missing character here, or use “Type instead” below"
    >
      <Svg width="100%" height="100%" viewBox={`0 0 ${SIZE} ${SIZE}`} pointerEvents="none">
        <Grid width={1.8} />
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
      {allStrokes.length === 0 && !disabled && (
        <Text style={styles.placeholder} pointerEvents="none">
          Write here
        </Text>
      )}
    </View>
  );
  return (
    <View style={[styles.room, { height: smallest, maxHeight: largest }]}>
      {Platform.OS === 'android' ? <GestureDetector gesture={androidPan}>{pad}</GestureDetector> : pad}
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
  thumb: {
    borderRadius: radius.tile,
    borderWidth: 2,
    backgroundColor: ios.surface,
    overflow: 'hidden',
  },
});
