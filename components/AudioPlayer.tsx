import React, { useState, useRef, useEffect, useCallback } from 'react';
import { AlertCircle, Loader2, Square } from 'lucide-react';
import { SpeakerIcon } from '@/components/app/icons';
import { autoPlayElement, isAutoPlayElement } from '@/src/lib/autoPlay';

interface AudioPlayerProps {
  text: string;
  audioUrl?: string;
  language?: string;
  /** 出现时自动播一遍录音。浏览器不让（刚打开、刷新后还没点过）、没有录音、取不到时不出声也不报错，照常可以点 */
  autoPlay?: boolean;
  showButton?: boolean;
  /** circle：这一页主角的发音，蓝色实心圆钮，56px；hero：同 circle，72px，听音题的题干只有它；onBrand：深蓝画板里的，白底蓝喇叭，56px；soft：列表、画板里的发音，浅蓝圆钮，44px；plain：没有底色，放在选项这类已经有底色的地方 */
  variant?: 'plain' | 'soft' | 'circle' | 'hero' | 'onBrand';
  /** 读屏器念的名字：一页有好几个喇叭时要分得出是哪一个 */
  label?: string;
  onPlay?: () => void;
  onEnd?: () => void;
  onError?: (error: Error) => void;
  /**
   * 听音题用：只放录音。取不到、放不了、过了 timeoutMs 还没出声，都报 onError，不改用浏览器朗读（系统的声音可能念错，就没法考了）。
   * 这时 onPlay 是真的出声那一刻；平时是开始播，录音可能还没取到
   */
  recordedOnly?: boolean;
  /** 点了（或自动播）以后最多等多久出声（毫秒）。只和 recordedOnly 一起用 */
  timeoutMs?: number;
  /** 没能自动播，但录音没有问题：浏览器不让（还没点过页面），或者页面在后台。等学习者自己点。只和 recordedOnly 一起用 */
  onBlocked?: () => void;
}

// 同一时间只有一个按钮在响：点另一个按钮时先停掉正在响（或还在加载）的那个，不叠在一起（同 App）
let stopCurrentPlayer: (() => void) | null = null;

const release = (audio: HTMLAudioElement) => {
  audio.oncanplay = audio.onplay = audio.onplaying = audio.onended = audio.onerror = null;
  audio.pause();
};

/**
 * 通用音频播放器组件
 * 支持：
 * 1. Web Speech API (TTS) - 免费，无需音频文件
 * 2. 预录音频文件 - 高质量，需要音频资源
 * 3. 外部TTS服务 - 可选，需要API密钥
 */
export default function AudioPlayer({
  text,
  audioUrl,
  language = 'zh-CN',
  autoPlay = false,
  showButton = true,
  variant = 'plain',
  label: playLabel = 'Play audio',
  onPlay,
  onEnd,
  onError,
  recordedOnly = false,
  timeoutMs,
  onBlocked,
}: AudioPlayerProps) {
  const [isPlaying, setIsPlaying] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [hasError, setHasError] = useState(false);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const synthRef = useRef<SpeechSynthesisUtterance | null>(null);
  // 每点一次播放记一个编号：文件的 error 事件和 play() 的失败可能先后到达，同一次播放只回退一次；
  // 旧编号的迟到回调、组件卸载后的回调都不再起作用
  const attemptRef = useRef(0);
  const fellBackRef = useRef(-1);
  const mountedRef = useRef(true);
  const timeoutRef = useRef<ReturnType<typeof setTimeout>>();
  // 出过声的是第几次播放：放到一半缓冲再接着放，不重复报
  const startedRef = useRef(-1);
  // 只放录音时的几个回调，总是叫最近一次渲染给的
  const latest = useRef({ onPlay, onBlocked, onError });
  latest.current = { onPlay, onBlocked, onError };

  // 自动播放用的是全站共用的播放器：播完、停掉、浏览器不让放，都马上还回去。留着的话，学习者的第一下点按会给它换上
  // 一小段无声（见 autoPlay.ts），这个喇叭以后放的就都是无声
  const giveBackShared = useCallback(() => {
    const audio = audioRef.current;
    if (!audio || !isAutoPlayElement(audio)) return;
    release(audio);
    audioRef.current = null;
  }, []);

  // 停掉这个按钮的播放（正在响、还在加载、已经改用朗读都算），按钮回到没点过的样子
  const stopSelf = useCallback(() => {
    attemptRef.current += 1;
    clearTimeout(timeoutRef.current);
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current.currentTime = 0;
      giveBackShared();
    }
    if (synthRef.current && window.speechSynthesis) {
      synthRef.current = null;
      window.speechSynthesis.cancel();
    }
    if (stopCurrentPlayer === stopSelf) stopCurrentPlayer = null;
    if (!mountedRef.current) return;
    setIsPlaying(false);
    setIsLoading(false);
  }, [giveBackShared]);

  useEffect(() => {
    if (!autoPlay || !audioUrl) return;
    if (document.visibilityState !== 'hidden') handlePlay(true);
    else latest.current.onBlocked?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoPlay, text]);

  // 同一个按钮换了地址（换题后同一位置的选项）：丢掉旧的音频，下次播放按新地址重建。
  // 旧音频还在加载时它的事件已经摘掉，不会再来收起加载状态：在这里收起，新地址的按钮才能点
  // 文件取不到、已经改成浏览器朗读时也一样：旧内容的朗读停掉，按钮状态复位
  useEffect(() => {
    return () => {
      attemptRef.current += 1;
      clearTimeout(timeoutRef.current);
      if (audioRef.current) {
        release(audioRef.current);
        audioRef.current = null;
      }
      if (synthRef.current && window.speechSynthesis) {
        synthRef.current = null;
        window.speechSynthesis.cancel();
      }
      setIsPlaying(false);
      setIsLoading(false);
      setHasError(false);
    };
    // 没有录音、直接朗读的（辨析页换一对词）只有文字变：也算换了内容
  }, [audioUrl, text, language]);

  // 清理：卸载后迟到的媒体事件不能再去朗读（会读出上一页的内容、打断新页面的朗读）
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (stopCurrentPlayer === stopSelf) stopCurrentPlayer = null;
      attemptRef.current += 1;
      if (synthRef.current && window.speechSynthesis) {
        window.speechSynthesis.cancel();
      }
      if (audioRef.current) {
        release(audioRef.current);
        audioRef.current = null;
      }
    };
  }, [stopSelf]);

  const playWithWebSpeech = () => {
    if (!window.speechSynthesis) {
      throw new Error('Speech synthesis is not supported in this browser');
    }
    // 这次朗读属于哪一次播放：换了地址（旧编号作废）以后迟到的回调不再改按钮
    const attempt = attemptRef.current;
    const current = () => mountedRef.current && attempt === attemptRef.current;

    // 停止当前播放
    window.speechSynthesis.cancel();

    const utterance = new SpeechSynthesisUtterance(text);
    utterance.lang = language;
    utterance.rate = 0.9; // 稍微慢一点，更清晰
    utterance.pitch = 1.0;
    utterance.volume = 1.0;

    utterance.onstart = () => {
      if (!current()) return;
      setIsPlaying(true);
      setIsLoading(false);
      onPlay?.();
    };

    utterance.onend = () => {
      if (synthRef.current === utterance) synthRef.current = null;
      if (!current()) return;
      if (stopCurrentPlayer === stopSelf) stopCurrentPlayer = null;
      setIsPlaying(false);
      onEnd?.();
    };

    utterance.onerror = (event) => {
      if (synthRef.current === utterance) synthRef.current = null;
      if (!current()) return;
      // 我们自己取消的（又点了一次、换成另一段朗读、离开页面）不算失败
      if (event.error === 'canceled' || event.error === 'interrupted') {
        // 还没开始就被取消（页面上另一个按钮开始朗读）时 onstart 不会来：在这里收起加载状态，按钮还能再点
        setIsPlaying(false);
        setIsLoading(false);
        return;
      }
      setIsPlaying(false);
      setIsLoading(false);
      setHasError(true);
      const error = new Error(`Speech synthesis failed: ${event.error}`);
      onError?.(error);
      console.error('Speech synthesis error:', event);
    };

    synthRef.current = utterance;
    window.speechSynthesis.speak(utterance);
  };

  /** 只放录音时放不出来：丢掉这个播放器（再点就重新取），报给外面 */
  const failRecording = (attempt: number, cause: Error) => {
    if (!mountedRef.current || attempt !== attemptRef.current) return;
    stopSelf();
    if (audioRef.current) release(audioRef.current);
    audioRef.current = null;
    setHasError(true);
    latest.current.onError?.(cause);
  };

  /** auto：自动播的。学习者没有点，放不出来就回到没点过的样子，不标红、不改用朗读 */
  const playWithAudioFile = (auto: boolean) => {
    if (!audioUrl) {
      throw new Error('No audio URL provided');
    }

    const attempt = attemptRef.current;
    if (!audioRef.current) {
      const created = auto ? autoPlayElement() : new Audio();
      created.src = audioUrl;
      audioRef.current = created;

      created.oncanplay = () => {
        if (!recordedOnly) setIsLoading(false);
      };

      // 第二次起播放的是已经缓冲好的文件（停止后回到开头再点），浏览器不一定再发 canplay：
      // 开始播放就收起加载状态，否则按钮一直转圈、点不了
      created.onplay = () => {
        // 刚点就被停掉（马上点了另一个按钮）：这个事件是之前排上的，已经不在响了
        if (created.paused || recordedOnly) return;
        setIsPlaying(true);
        setIsLoading(false);
        onPlay?.();
      };

      // 只放录音的，出了声才算开始：之前一直转圈
      created.onplaying = () => {
        if (created.paused || !recordedOnly || startedRef.current === attemptRef.current) return;
        startedRef.current = attemptRef.current;
        clearTimeout(timeoutRef.current);
        setIsPlaying(true);
        setIsLoading(false);
        latest.current.onPlay?.();
      };

      created.onended = () => {
        if (stopCurrentPlayer === stopSelf) stopCurrentPlayer = null;
        giveBackShared();
        setIsPlaying(false);
        onEnd?.();
      };
    }
    // 文件取不到（还没部署到服务器、早期的占位地址）：改用浏览器朗读，按钮不至于失灵。
    // 每次播放重新绑定，记住这是哪一次播放、哪个元素：旧元素迟到的错误不能清掉新元素、再回退一次
    const audio = audioRef.current;
    const blocked = () => {
      if (!mountedRef.current || attempt !== attemptRef.current) return;
      stopSelf();
      latest.current.onBlocked?.();
    };
    if (recordedOnly && timeoutMs) {
      clearTimeout(timeoutRef.current);
      timeoutRef.current = setTimeout(() => {
        // 切到后台了（锁屏、接电话）：不是录音的问题，回来再点
        if (document.visibilityState === 'hidden') blocked();
        else failRecording(attempt, new Error('The recording took too long'));
      }, timeoutMs);
    }
    audio.onerror = () => {
      if (recordedOnly) {
        failRecording(attempt, new Error('Failed to load audio'));
        return;
      }
      if (auto) {
        if (attempt === attemptRef.current) stopSelf();
        return;
      }
      if (audioRef.current === audio) audioRef.current = null;
      fallBackToSpeech(attempt, new Error('Failed to load audio'));
    };

    audio.play().then(() => {
      if (mountedRef.current && attempt === attemptRef.current && !recordedOnly) setIsLoading(false);
    }).catch((error) => {
      if (!mountedRef.current || attempt !== attemptRef.current) return;
      // 用户主动打断播放（又点了一次）不算失败
      if (error?.name === 'AbortError') return;
      if (recordedOnly) {
        if (auto && error?.name === 'NotAllowedError') blocked();
        else failRecording(attempt, error);
        return;
      }
      if (auto) {
        stopSelf();
        return;
      }
      if (error?.name === 'NotSupportedError') {
        if (audioRef.current === audio) audioRef.current = null;
        fallBackToSpeech(attempt, error);
        return;
      }
      setIsPlaying(false);
      setIsLoading(false);
      setHasError(true);
      onError?.(error);
      console.error('Audio play error:', error);
    });
  };

  const fallBackToSpeech = (attempt: number, cause: Error) => {
    if (!mountedRef.current || attempt !== attemptRef.current || fellBackRef.current === attempt) return;
    fellBackRef.current = attempt;
    console.warn('Audio file unavailable, using speech synthesis instead:', cause.message);
    try {
      playWithWebSpeech();
    } catch (error) {
      setIsPlaying(false);
      setIsLoading(false);
      setHasError(true);
      onError?.(error as Error);
    }
  };

  const handlePlay = async (auto = false) => {
    if (isLoading) return;
    if (isPlaying) {
      stopSelf();
      return;
    }

    if (stopCurrentPlayer !== stopSelf) stopCurrentPlayer?.();
    stopCurrentPlayer = stopSelf;
    attemptRef.current += 1;
    setIsLoading(true);
    setHasError(false);

    try {
      if (audioUrl) {
        // 优先使用音频文件
        playWithAudioFile(auto);
      } else {
        // 使用Web Speech API
        playWithWebSpeech();
      }
    } catch (error) {
      setIsLoading(false);
      setHasError(true);
      console.error('Audio play error:', error);
      onError?.(error as Error);
    }
  };

  if (!showButton) {
    return null;
  }

  const onBrand = variant === 'onBrand';
  const hero = variant === 'hero';
  const circle = variant === 'circle' || hero || onBrand;
  const label = isPlaying ? 'Stop' : playLabel;

  return (
    <button
      type="button"
      onClick={() => handlePlay()}
      // 加载时不用 disabled：按钮一禁用焦点就掉了，接着按回车（想停下）会变成点页面的主按钮、跳到下一题
      aria-disabled={isLoading || undefined}
      aria-busy={isLoading || undefined}
      className={`shrink-0 inline-flex items-center justify-center rounded-full transition-transform motion-safe:active:scale-95 focus:outline-none focus-visible:ring-2 focus-visible:ring-ios-tint focus-visible:ring-offset-2 ${circle
        ? `${hero ? 'w-[72px] h-[72px]' : 'w-14 h-14'} ${onBrand ? 'bg-ios-surface hover:bg-ios-tint-bg focus-visible:ring-white focus-visible:ring-offset-ios-tint' : hasError ? 'bg-ios-red-bg' : 'bg-ios-tint hover:bg-ios-tint-pressed'}`
        : variant === 'soft' ? `w-11 h-11 ${hasError ? 'bg-ios-red-bg' : 'bg-ios-tint-bg hover:bg-[#d8e1ff]'}` : 'w-11 h-11 hover:bg-ios-tint-bg'} ${hasError ? 'text-ios-red' : circle && !onBrand ? 'text-white' : 'text-ios-tint'}`}
      title={label}
      aria-label={label}
    >
      {isLoading ? (
        <Loader2 size={hero ? 28 : circle ? 22 : 20} className="animate-spin" aria-hidden="true" />
      ) : isPlaying ? (
        <Square size={hero ? 24 : circle ? 18 : 16} fill="currentColor" aria-hidden="true" />
      ) : hasError ? (
        <AlertCircle size={hero ? 28 : circle ? 22 : 20} aria-hidden="true" />
      ) : (
        <SpeakerIcon size={hero ? 38 : circle ? 28 : 22} />
      )}
    </button>
  );
}

/**
 * 简化版音频播放按钮
 */
export function QuickAudioButton({ text, audioUrl }: { text: string; audioUrl?: string }) {
  return <AudioPlayer text={text} audioUrl={audioUrl} />;
}

/**
 * 自动播放音频（不显示按钮）
 */
export function AutoPlayAudio({ text, audioUrl }: { text: string; audioUrl?: string }) {
  return (
    <AudioPlayer 
      text={text} 
      audioUrl={audioUrl} 
      autoPlay={true} 
      showButton={false} 
    />
  );
}

