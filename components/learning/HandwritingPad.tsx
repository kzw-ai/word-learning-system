import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { useCarriedPress } from '@/src/hooks/useClickSettle';
import type { Stroke } from '@/src/lib/handwriting';

interface HandwritingPadProps {
  /** 已写下的笔画（父组件持有，CHECK 时拿去判分） */
  strokes: Stroke[];
  onChange: (strokes: Stroke[]) => void;
  disabled?: boolean;
  /** 照着描：垫在格子里的浅灰的字（hanzi-writer 的笔画轮廓）。空的：还没取到，转圈 */
  trace?: string[] | null;
  /** 矮屏上小按钮排在格子右边：给它们留出宽度 */
  toolsBeside?: boolean;
}

const SIZE = 240;
// 田字格虚线和字的颜色：同笔顺动画、WordTiles。虚线两头各留一截，不碰到边
const GRID = '#d3daef';
const INK = '#0e1433';
const EDGE = 22;
// 垫着描的字：同字页上别的部件的浅灰
const TRACE = '#d5dbec';

/**
 * 填字题的手写格（论文 3.2 节）：田字格里用手指或鼠标写，不限笔顺。只记录笔画坐标，
 * 判分见 src/lib/handwriting.ts。格子里不显示答案字的轮廓，第一次练习照着描（trace）时才垫着。
 */
export default function HandwritingPad({ strokes, onChange, disabled = false, trace, toolsBeside = false }: HandwritingPadProps) {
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
  const isCarried = useCarriedPress();

  const onPointerDown = (event: React.PointerEvent<HTMLCanvasElement>) => {
    // 鼠标只认左键：右键点出来的点会算多写一笔
    if (disabled || (event.pointerType === 'mouse' && event.button !== 0)) return;
    if (current.current && activePointer.current !== null && activePointer.current !== event.pointerId) return;
    if (isCarried(event)) return;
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

  return (
    // 显示尺寸：高屏上大一号；矮屏上题干和按钮占掉以后有多高就多高，写得下一个字为止；不宽过外面那层（cqw，用的地方要给 container-type；不认它的旧浏览器上矮屏按 240px）；
    // 横过来的手机上不超过顶栏和底栏之间的高度（166px 是它们加上留白）。笔画坐标始终按 SIZE 记录（point() 按实际显示大小换算）
    <div className={`relative flex-1 w-full min-h-[196px] narrow:min-h-[180px] max-h-[240px] roomy:max-h-[306px] supports-[width:1cqw]:max-h-[min(272px,100cqw)] roomy:supports-[width:1cqw]:max-h-[min(306px,100cqw)] ${toolsBeside ? 'short:flex-none short:w-[196px] short:h-[196px] short:narrow:w-[180px] short:narrow:h-[180px] ' : ''}flat:contents`}>
      <div className="absolute inset-y-0 left-1/2 -translate-x-1/2 aspect-square rounded-tile overflow-hidden bg-ios-surface forced-color-adjust-none flat:relative flat:left-0 flat:translate-x-0 flat:h-[min(212px,calc(var(--app-h)-166px-var(--safe-b)))]">
        {/* 田字格 */}
        <svg className="absolute inset-0 pointer-events-none w-full h-full" viewBox={`0 0 ${SIZE} ${SIZE}`} aria-hidden="true">
          <line x1={EDGE} y1={SIZE / 2} x2={SIZE - EDGE} y2={SIZE / 2} stroke={GRID} strokeWidth="1.8" strokeDasharray="7 7" />
          <line x1={SIZE / 2} y1={EDGE} x2={SIZE / 2} y2={SIZE - EDGE} stroke={GRID} strokeWidth="1.8" strokeDasharray="7 7" />
          {/* 笔画数据 1024 见方、纵轴朝上，四边留一点 */}
          {trace && <g data-trace="" fill={TRACE} transform={`scale(${SIZE / 1024}) translate(512 512) scale(0.86) translate(-512 -512) translate(0 900) scale(1 -1)`}>{trace.map((path, i) => <path key={i} d={path} />)}</g>}
        </svg>
        {strokes.length === 0 && !inking && !disabled && !trace && (
          <span className="absolute inset-0 flex items-center justify-center pointer-events-none select-none text-body text-ios-secondary" aria-hidden="true">
            <span className="bg-ios-surface px-2.5 py-1">Write here</span>
          </span>
        )}
        {trace?.length === 0 && <Loader2 size={26} className="loading-late animate-spin absolute inset-0 m-auto text-ios-secondary" aria-hidden="true" />}
        <canvas
          ref={canvasRef}
          width={SIZE}
          height={SIZE}
          style={{ width: '100%', height: '100%', touchAction: 'none' }}
          className="relative"
          aria-label={`Handwriting area: ${trace ? 'trace the character' : 'write the missing character here'}`}
          role="img"
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={finishStroke}
          onPointerCancel={finishStroke}
          onPointerLeave={finishStroke}
        />
      </div>
    </div>
  );
}

/** 答完以后把学习者写的字缩小显示（和手写格同一套坐标、同样的田字格），和标准写法并排对照 */
export function HandwritingThumb({ strokes, size, result }: { strokes: Stroke[]; size: number | string; result: 'right' | 'wrong' }) {
  const path = (stroke: Stroke) => stroke.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`).join(' ');
  return (
    <svg
      style={{ width: size, height: size }}
      viewBox={`0 0 ${SIZE} ${SIZE}`}
      className={`rounded-tile bg-ios-surface ring-2 ring-inset ${result === 'right' ? 'ring-ios-green' : 'ring-ios-red'}`}
      role="img"
      aria-label="Your writing"
    >
      <line x1={EDGE} y1={SIZE / 2} x2={SIZE - EDGE} y2={SIZE / 2} stroke={GRID} strokeWidth="2" strokeDasharray="7 7" />
      <line x1={SIZE / 2} y1={EDGE} x2={SIZE / 2} y2={SIZE - EDGE} stroke={GRID} strokeWidth="2" strokeDasharray="7 7" />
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
