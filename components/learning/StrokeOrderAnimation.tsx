import React, { useCallback, useEffect, useRef, useState } from 'react';
import type HanziWriter from 'hanzi-writer';
import { RotateCcw } from 'lucide-react';
import { loadCharacterData } from '@/src/lib/handwriting';

interface StrokeOrderAnimationProps {
  character: string;
  /** 田字格的边长：像素，或者一段 CSS 长度（字页按屏幕高矮、字数缩小） */
  size?: number | string;
  /** 字形取到后自己播一遍。几个字依次播放时，后面的字先传 false（只有浅灰字形），轮到它再改成 true */
  autoPlay?: boolean;
  /** 自动播的那一遍播完了（取不到笔画也算，不卡住后面的字）。只通知一次 */
  onComplete?: () => void;
  /** 不放文字按钮，点字格重播；页面另外放一个总的「Watch again」时用 */
  bare?: boolean;
  /** 页面上的「Watch again」每点一次加一：擦掉写好的字，轮到它（autoPlay）时重新播；没取到的字顺便再取一次 */
  round?: number;
}

/** 动画画在这么大的格子里，再跟着字格缩放：字格变大变小时不用重画 */
const CANVAS = 240;
// 字和界面上的正文同一个颜色；还没写到的笔画、田字格虚线和 WordTiles 的格子一样
const INK = '#0e1433';
const FAINT = '#d3daef';

const prefersReducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/**
 * 演示一个字的标准写法和笔顺（Hanzi Writer），可以再看一遍：字页、填字题答完以后用。
 * 笔画数据取不到时用楷体把字显示在格子里，给一个重试（同 App）
 */
export default function StrokeOrderAnimation({ character, size = 110, autoPlay = true, onComplete, bare = false, round = 0 }: StrokeOrderAnimationProps) {
  const target = useRef<HTMLDivElement>(null);
  const writer = useRef<HanziWriter | null>(null);
  const [attempt, setAttempt] = useState(0);
  // 连同是哪一次加载的一起记：换字、重试的那一帧，上一次的结果不算
  const loadKey = `${character}-${attempt}`;
  const [loaded, setLoaded] = useState<{ key: string; ok: boolean } | null>(null);
  const status = loaded?.key === loadKey ? (loaded.ok ? 'ready' : 'failed') : 'loading';
  const failed = status === 'failed';
  const playKey = `${loadKey}-${round}`;
  const played = useRef<string | null>(null);
  const notified = useRef<string | null>(null);
  const shownRound = useRef(round);
  const latestOnComplete = useRef(onComplete);
  latestOnComplete.current = onComplete;

  useEffect(() => {
    let cancelled = false;
    const el = target.current;
    if (!el) return;
    Promise.all([import('hanzi-writer'), loadCharacterData(character)]).then(([{ default: HanziWriter }, data]) => {
      if (cancelled) return;
      el.innerHTML = '';
      writer.current = HanziWriter.create(el, character, {
        width: CANVAS,
        height: CANVAS,
        padding: 10,
        showOutline: true,
        // 减少动态效果：不自己播，直接显示写好的字
        showCharacter: prefersReducedMotion(),
        strokeColor: INK,
        outlineColor: FAINT,
        strokeAnimationSpeed: 1.4,
        delayBetweenStrokes: 120,
        charDataLoader: (_char: string, onLoad: (data: never) => void) => onLoad(data as never),
      });
      const svg = el.querySelector('svg');
      svg?.setAttribute('viewBox', `0 0 ${CANVAS} ${CANVAS}`);
      svg?.setAttribute('width', '100%');
      svg?.setAttribute('height', '100%');
      setLoaded({ key: loadKey, ok: true });
    }).catch(() => {
      if (!cancelled) setLoaded({ key: loadKey, ok: false });
    });
    return () => {
      cancelled = true;
      el.innerHTML = '';
      writer.current = null;
    };
  }, [character, loadKey]);

  const notifyComplete = useCallback(() => {
    if (notified.current === `${character}-${round}`) return;
    notified.current = `${character}-${round}`;
    latestOnComplete.current?.();
  }, [character, round]);

  /** 没播完就点了 Replay：上一遍被打断不算播完，等这一遍 */
  const play = useCallback(() => {
    const current = writer.current;
    // 换了字、卸载以后，旧的那个还可能报一次播完：不算，免得下一个词的后几个字提前播
    current?.animateCharacter({ onComplete: ({ canceled }) => { if (!canceled && autoPlay && writer.current === current) notifyComplete(); } });
  }, [autoPlay, notifyComplete]);

  useEffect(() => {
    if (shownRound.current !== round) {
      shownRound.current = round;
      if (status === 'failed') {
        setAttempt(n => n + 1);
        return;
      }
      if (!autoPlay) writer.current?.hideCharacter({ duration: 0 });
    }
    if (!autoPlay || status === 'loading' || played.current === playKey) return;
    played.current = playKey;
    // 点了「Watch again」是自己要看的：开着减少动态效果也播
    if (status === 'failed' || (prefersReducedMotion() && round === 0)) notifyComplete();
    else play();
  }, [autoPlay, status, playKey, round, play, notifyComplete]);

  // 动画在上、Replay 在下：反馈卡里和学习者写的字并排放
  return (
    <div className="flex flex-col items-center">
      {/* 点字格也能重播；键盘和读屏用下面的 Replay */}
      <div className={`relative rounded-tile bg-ios-surface overflow-hidden forced-color-adjust-none ${failed ? '' : 'cursor-pointer'}`} style={{ width: size, height: size }} onClick={failed ? undefined : play}>
        <svg className="absolute inset-0 w-full h-full" viewBox="0 0 240 240" aria-hidden="true">
          <line x1="22" y1="120" x2="218" y2="120" stroke={FAINT} strokeWidth="2" strokeDasharray="7 7" />
          <line x1="120" y1="22" x2="120" y2="218" stroke={FAINT} strokeWidth="2" strokeDasharray="7 7" />
        </svg>
        <div ref={target} className="absolute inset-0" role="img" aria-label={`How to write ${character}`} />
        {/* 笔画还没取到：先用浅灰的楷体垫着（和取到以后的字形差不多大、一样浅），网慢时也看得到是什么字 */}
        {status !== 'ready' && (
          <svg className="absolute inset-0 w-full h-full" viewBox="0 0 240 240" lang="zh-CN" aria-hidden="true">
            <text x="120" y={failed ? 120 : 113} textAnchor="middle" dominantBaseline="central" className="font-hanzi" fontSize={failed ? 164 : 202} fill={failed ? INK : FAINT}>{character}</text>
          </svg>
        )}
      </div>
      {(!bare || failed) && <button
        type="button"
        // 加载中不用 disabled：点了「Try again」以后焦点会掉，接着按的回车就成了点页面的主按钮（同 AudioPlayer）
        onClick={() => { if (status !== 'loading') (failed ? setAttempt(n => n + 1) : play()); }}
        aria-disabled={status === 'loading' || undefined}
        // 看着 36px 高，上下各外扩 4px，点按的地方有 44px
        className="relative before:absolute before:inset-x-0 before:-inset-y-1 h-9 px-3 inline-flex items-center gap-1 whitespace-nowrap rounded-full text-note font-semibold text-ios-tint hover:text-ios-tint-pressed aria-disabled:opacity-40 focus:outline-none focus-visible:ring-2 focus-visible:ring-ios-tint"
      >
        <RotateCcw size={14} strokeWidth={2.4} aria-hidden="true" /> {failed ? 'Try again' : 'Replay'}
      </button>}
    </div>
  );
}
