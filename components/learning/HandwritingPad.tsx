import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { Stroke } from '@/src/lib/handwriting';

interface HandwritingPadProps {
  /** 已写下的笔画（父组件持有，CHECK 时拿去判分） */
  strokes: Stroke[];
  onChange: (strokes: Stroke[]) => void;
  disabled?: boolean;
  /** 答完后边框颜色：对 / 错 */
  result?: 'correct' | 'wrong' | null;
}

const SIZE = 240;
// 田字格虚线（同笔顺动画、同 App）
const GRID = '#d8d8e0';
const INK = '#111114';

/**
 * 填字题的手写格（论文 3.2 节）：田字格里用手指或鼠标写，不限笔顺。只记录笔画坐标，
 * 判分见 src/lib/handwriting.ts。格子里不显示答案字的轮廓。
 */
export default function HandwritingPad({ strokes, onChange, disabled = false, result = null }: HandwritingPadProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const current = useRef<Stroke | null>(null);
  const strokesRef = useRef(strokes);
  strokesRef.current = strokes;

  const draw = useCallback((all: Stroke[]) => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;
    // 像素缓冲按实际显示大小定（各屏幕上框的大小不同），笔画坐标仍按 SIZE 画
    const ratio = (window.devicePixelRatio || 1) * ((canvas.clientWidth || SIZE) / SIZE);
    if (canvas.width !== Math.round(SIZE * ratio)) {
      canvas.width = Math.round(SIZE * ratio);
      canvas.height = Math.round(SIZE * ratio);
    }
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.clearRect(0, 0, SIZE, SIZE);
    ctx.strokeStyle = INK;
    ctx.lineWidth = 9;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (const stroke of all) {
      if (stroke.length === 0) continue;
      ctx.beginPath();
      ctx.moveTo(stroke[0][0], stroke[0][1]);
      if (stroke.length === 1) ctx.lineTo(stroke[0][0] + 0.1, stroke[0][1]);
      for (const [x, y] of stroke.slice(1)) ctx.lineTo(x, y);
      ctx.stroke();
    }
  }, []);

  useEffect(() => {
    draw(strokes);
  }, [strokes, draw]);

  // 禁用时（判分中、已作答）还没写完的那一笔作废：另一根手指点了 CHECK、这一笔之后才抬起的话，
  // 反馈里显示的笔迹就和交上去判分的那份对不上了
  useEffect(() => {
    if (disabled && current.current) {
      current.current = null;
      draw(strokesRef.current);
    }
  }, [disabled, draw]);

  const point = (event: React.PointerEvent<HTMLCanvasElement>): [number, number] => {
    const rect = event.currentTarget.getBoundingClientRect();
    return [((event.clientX - rect.left) / rect.width) * SIZE, ((event.clientY - rect.top) / rect.height) * SIZE];
  };

  // 正在写的这一笔是哪根手指（哪支笔）的：写的时候另一根手指、手掌碰到格子，它的点不能混进这一笔
  // （混进来会拉出横穿格子的长线，判成写错），也不能把这一笔丢掉另起一笔
  const activePointer = useRef<number | null>(null);
  // 一落笔就收起「Write here」，不等第一笔写完，免得字和笔迹叠在一起
  const [inking, setInking] = useState(false);

  const onPointerDown = (event: React.PointerEvent<HTMLCanvasElement>) => {
    // 鼠标只认左键：右键点出来的点会算多写一笔
    if (disabled || (event.pointerType === 'mouse' && event.button !== 0)) return;
    if (current.current && activePointer.current !== null && activePointer.current !== event.pointerId) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    activePointer.current = event.pointerId;
    current.current = [point(event)];
    setInking(true);
    draw([...strokesRef.current, current.current]);
  };

  const onPointerMove = (event: React.PointerEvent<HTMLCanvasElement>) => {
    if (!current.current || disabled || event.pointerId !== activePointer.current) return;
    // 弹出右键菜单之类的情况下收不到松开的事件：鼠标没按着就收笔，不接着画
    if (event.pointerType === 'mouse' && event.buttons === 0) {
      finishStroke(event);
      return;
    }
    current.current.push(point(event));
    draw([...strokesRef.current, current.current]);
  };

  const finishStroke = (event: React.PointerEvent<HTMLCanvasElement>) => {
    if (event.pointerId !== activePointer.current) return;
    activePointer.current = null;
    setInking(false);
    if (!current.current || disabled) return;
    const stroke = current.current;
    current.current = null;
    onChange([...strokesRef.current, stroke]);
  };

  const border = result === 'correct' ? 'border-ios-green' : result === 'wrong' ? 'border-ios-red' : 'border-transparent';

  return (
    // 显示尺寸：矮屏（iPhone SE 这类）上小一号，高屏手机上大一号；横过来的手机上不超过顶栏和底栏之间的高度（152px 是它们加上留白）。笔画坐标始终按 SIZE 记录（point() 按实际显示大小换算）
    <div className={`relative rounded-[20px] border-2 bg-ios-surface w-[240px] h-[240px] short:w-[196px] short:h-[196px] roomy:w-[280px] roomy:h-[280px] desk:w-[320px] desk:h-[320px] laptop:w-[240px] laptop:h-[240px] flat:w-[min(196px,calc(100dvh-152px-env(safe-area-inset-bottom)))] flat:h-[min(196px,calc(100dvh-152px-env(safe-area-inset-bottom)))] ${border}`}>
      {/* 田字格 */}
      <svg className="absolute inset-0 pointer-events-none w-full h-full" viewBox={`0 0 ${SIZE} ${SIZE}`} aria-hidden="true">
        <line x1="0" y1={SIZE / 2} x2={SIZE} y2={SIZE / 2} stroke={GRID} strokeWidth="1.5" strokeDasharray="6 6" />
        <line x1={SIZE / 2} y1="0" x2={SIZE / 2} y2={SIZE} stroke={GRID} strokeWidth="1.5" strokeDasharray="6 6" />
      </svg>
      {strokes.length === 0 && !inking && !disabled && (
        <span className="absolute inset-0 flex items-center justify-center pointer-events-none select-none text-[15px] desk:text-[17px] text-ios-secondary" aria-hidden="true">
          <span className="bg-ios-surface px-2">Write here</span>
        </span>
      )}
      <canvas
        ref={canvasRef}
        width={SIZE}
        height={SIZE}
        style={{ width: '100%', height: '100%', touchAction: 'none' }}
        className="relative rounded-[18px]"
        aria-label="Handwriting area: write the missing character here"
        role="img"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={finishStroke}
        onPointerCancel={finishStroke}
        onPointerLeave={finishStroke}
      />
    </div>
  );
}

/** 答完以后把学习者写的字缩小显示（和手写格同一套坐标、同样的田字格），和标准写法并排对照 */
export function HandwritingThumb({ strokes, size, result }: { strokes: Stroke[]; size: number; result: 'correct' | 'wrong' }) {
  const path = (stroke: Stroke) => stroke.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`).join(' ');
  return (
    <svg
      width={size}
      height={size}
      viewBox={`0 0 ${SIZE} ${SIZE}`}
      className={`rounded-xl bg-ios-surface border-2 ${result === 'correct' ? 'border-ios-green' : 'border-ios-red'}`}
      role="img"
      aria-label="Your writing"
    >
      <line x1="0" y1={SIZE / 2} x2={SIZE} y2={SIZE / 2} stroke={GRID} strokeWidth="2" strokeDasharray="8 8" />
      <line x1={SIZE / 2} y1="0" x2={SIZE / 2} y2={SIZE} stroke={GRID} strokeWidth="2" strokeDasharray="8 8" />
      {strokes.map((stroke, i) =>
        stroke.length === 1 ? (
          <circle key={i} cx={stroke[0][0]} cy={stroke[0][1]} r={4.5} fill={INK} />
        ) : (
          <path key={i} d={path(stroke)} stroke={INK} strokeWidth={9} fill="none" strokeLinecap="round" strokeLinejoin="round" />
        )
      )}
    </svg>
  );
}
