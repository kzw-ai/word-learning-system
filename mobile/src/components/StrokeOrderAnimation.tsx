// 用 react-native-svg 的 Mask 复刻 hanzi-writer 的笔顺动画：
// 底层画完整字形轮廓（strokes 实心填充），遮罩层按笔顺逐笔画出中线（medians 连线成粗线，
// strokeDashoffset 动画从全长到 0），字形轮廓只在已画出的中线覆盖区域可见 → 逐笔显露。
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, Animated, Pressable, StyleSheet, View } from 'react-native';
import Text from '@/components/Text';
import Svg, { ClipPath, Defs, G, Line, Path } from 'react-native-svg';
import Icon from './Icon';
import { loadCharacterData } from '@/lib/strokeData';
import type { CharacterData, Point } from '@/lib/handwriting';
import { hanzi, ios, radius } from '@/theme';
import { useNoteUserActivity } from '@/context/LearningSessionContext';

const AnimatedPath = Animated.createAnimatedComponent(Path);
const COORD = 1024;
// hanzi-writer-data 的 medians 和 strokes 都是 y 轴朝上（基线 900），SVG 是 y 轴朝下。
// 不要单独翻转 medians，而是把两者放进同一个 transform 里统一翻转。
// 四周留一点白，和网页（hanzi-writer 的 padding 10 / 240）一样大
const PAD = (COORD * 10) / 240;
const FIT = 1 - (2 * PAD) / COORD;
const FLIP = `translate(${PAD}, ${PAD + 900 * FIT}) scale(${FIT}, ${-FIT})`;
// 中线宽度：遮罩可见区域的粗细（够宽才能遮住字形轮廓的笔划）
const STROKE_WIDTH = 130;
// 一笔接一笔地写：长笔画多花一点时间（同网页的 hanzi-writer，略慢），两笔之间停一下，看得清先后
const strokeDuration = (points: Point[]) => (polylineLen(points) + 600) / 3;
const STROKE_PAUSE = 120;
// 田字格虚线、还没写到的笔画：和正在学的词的格子（WordTiles）一样
const FAINT = ios.grid;
/** 虚线不顶到格子边，同 WordTiles */
const INSET = COORD * 0.09;
const GRID = { stroke: FAINT, strokeWidth: 9, strokeDasharray: '30 30' };

const toPolyline = (points: Point[]): string =>
  points.map(([x, y], i) => `${i === 0 ? 'M' : 'L'}${x.toFixed(1)} ${y.toFixed(1)}`).join(' ');

const polylineLen = (points: Point[]): number =>
  points.reduce(
    (sum, p, i) => (i === 0 ? 0 : sum + Math.hypot(p[0] - points[i - 1][0], p[1] - points[i - 1][1])),
    0
  );

interface StrokeOrderAnimationProps {
  character: string;
  size?: number;
  /** 是否自动播放；多字词依次播放时，后面的字先等前一个播完再置 true */
  autoPlay?: boolean;
  /** 一轮自动播放完成后回调（用于依次触发下一个字）。每个 round 只通知一次 */
  onComplete?: () => void;
  /** 不放 Replay 按钮，点字格重播；页面另外放一个总的「Watch again」时用。取不到笔画时照样有 Try again */
  bare?: boolean;
  /** 页面上的「Watch again」每点一次加一：擦掉写好的字，轮到它（autoPlay）时重新播；没取到的字顺便再取一次 */
  round?: number;
}

export default function StrokeOrderAnimation({
  character,
  size = 110,
  autoPlay = true,
  onComplete,
  bare = false,
  round = 0,
}: StrokeOrderAnimationProps) {
  const [data, setData] = useState<CharacterData | null>(null);
  const noteUserActivity = useNoteUserActivity();
  const [loadFailed, setLoadFailed] = useState(false);
  // 每笔一个 Animated.Value。用 state 存（不用 ref），确保 data 设置后触发 re-render，
  // render 时 progress[i] 已就绪，AnimatedPath 的 strokeDashoffset 绑定的是 Animated 插值而非静态值。
  const [progress, setProgress] = useState<Animated.Value[]>([]);
  const playedRef = useRef(false);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  const completedNotifiedRef = useRef(false);
  const animRef = useRef<Animated.CompositeAnimation | null>(null);
  const onCompleteRef = useRef(onComplete);
  onCompleteRef.current = onComplete;
  // 加载失败后点 Try again 重取；同一个字重取时不复位「通知过完成」（失败时已通知，多字词不能再推进一次），
  // 但「播过」要复位：取到了就自动播一遍（通知那一步见 play，通知过的不再通知）
  const [reloadKey, setReloadKey] = useState(0);
  const loadedCharRef = useRef<string | null>(null);
  const shownRoundRef = useRef(round);

  useEffect(() => {
    let cancelled = false;
    animRef.current?.stop();
    animRef.current = null;
    setData(null);
    setLoadFailed(false);
    setProgress([]);
    playedRef.current = false;
    if (loadedCharRef.current !== character) {
      loadedCharRef.current = character;
      completedNotifiedRef.current = false;
    }
    loadCharacterData(character)
      .then(d => {
        if (!cancelled) {
          setData(d);
          setProgress(d.medians.map(() => new Animated.Value(0)));
        }
      })
      .catch(() => {
        if (!cancelled) {
          setData(null);
          setLoadFailed(true);
        }
      });
    return () => {
      cancelled = true;
      animRef.current?.stop();
      animRef.current = null;
    };
  }, [character, reloadKey]);

  const play = useCallback(
    (notifyComplete = false) => {
      if (progress.length === 0) return;
      animRef.current?.stop();
      progress.forEach(p => p.setValue(0));
      const composite = Animated.sequence(
        progress.map((p, i) => Animated.timing(p, {
          toValue: 1,
          duration: data ? strokeDuration(data.medians[i]) : 400,
          delay: i > 0 ? STROKE_PAUSE : 0,
          useNativeDriver: false,
        }))
      );
      animRef.current = composite;
      composite.start(({ finished }) => {
        if (animRef.current === composite) animRef.current = null;
        if (finished && notifyComplete && !completedNotifiedRef.current) {
          completedNotifiedRef.current = true;
          onCompleteRef.current?.();
        }
      });
    },
    [progress, data]
  );

  const handleManualReplay = () => {
    // 用户点了重播（含读屏器的点击，不经过触摸事件）：在接着学，回前台的窗口结束
    noteUserActivity();
    // 若多字词首轮自动播放尚未通知完成就点了重播，重播结束后仍通知外部推进后续汉字
    play(autoPlay && !completedNotifiedRef.current);
  };

  // autoPlay 为 true 且 data + progress 都就绪后自动播放一次；若该字加载失败也通知完成，不卡住多字词后续字。
  useEffect(() => {
    if (shownRoundRef.current !== round) {
      shownRoundRef.current = round;
      playedRef.current = false;
      completedNotifiedRef.current = false;
      if (loadFailed) {
        setReloadKey(k => k + 1);
        return;
      }
      animRef.current?.stop();
      animRef.current = null;
      progress.forEach(p => p.setValue(0));
    }
    if (!autoPlay || playedRef.current) return;
    if (loadFailed) {
      playedRef.current = true;
      if (!completedNotifiedRef.current) {
        completedNotifiedRef.current = true;
        onCompleteRef.current?.();
      }
      return;
    }
    if (data && progress.length === data.medians.length) {
      playedRef.current = true;
      // 点了「Watch again」是自己要看的：开着「减弱动态效果」也播
      if (round > 0) {
        play(true);
        return;
      }
      // 开着「减弱动态效果」：直接显示写好的字，照常通知完成（后面的字接着显示）；点 Replay 才播
      void AccessibilityInfo.isReduceMotionEnabled().catch(() => false).then(reduce => {
        if (!mountedRef.current) return;
        if (!reduce) {
          play(true);
          return;
        }
        progress.forEach(p => p.setValue(1));
        if (!completedNotifiedRef.current) {
          completedNotifiedRef.current = true;
          onCompleteRef.current?.();
        }
      });
    }
  }, [autoPlay, data, loadFailed, progress, play, round]);

  if (!data && loadFailed) {
    // 笔画数据取不到（新增字、备选字没打包又断网）：字学习卡不另印汉字，空格子就看不到字形。
    // 用楷体把字显示在格子里，给一个重试
    return (
      <View style={styles.wrap}>
        <View
          style={[styles.frame, styles.fallback, { width: size, height: size }]}
          accessible
          accessibilityLabel={character}
        >
          <Text allowFontScaling={false} style={[styles.fallbackChar, { fontSize: Math.round(size * 0.68), lineHeight: Math.round(size * 0.9) }]}>
            {character}
          </Text>
        </View>
        <Pressable
          style={({ pressed }) => [styles.replay, pressed && styles.replayPressed]}
          onPress={() => {
            noteUserActivity();
            setReloadKey(k => k + 1);
          }}
          accessibilityRole="button"
          accessibilityLabel="Try loading the stroke animation again"
        >
          <Icon name="replay" size={14} color={ios.tint} />
          <Text style={styles.replayText}>Try again</Text>
        </Pressable>
      </View>
    );
  }

  if (!data) {
    // 笔画还没到（没打包的字要下载）：先用浅灰的楷体垫着，弱网下也看得到是哪个字。下面留出 Replay 的高度，到了不跳
    return (
      <View style={styles.wrap}>
        <View style={[styles.frame, styles.fallback, { width: size, height: size }]} accessible accessibilityLabel={character}>
          <Text allowFontScaling={false} style={[styles.fallbackChar, styles.loadingChar, { fontSize: Math.round(size * 0.84), lineHeight: Math.round(size * 0.94) }]}>
            {character}
          </Text>
        </View>
        {!bare && <View style={styles.replay} />}
      </View>
    );
  }

  const medians = data.medians;

  return (
    <View style={styles.wrap}>
      {/* 点字格本身也能重播（读屏用下面的 Replay） */}
      <Pressable style={[styles.frame, { width: size, height: size }]} onPress={handleManualReplay} accessible={false} importantForAccessibility="no-hide-descendants">
        <Svg width={size} height={size} viewBox={`0 0 ${COORD} ${COORD}`} pointerEvents="none">
          <Defs>
            {data.strokes.map((d, i) => (
              <ClipPath key={i} id={`clip-${character}-${i}`}>
                <Path d={d} fill="#fff" />
              </ClipPath>
            ))}
          </Defs>
          {/* 田字格，帮助看清汉字四象限重心 */}
          <Line x1={COORD / 2} y1={INSET} x2={COORD / 2} y2={COORD - INSET} {...GRID} />
          <Line x1={INSET} y1={COORD / 2} x2={COORD - INSET} y2={COORD / 2} {...GRID} />
          {/* ClipPath 复刻 hanzi-writer：浅灰字形轮廓做背景，每笔中线用 strokeDashoffset 动画，
              再裁到该笔的字形轮廓内，逐笔填满字形、不溢出轮廓 */}
          <G transform={FLIP}>
            {data.strokes.map((d, i) => (
              <Path key={`outline-${i}`} d={d} fill={FAINT} />
            ))}
            {medians.map((points, i) => {
              const len = polylineLen(points) || 1;
              const p = progress[i];
              const dashOffset = p
                ? p.interpolate({ inputRange: [0, 1], outputRange: [len, 0] })
                : len;
              // strokeLinecap="round" 在 dashOffset=len（p=0）时仍会在起点画出一个半圆点，
              // 用 opacity 在 p=0 时完全隐藏，开始这一笔的瞬间再显现
              const strokeOpacity = p
                ? p.interpolate({ inputRange: [0, 0.001, 1], outputRange: [0, 1, 1] })
                : 0;
              return (
                <G key={`stroke-${i}`}>
                <AnimatedPath
                  d={toPolyline(points)}
                  stroke={ios.label}
                  strokeWidth={STROKE_WIDTH}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  fill="none"
                  opacity={strokeOpacity}
                  strokeDasharray={[len, len]}
                  strokeDashoffset={dashOffset}
                  clipPath={`url(#clip-${character}-${i})`}
                />
                {/* 中线到不了笔画的末端（「自」「民」「以」的收笔）：画完的那一刻补上整笔的轮廓，不留一块灰 */}
                <AnimatedPath
                  d={data.strokes[i]}
                  fill={ios.label}
                  opacity={p ? p.interpolate({ inputRange: [0, 0.97, 1], outputRange: [0, 0, 1] }) : 0}
                />
                </G>
              );
            })}
          </G>
        </Svg>
      </Pressable>
      {/* 能点的用主色，带重播图标，看得出是按钮 */}
      {!bare && <Pressable
        style={({ pressed }) => [styles.replay, pressed && styles.replayPressed]}
        onPress={handleManualReplay}
        hitSlop={{ top: 4, bottom: 4 }}
        accessibilityRole="button"
        accessibilityLabel={`Replay the stroke order of ${character}`}
      >
        <Icon name="replay" size={14} color={ios.tint} />
        <Text style={styles.replayText}>Replay</Text>
      </Pressable>}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { alignItems: 'center', gap: 4 },
  // 白底字格，放在浅灰画板上
  frame: {
    backgroundColor: ios.surface,
    borderRadius: radius.tile,
    overflow: 'hidden',
  },
  replay: {
    minHeight: 36,
    paddingHorizontal: 12,
    flexDirection: 'row',
    gap: 4,
    alignItems: 'center',
    justifyContent: 'center',
  },
  replayPressed: { opacity: 0.5 },
  fallback: { alignItems: 'center', justifyContent: 'center' },
  fallbackChar: { ...hanzi, color: ios.label, textAlign: 'center' },
  // 同动画底层的字形轮廓
  loadingChar: { color: FAINT },
  replayText: { fontSize: 15, fontWeight: '600', color: ios.tint },
});
