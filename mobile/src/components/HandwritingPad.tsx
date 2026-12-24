// 源文件：components/learning/HandwritingPad.tsx（网页版，canvas + PointerEvent）。
// RN 版：react-native-svg + PanResponder 手势采集，坐标仍按 240 见方记录（判分见 handwriting.ts）。
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { PanResponder, StyleSheet, useWindowDimensions, View, type LayoutChangeEvent } from 'react-native';
import Text from '@/components/Text';
import Svg, { Circle, Line, Path } from 'react-native-svg';
import type { Point, Stroke } from '@/lib/handwriting';
import { ios, textStyle } from '@/theme';

// 中性浅灰田字格（与笔顺动画统一，红色只留给答错状态）
const GRID = ios.grid;

const SIZE = 240;
const LINE_WIDTH = 9;

interface HandwritingPadProps {
  /** 已写下的笔画（父组件持有，CHECK 时拿去判分） */
  strokes: Stroke[];
  onChange: (strokes: Stroke[]) => void;
  disabled?: boolean;
  /** 答完后边框颜色：对 / 错 */
  result?: 'correct' | 'wrong' | null;
  /** 手指在手写格上 / 离开（用于外层 ScrollView 关滚动，避免 iOS 回弹抢手势） */
  onWritingChange?: (writing: boolean) => void;
}

const strokePath = (stroke: Stroke) =>
  stroke.map(([x, y], i) => `${i === 0 ? 'M' : 'L'}${x.toFixed(1)} ${y.toFixed(1)}`).join(' ');

export default function HandwritingPad({ strokes, onChange, disabled = false, result = null, onWritingChange }: HandwritingPadProps) {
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
      if (stroke && stroke.length > 0) onChange([...strokesRef.current, stroke]);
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

  const panResponder = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => !disabledRef.current,
      onMoveShouldSetPanResponder: () => !disabledRef.current,
      // iOS 的 ScrollView 默认回弹，竖向拖动会被它抢走、终止我们的手势（竖笔画丢失）。
      // 不让出手势；外层 ScrollView 也会在写字时 scrollEnabled=false 双保险。
      onPanResponderTerminationRequest: () => false,
      onPanResponderGrant: evt => {
        onWritingChangeRef.current?.(true);
        const { locationX, locationY } = evt.nativeEvent;
        // 同步写入 ref，不等 React 渲染提交，避免快写「点」笔画时 Release 读到 null 被吞笔
        const next: Stroke = [toPoint(locationX, locationY)];
        currentStrokeRef.current = next;
        setCurrentStroke(next);
      },
      onPanResponderMove: evt => {
        const { locationX, locationY } = evt.nativeEvent;
        const p = toPoint(locationX, locationY);
        const prev = currentStrokeRef.current;
        if (!prev) {
          currentStrokeRef.current = [p];
          setCurrentStroke([p]);
          return;
        }
        const last = prev[prev.length - 1];
        // 太近的点跳过，减少冗余坐标
        if (Math.hypot(p[0] - last[0], p[1] - last[1]) < 1.5) return;
        const next: Stroke = [...prev, p];
        currentStrokeRef.current = next;
        setCurrentStroke(next);
      },
      onPanResponderRelease: () => {
        onWritingChangeRef.current?.(false);
        finishStrokeRef.current(currentStrokeRef.current);
      },
      onPanResponderTerminate: () => {
        onWritingChangeRef.current?.(false);
        finishStrokeRef.current(currentStrokeRef.current);
      },
    })
  ).current;

  const { height } = useWindowDimensions();
  // 小屏（iPhone SE）上题目、手写格、工具按钮一屏刚好放下；高屏大一号，写着不挤
  const displaySize = height < 640 ? 200 : height >= 820 ? 280 : SIZE;
  const allStrokes = currentStroke ? [...strokes, currentStroke] : strokes;
  const borderColor = result === 'correct' ? ios.green : result === 'wrong' ? ios.red : 'transparent';

  return (
    <View
      style={[styles.pad, { width: displaySize, height: displaySize, borderColor }]}
      onLayout={onLayout}
      {...panResponder.panHandlers}
      accessibilityLabel="Handwriting area: write the missing character here"
    >
      <Svg width="100%" height="100%" viewBox={`0 0 ${SIZE} ${SIZE}`} pointerEvents="none">
        <Line x1={SIZE / 2} y1={0} x2={SIZE / 2} y2={SIZE} stroke={GRID} strokeWidth={1.5} strokeDasharray="6 6" />
        <Line x1={0} y1={SIZE / 2} x2={SIZE} y2={SIZE / 2} stroke={GRID} strokeWidth={1.5} strokeDasharray="6 6" />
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
}

/** 答完以后把学习者写的字缩小显示（和手写格同一套坐标），和标准写法并排对照 */
export function HandwritingThumb({ strokes, size, result }: { strokes: Stroke[]; size: number; result: 'correct' | 'wrong' }) {
  const borderColor = result === 'correct' ? ios.green : ios.red;
  return (
    // 边框/背景放在外层 View 上（style 放 <Svg> 上在 iOS 会导致尺寸为 0，缩略图一片空白）
    <View style={[styles.thumb, { width: size, height: size, borderColor }]}>
      <Svg width={size} height={size} viewBox={`0 0 ${SIZE} ${SIZE}`}>
        <Line x1={SIZE / 2} y1={0} x2={SIZE / 2} y2={SIZE} stroke={GRID} strokeWidth={2} strokeDasharray="8 8" />
        <Line x1={0} y1={SIZE / 2} x2={SIZE} y2={SIZE / 2} stroke={GRID} strokeWidth={2} strokeDasharray="8 8" />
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
  pad: {
    borderRadius: 20,
    borderWidth: 2,
    backgroundColor: ios.surface,
    alignSelf: 'center',
    justifyContent: 'center',
    alignItems: 'center',
  },
  placeholder: {
    position: 'absolute',
    ...textStyle.note,
    color: ios.secondary,
    backgroundColor: ios.surface,
    paddingHorizontal: 8,
    paddingVertical: 4,
  },
  thumb: {
    borderRadius: 12,
    borderWidth: 2,
    backgroundColor: ios.surface,
    overflow: 'hidden',
  },
});
