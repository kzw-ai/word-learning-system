import React, { useCallback, useEffect, useRef, useState } from 'react';
import type HanziWriter from 'hanzi-writer';
import { RotateCcw } from 'lucide-react';
import { loadCharacterData } from '@/src/lib/handwriting';

interface StrokeOrderAnimationProps {
  character: string;
  size?: number;
  /** 字形取到后自己播一遍。几个字依次播放时，后面的字先传 false（只有浅灰字形），轮到它再改成 true */
  autoPlay?: boolean;
  /** 自动播的那一遍播完了（取不到笔画也算，不卡住后面的字）。只通知一次 */
  onComplete?: () => void;
}

const prefersReducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/**
 * 演示一个字的标准写法和笔顺（Hanzi Writer），可以再看一遍：字页、填字题答完以后用。
 * 笔画数据取不到时用楷体把字显示在格子里，给一个重试（同 App）
 */
export default function StrokeOrderAnimation({ character, size = 110, autoPlay = true, onComplete }: StrokeOrderAnimationProps) {
  const target = useRef<HTMLDivElement>(null);
  const writer = useRef<HanziWriter | null>(null);
  const [attempt, setAttempt] = useState(0);
  // 连同是哪一次加载的一起记：换字、重试的那一帧，上一次的结果不算
  const loadKey = `${character}-${attempt}`;
  const [loaded, setLoaded] = useState<{ key: string; ok: boolean } | null>(null);
  const status = loaded?.key === loadKey ? (loaded.ok ? 'ready' : 'failed') : 'loading';
  const failed = status === 'failed';
  const played = useRef<string | null>(null);
  const notified = useRef<string | null>(null);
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
        width: size,
        height: size,
        padding: 6,
        showOutline: true,
        // 减少动态效果：不自己播，直接显示写好的字。已经播过、只是换了大小重建的也一样（不然只剩浅灰字形）
        showCharacter: prefersReducedMotion() || played.current === loadKey,
        strokeColor: '#111114',
        outlineColor: '#dcdce2',
        strokeAnimationSpeed: 1.4,
        delayBetweenStrokes: 120,
        charDataLoader: (_char: string, onLoad: (data: never) => void) => onLoad(data as never),
      });
      setLoaded({ key: loadKey, ok: true });
    }).catch(() => {
      if (!cancelled) setLoaded({ key: loadKey, ok: false });
    });
    return () => {
      cancelled = true;
      el.innerHTML = '';
      writer.current = null;
    };
  }, [character, size, loadKey]);

  const notifyComplete = useCallback(() => {
    if (notified.current === character) return;
    notified.current = character;
    latestOnComplete.current?.();
  }, [character]);

  /** 没播完就点了 Replay：上一遍被打断不算播完，等这一遍 */
  const play = useCallback(() => {
    const current = writer.current;
    // 换了字、卸载以后，旧的那个还可能报一次播完：不算，免得下一个词的后几个字提前播
    current?.animateCharacter({ onComplete: ({ canceled }) => { if (!canceled && autoPlay && writer.current === current) notifyComplete(); } });
  }, [autoPlay, notifyComplete]);

  useEffect(() => {
    if (!autoPlay || status === 'loading' || played.current === loadKey) return;
    played.current = loadKey;
    if (status === 'failed' || prefersReducedMotion()) notifyComplete();
    else play();
  }, [autoPlay, status, loadKey, play, notifyComplete]);

  // 动画在上、Replay 在下：反馈卡里和学习者写的字并排放
  return (
    <div className="flex flex-col items-center">
      {/* 点字格也能重播；键盘和读屏用下面的 Replay */}
      <div className={`relative rounded-2xl bg-ios-bg overflow-hidden ${failed ? '' : 'cursor-pointer'}`} style={{ width: size, height: size }} onClick={failed ? undefined : play}>
        <svg className="absolute inset-0 w-full h-full" viewBox="0 0 240 240" aria-hidden="true">
          <line x1="0" y1="120" x2="240" y2="120" stroke="#d8d8e0" strokeWidth="2" strokeDasharray="8 8" />
          <line x1="120" y1="0" x2="120" y2="240" stroke="#d8d8e0" strokeWidth="2" strokeDasharray="8 8" />
        </svg>
        <div ref={target} className="absolute inset-0" role="img" aria-label={`How to write ${character}`} />
        {/* 笔画还没取到：先用浅灰的楷体垫着（和取到以后的字形差不多大、一样浅），网慢时也看得到是什么字 */}
        {status !== 'ready' && (
          <span
            className={`absolute inset-0 flex items-center justify-center font-hanzi leading-none ${failed ? 'text-ios-label' : 'pb-[6%] text-[#dcdce2]'}`}
            style={{ fontSize: failed ? Math.round(size * 0.68) : Math.round(size * 0.84) }}
            lang="zh-CN"
            aria-hidden="true"
          >
            {character}
          </span>
        )}
      </div>
      <button
        type="button"
        // 加载中不用 disabled：点了「Try again」以后焦点会掉，接着按的回车就成了点页面的主按钮（同 AudioPlayer）
        onClick={() => { if (status !== 'loading') (failed ? setAttempt(n => n + 1) : play()); }}
        aria-disabled={status === 'loading' || undefined}
        className="h-9 px-3 inline-flex items-center gap-1 rounded-full text-[15px] font-semibold text-ios-tint hover:text-ios-tint-pressed aria-disabled:opacity-40 focus:outline-none focus-visible:ring-2 focus-visible:ring-ios-tint"
      >
        <RotateCcw size={14} strokeWidth={2.4} aria-hidden="true" /> {failed ? 'Try again' : 'Replay'}
      </button>
    </div>
  );
}
