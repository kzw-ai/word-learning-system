// 源文件：components/AudioPlayer.tsx（网页版）。RN 版：expo-audio 放音频文件，expo-speech 朗读。
import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, AppState, Platform, Pressable, StyleSheet } from 'react-native';
import { useAudioPlayer, useAudioPlayerStatus } from 'expo-audio';
import * as Speech from 'expo-speech';
import { buildApiUrl } from '@/lib/apiClient';
import { androidSpeechOptions } from '@/lib/speechLanguage';
import Icon from '@/components/Icon';
import { ios } from '@/theme';
import { useNoteUserActivity } from '@/context/LearningSessionContext';

interface AudioPlayerProps {
  text: string;
  /** 后端音频文件地址（相对路径，如 /api/audio/xxx.mp3）；没有则直接朗读 */
  audioUrl?: string;
  language?: string;
  /**
   * 六种样子（同网页）：circle 这一页主角的发音，蓝色实心圆钮，56，一屏一个；hero 同 circle，72，听音题的题干只有它；onBrand 深蓝画板里的，白底蓝喇叭，一样大；
   * soft 列表、画板里的发音，浅蓝圆钮，44；onSheet 结果面板、有颜色的底上的，白色圆钮，44；
   * plain 没有底色，放在选项、小块这类已经有底色的地方，44
   */
  variant?: 'plain' | 'soft' | 'circle' | 'hero' | 'onBrand' | 'onSheet';
  /** 读屏器念的名字，说清播的是什么（「Play phrase 2」）：一屏好几个喇叭，都叫「Play audio」分不出来 */
  label?: string;
  /** 出现时自动播一遍录音。没有录音、取不到时不出声也不报错，照常可以点 */
  autoPlay?: boolean;
  onPlay?: () => void;
  onEnd?: () => void;
  onError?: (error: Error) => void;
  /**
   * 听音题用：只放录音。取不到、放不了、过了 timeoutMs 还没出声，都报 onError，不改用系统朗读（系统的声音可能念错，就没法考了）。
   * 自动播的也一样报
   */
  recordedOnly?: boolean;
  /** 点了（或自动播）以后最多等多久出声（毫秒） */
  timeoutMs?: number;
  /** 没出声，但录音没有问题：页面不在前台、还在加载就停掉了。等学习者自己点。只和 recordedOnly 一起用 */
  onBlocked?: () => void;
}

const FILE_LOAD_TIMEOUT_MS = 3000;

// 同屏互斥：任意一个发音按钮开始播放时，自动停掉上一个正在播放的按钮，避免重叠串音。
let stopCurrentPlayer: (() => void) | null = null;
const claimPlayer = (stopSelf: () => void) => {
  if (stopCurrentPlayer && stopCurrentPlayer !== stopSelf) stopCurrentPlayer();
  stopCurrentPlayer = stopSelf;
};
const releasePlayer = (stopSelf: () => void) => {
  if (stopCurrentPlayer === stopSelf) stopCurrentPlayer = null;
};

// 安卓的系统朗读引擎第一次用时要初始化：初始化完成前交给它的句子排在它自己的队列里，之后 Speech.stop() 清不掉，
// 初始化完了照读（已经点了停止、换了一句、离开了页面也一样）。所以先等初始化：getAvailableVoicesAsync 在初始化
// 完成（成功或失败）后才返回。只缓存这个真正的等待，单次朗读等不到就作罢（见 speak），下次点击接着等同一个。
// iOS 没有这个队列，不用等
const SPEECH_INIT_WAIT_MS = 8000;
let androidVoices: Promise<Speech.Voice[]> | null = null;
const androidSpeechVoices = () => {
  if (!androidVoices) {
    androidVoices = Speech.getAvailableVoicesAsync().catch(() => []);
  }
  return androidVoices;
};
// 取到的列表是空的（没取到）或者一种中文语音也没有：丢掉这份，下次点击重新查询（例如这期间装了中文语音），不用重启 App
const forgetAndroidVoices = (request: Promise<Speech.Voice[]>) => {
  if (androidVoices === request) androidVoices = null;
};

/**
 * 发音按钮：先放后端音频文件；文件取不到（404/格式不支持）才用系统朗读（expo-speech，
 * 默认 zh-CN、rate 0.9；安卓的传法见 lib/speechLanguage）。一次播放最多回退一次；旧播放晚到的错误不打断新播放（attemptRef/fellBackRef）。
 * 文件播放的状态由 status.playing / didJustFinish / error 驱动。
 */
export default function AudioPlayer({
  text,
  audioUrl,
  language = 'zh-CN',
  variant = 'plain',
  label = 'Play audio',
  autoPlay = false,
  onPlay,
  onEnd,
  onError,
  recordedOnly = false,
  timeoutMs = FILE_LOAD_TIMEOUT_MS,
  onBlocked,
}: AudioPlayerProps) {
  const [isPlaying, setIsPlaying] = useState(false);
  const noteUserActivity = useNoteUserActivity();
  const [isLoading, setIsLoading] = useState(false);
  const [hasError, setHasError] = useState(false);
  const [speechMode, setSpeechMode] = useState(false);
  const attemptRef = useRef(0);
  const fellBackRef = useRef(-1);
  // 自动播的是哪一次
  const autoAttemptRef = useRef(-1);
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
  // 停掉的时候还没出过声：报给外面。只放录音的才有
  const blockedRef = useRef<() => void>(() => undefined);
  blockedRef.current = () => {
    if (recordedOnly) onBlocked?.();
  };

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
      // 音源也换成空的：iOS 系统暂停过的播放器（拔耳机、切后台）带着「回前台恢复」的标记，pause() 清不掉，
      // 用户已经停了、甚至换了一句，下次回到前台旧的这句还会自己响起来。还在加载的文件也就此作罢
      player.replace(null);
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
      releasePlayer(stopSelfRef.current);
      stopSelfRef.current();
    };
  }, []);

  // 切到后台：这个按钮这次的播放就停掉（文件还在加载、在放，在等朗读引擎、在朗读都算），不能在用户离开以后才出声。
  // 系统只暂停正在放的文件，还在加载的、加载失败后改用朗读的、等引擎的它都不管
  useEffect(() => {
    const sub = AppState.addEventListener('change', state => {
      if (state !== 'background') return;
      if (stopCurrentPlayer !== stopSelfRef.current && !isSpeakingRef.current) return;
      const silent = !startedThisAttemptRef.current;
      releasePlayer(stopSelfRef.current);
      stopSelfRef.current();
      if (silent) blockedRef.current();
    });
    return () => sub.remove();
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
      // 等的这段时间里取消了（点了停止、换了一句、离开了页面）：不再读
      const stillWanted = () => mountedRef.current && attempt === attemptRef.current;
      const fail = () => {
        isSpeakingRef.current = false;
        startedThisAttemptRef.current = false;
        setIsPlaying(false);
        setIsLoading(false);
        setSpeechMode(false);
        setHasError(true);
        releasePlayer(stopSelfRef.current);
        onErrorRef.current?.(new Error('Speech synthesis failed'));
      };
      void (async () => {
        let languageOptions: Speech.SpeechOptions = { language };
        if (Platform.OS === 'android') {
          let timer: ReturnType<typeof setTimeout> | undefined;
          const voicesRequest = androidSpeechVoices();
          const voices = await Promise.race([
            voicesRequest,
            new Promise<null>(resolve => {
              timer = setTimeout(() => resolve(null), SPEECH_INIT_WAIT_MS);
            }),
          ]);
          clearTimeout(timer);
          const options = voices === null ? null : androidSpeechOptions(voices, language);
          if (voices !== null && (voices.length === 0 || !options)) forgetAndroidVoices(voicesRequest);
          if (!stillWanted()) return;
          // 引擎迟迟没初始化好：这次不读（交出去就进了它自己的队列，取消不了），按钮复位并提示出错
          if (voices === null) {
            fail();
            return;
          }
          // 引擎一种中文语音也没有：交给它只会用别的语言读，这次不读、按钮提示出错
          if (!options) {
            fail();
            return;
          }
          languageOptions = options;
        }
        await Speech.stop().catch(() => undefined);
        if (!stillWanted()) return;
        Speech.speak(text, {
          ...languageOptions,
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
            startedThisAttemptRef.current = false;
            setIsPlaying(false);
            setIsLoading(false);
            setSpeechMode(false);
            releasePlayer(stopSelfRef.current);
            onEndRef.current?.();
          },
          onStopped: () => {
            if (!mountedRef.current || attempt !== attemptRef.current) return;
            isSpeakingRef.current = false;
            startedThisAttemptRef.current = false;
            setIsPlaying(false);
            setIsLoading(false);
            setSpeechMode(false);
          },
          onError: () => {
            if (!mountedRef.current || attempt !== attemptRef.current) return;
            fail();
          },
        });
      })();
    },
    [clearLoadTimer, text, language]
  );

  const fallBackToSpeech = useCallback(
    (attempt: number, cause: unknown) => {
      if (!mountedRef.current || attempt !== attemptRef.current || fellBackRef.current === attempt) return;
      fellBackRef.current = attempt;
      clearLoadTimer();
      if (recordedOnly) {
        releasePlayer(stopSelfRef.current);
        stopSelfRef.current();
        // 切走了（锁屏、接电话）：不是录音的问题，回来再点
        if (AppState.currentState !== 'active') {
          blockedRef.current();
          return;
        }
        setHasError(true);
        onErrorRef.current?.(cause instanceof Error ? cause : new Error(String(cause)));
        return;
      }
      // 自动播的没放成：回到没点过的样子，不改用系统朗读突然出声，也不标红
      if (autoAttemptRef.current === attempt) {
        releasePlayer(stopSelfRef.current);
        stopSelfRef.current();
        return;
      }
      console.warn('Audio file unavailable, using speech synthesis instead:', cause);
      speak(attempt);
    },
    [clearLoadTimer, speak, recordedOnly]
  );

  // 文件播放状态驱动：开始播放时收起 loading、置播放中并 onPlay；自然播完复位。
  // 这次已改用朗读（fellBackRef，比朗读 onStart 才置的 speechMode 早）：文件的状态变化不再理会
  useEffect(() => {
    if (!mountedRef.current || speechMode || fellBackRef.current === attemptRef.current) return;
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
      // 这次已经放完：播完后补发的「没在放」状态不再当成系统暂停
      startedThisAttemptRef.current = false;
      releasePlayer(stopSelfRef.current);
      onEndRef.current?.();
    } else if (startedThisAttemptRef.current && !status.isBuffering) {
      // 放着放着被系统暂停了（拔耳机、来电、切后台），没有播完的事件：当成停止，音源一并清掉。
      // 只把按钮改回播放图标不够：iOS 给系统暂停的播放器记着「回前台恢复」，用户以为已经停了，
      // 下次回到前台这句会自己从扬声器接着响。中途卡住等数据不算：iOS 这时 playing 也是 false（安卓保持 true）
      releasePlayer(stopSelfRef.current);
      stopSelfRef.current();
    }
  }, [clearLoadTimer, status.playing, status.didJustFinish, status.isBuffering, speechMode]);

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
        // 音源换成空的（同 stopSelf）：只暂停的话，还在加载的文件之后加载好可能自己开始放，和朗读叠在一起
        player.replace(null);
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
      releasePlayer(stopSelfRef.current);
      stopSelf();
      if (isLoading) blockedRef.current();
      return;
    }

    start();
  };

  const start = (auto = false) => {
    // 先停掉屏幕上其他正在发声的 AudioPlayer，避免串音
    claimPlayer(stopSelfRef.current);

    clearLoadTimer();
    attemptRef.current += 1;
    const attempt = attemptRef.current;
    if (auto) autoAttemptRef.current = attempt;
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
              // 加载超时的文件作废（同 stopSelf）：不然它之后加载好会自己放，和朗读叠在一起
              player.replace(null);
            } catch {
              /* ignore */
            }
            fallBackToSpeech(attempt, new Error('Audio file failed to load'));
          }
        }, timeoutMs);
      } catch (error) {
        fallBackToSpeech(attempt, error);
      }
    } else if (recordedOnly) {
      fallBackToSpeech(attempt, new Error('No recording'));
    } else {
      speak(attempt);
    }
  };

  const startRef = useRef(start);
  useEffect(() => {
    startRef.current = start;
  });
  // 放在「文本或音频地址变更时复位」那个 effect 后面：先复位再播。不算用户的操作，不记 noteUserActivity
  useEffect(() => {
    if (!autoPlay || !fileSource) return;
    if (AppState.currentState === 'active') startRef.current(true);
    else blockedRef.current();
  }, [autoPlay, fileSource, text]);

  const hero = variant === 'hero';
  const big = variant === 'circle' || hero || variant === 'onBrand';
  const color = hasError ? ios.red : variant === 'circle' || hero ? ios.surface : ios.tint;
  const [stopSize, iconSize] = hero ? [26, 38] : big ? [20, 28] : [17, 22];

  return (
    <Pressable
      style={({ pressed }) => [styles.button, big && styles.big, styles[variant], hasError && variant !== 'plain' && styles.failed, pressed && styles.pressed]}
      onPress={handlePlay}
      hitSlop={4}
      accessibilityLabel={isPlaying ? 'Stop audio' : hasError ? `${label}. It didn’t play. Try again` : label}
      accessibilityRole="button"
      accessibilityState={{ busy: isLoading }}
    >
      {isLoading ? (
        <ActivityIndicator size="small" color={color} />
      ) : (
        <Icon name={isPlaying ? 'stop' : hasError ? 'warning' : 'speaker'} size={isPlaying ? stopSize : iconSize} maxScale={big ? 1.2 : 1.3} color={color} />
      )}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  // 44 是 iOS 建议的最小点按尺寸
  button: { minWidth: 44, minHeight: 44, borderRadius: 28, alignItems: 'center', justifyContent: 'center' },
  big: { minWidth: 56, minHeight: 56 },
  plain: {},
  soft: { backgroundColor: ios.tintBg },
  circle: { backgroundColor: ios.tint },
  hero: { minWidth: 72, minHeight: 72, borderRadius: 36, backgroundColor: ios.tint },
  onBrand: { backgroundColor: ios.surface },
  onSheet: { backgroundColor: ios.surface },
  failed: { backgroundColor: ios.redBg },
  pressed: { opacity: 0.7, transform: [{ scale: 0.95 }] },
});
