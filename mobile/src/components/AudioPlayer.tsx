// 源文件：components/AudioPlayer.tsx（网页版）。RN 版：expo-audio 放音频文件，expo-speech 朗读。
import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet } from 'react-native';
import { useAudioPlayer, useAudioPlayerStatus } from 'expo-audio';
import * as Speech from 'expo-speech';
import { buildApiUrl } from '@/lib/apiClient';
import Icon from '@/components/Icon';
import { ios } from '@/theme';
import { useNoteUserActivity } from '@/context/LearningSessionContext';

interface AudioPlayerProps {
  text: string;
  /** 后端音频文件地址（相对路径，如 /api/audio/xxx.mp3）；没有则直接朗读 */
  audioUrl?: string;
  language?: string;
  /** plain：只有图标（列表、选项里）；circle：浅主色圆底（单词页大字下面） */
  variant?: 'plain' | 'circle';
  onPlay?: () => void;
  onEnd?: () => void;
  onError?: (error: Error) => void;
}

const FILE_LOAD_TIMEOUT_MS = 3000;

// 同屏互斥：任意一个发音按钮开始播放时，自动停掉上一个正在播放的按钮，避免重叠串音。
let stopCurrentPlayer: (() => void) | null = null;

/**
 * 发音按钮：先放后端音频文件；文件取不到（404/格式不支持）才用系统朗读（expo-speech，
 * zh-CN、rate 0.9）。一次播放最多回退一次；旧播放晚到的错误不打断新播放（attemptRef/fellBackRef）。
 * 文件播放的状态由 status.playing / didJustFinish / error 驱动。
 */
export default function AudioPlayer({
  text,
  audioUrl,
  language = 'zh-CN',
  variant = 'plain',
  onPlay,
  onEnd,
  onError,
}: AudioPlayerProps) {
  const [isPlaying, setIsPlaying] = useState(false);
  const noteUserActivity = useNoteUserActivity();
  const [isLoading, setIsLoading] = useState(false);
  const [hasError, setHasError] = useState(false);
  const [speechMode, setSpeechMode] = useState(false);
  const attemptRef = useRef(0);
  const fellBackRef = useRef(-1);
  const mountedRef = useRef(true);
  const onPlayFiredRef = useRef(false);
  const startedThisAttemptRef = useRef(false);
  const isSpeakingRef = useRef(false);
  const ignoredErrorRef = useRef<string | null>(null);
  const loadTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const onPlayRef = useRef(onPlay);
  onPlayRef.current = onPlay;
  const onEndRef = useRef(onEnd);
  onEndRef.current = onEnd;
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;

  const fileSource = audioUrl ? buildApiUrl(audioUrl) : null;
  const player = useAudioPlayer();
  const status = useAudioPlayerStatus(player);

  const clearLoadTimer = useCallback(() => {
    if (loadTimerRef.current) {
      clearTimeout(loadTimerRef.current);
      loadTimerRef.current = null;
    }
  }, []);

  const stopSelf = useCallback(() => {
    attemptRef.current += 1;
    clearLoadTimer();
    try {
      player.pause();
    } catch {
      /* 没在放文件或已卸载 */
    }
    // 仅当本实例正在使用系统朗读时才调全局 Speech.stop，避免空闲实例挂载/卸载打断其他按钮朗读
    if (isSpeakingRef.current) {
      isSpeakingRef.current = false;
      Speech.stop();
    }
    if (mountedRef.current) {
      setIsPlaying(false);
      setIsLoading(false);
      setSpeechMode(false);
    }
    onPlayFiredRef.current = false;
    startedThisAttemptRef.current = false;
  }, [clearLoadTimer, player]);

  const stopSelfRef = useRef(stopSelf);
  stopSelfRef.current = stopSelf;

  // 卸载后：迟到的媒体事件不能再朗读（会读出上一页内容）；停掉文件和朗读
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (stopCurrentPlayer === stopSelfRef.current) stopCurrentPlayer = null;
      stopSelfRef.current();
    };
  }, []);

  // 文本或音频地址变更（例如易混淆词切到下一对）时，停止旧音频并复位状态
  useEffect(() => {
    stopSelfRef.current();
    setHasError(false);
  }, [text, fileSource]);

  const speak = useCallback(
    (attempt: number) => {
      clearLoadTimer();
      isSpeakingRef.current = true;
      Speech.stop();
      Speech.speak(text, {
        language,
        rate: 0.9,
        onStart: () => {
          if (!mountedRef.current || attempt !== attemptRef.current) return;
          startedThisAttemptRef.current = true;
          setIsPlaying(true);
          setIsLoading(false);
          setSpeechMode(true);
          onPlayRef.current?.();
        },
        onDone: () => {
          if (!mountedRef.current || attempt !== attemptRef.current) return;
          isSpeakingRef.current = false;
          setIsPlaying(false);
          setIsLoading(false);
          setSpeechMode(false);
          if (stopCurrentPlayer === stopSelfRef.current) stopCurrentPlayer = null;
          onEndRef.current?.();
        },
        onStopped: () => {
          if (!mountedRef.current || attempt !== attemptRef.current) return;
          isSpeakingRef.current = false;
          setIsPlaying(false);
          setIsLoading(false);
          setSpeechMode(false);
        },
        onError: () => {
          if (!mountedRef.current || attempt !== attemptRef.current) return;
          isSpeakingRef.current = false;
          setIsPlaying(false);
          setIsLoading(false);
          setSpeechMode(false);
          setHasError(true);
          if (stopCurrentPlayer === stopSelfRef.current) stopCurrentPlayer = null;
          onErrorRef.current?.(new Error('Speech synthesis failed'));
        },
      });
    },
    [clearLoadTimer, text, language]
  );

  const fallBackToSpeech = useCallback(
    (attempt: number, cause: unknown) => {
      if (!mountedRef.current || attempt !== attemptRef.current || fellBackRef.current === attempt) return;
      fellBackRef.current = attempt;
      clearLoadTimer();
      console.warn('Audio file unavailable, using speech synthesis instead:', cause);
      speak(attempt);
    },
    [clearLoadTimer, speak]
  );

  // 文件播放状态驱动：开始播放时收起 loading、置播放中并 onPlay；自然播完复位
  useEffect(() => {
    if (!mountedRef.current || speechMode) return;
    if (status.playing) {
      clearLoadTimer();
      startedThisAttemptRef.current = true;
      setIsLoading(false);
      setIsPlaying(true);
      if (!onPlayFiredRef.current) {
        onPlayFiredRef.current = true;
        onPlayRef.current?.();
      }
    } else if (status.didJustFinish) {
      clearLoadTimer();
      setIsPlaying(false);
      setIsLoading(false);
      onPlayFiredRef.current = false;
      if (stopCurrentPlayer === stopSelfRef.current) stopCurrentPlayer = null;
      onEndRef.current?.();
    }
  }, [clearLoadTimer, status.playing, status.didJustFinish, speechMode]);

  // 文件加载失败（status.error 有值）→ 停掉文件、回退朗读；跳过重试前残留的旧 error
  useEffect(() => {
    if (!status.error) {
      ignoredErrorRef.current = null;
      return;
    }
    if (!mountedRef.current || speechMode || !isLoading) return;
    if (ignoredErrorRef.current && status.error === ignoredErrorRef.current) return;
    if (!status.playing && !status.didJustFinish) {
      try {
        player.pause();
      } catch {
        /* 没在放文件 */
      }
      fallBackToSpeech(attemptRef.current, new Error(status.error));
    }
  }, [isLoading, status.error, status.playing, status.didJustFinish, speechMode, fallBackToSpeech, player]);

  const handlePlay = () => {
    // 用户点了发音（含读屏器的点击，不经过触摸事件）：在接着学，回前台的窗口结束
    noteUserActivity();
    if (isPlaying || isLoading) {
      // 播放或加载中再点一下 = 停止
      if (stopCurrentPlayer === stopSelfRef.current) stopCurrentPlayer = null;
      stopSelf();
      return;
    }

    // 先停掉屏幕上其他正在发声的 AudioPlayer，避免串音
    if (stopCurrentPlayer && stopCurrentPlayer !== stopSelfRef.current) {
      stopCurrentPlayer();
    }
    stopCurrentPlayer = stopSelfRef.current;

    clearLoadTimer();
    attemptRef.current += 1;
    const attempt = attemptRef.current;
    // 记住上一轮残留的 status.error，避免恢复网络后首次重试立刻误触发旧错误回退
    ignoredErrorRef.current = status.error ?? null;
    setIsLoading(true);
    setHasError(false);
    setSpeechMode(false);
    onPlayFiredRef.current = false;
    startedThisAttemptRef.current = false;

    if (fileSource) {
      try {
        player.replace(fileSource);
        player.play();
        // 兜底超时：仅以本次尝试是否真的开始播为准，避免旧的 status.error/isLoaded 残留导致永远转圈
        loadTimerRef.current = setTimeout(() => {
          loadTimerRef.current = null;
          if (mountedRef.current && attempt === attemptRef.current && !startedThisAttemptRef.current) {
            try {
              player.pause();
            } catch {
              /* ignore */
            }
            fallBackToSpeech(attempt, new Error('Audio file failed to load'));
          }
        }, FILE_LOAD_TIMEOUT_MS);
      } catch (error) {
        fallBackToSpeech(attempt, error);
      }
    } else {
      speak(attempt);
    }
  };

  const iconColor = hasError ? ios.red : ios.tint;
  const circle = variant === 'circle';

  return (
    <Pressable
      style={({ pressed }) => [
        circle ? styles.circle : styles.plain,
        pressed && styles.pressed,
      ]}
      onPress={handlePlay}
      hitSlop={circle ? 4 : 8}
      accessibilityLabel={isPlaying ? 'Stop audio' : 'Play audio'}
      accessibilityRole="button"
    >
      {isLoading ? (
        <ActivityIndicator size="small" color={ios.tint} />
      ) : (
        <Icon
          name={isPlaying ? 'stop' : hasError ? 'warning' : 'speaker'}
          size={circle ? 22 : 20}
          color={iconColor}
        />
      )}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  plain: {
    minWidth: 36,
    minHeight: 36,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
  },
  // 单词页大字下面的圆形按钮：44pt 是 iOS 建议的最小点按尺寸
  circle: {
    width: 48,
    height: 48,
    borderRadius: 24,
    backgroundColor: ios.tintBg,
    alignItems: 'center',
    justifyContent: 'center',
  },
  pressed: { opacity: 0.6 },
});
