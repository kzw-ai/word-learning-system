/**
 * React时间追踪Hooks
 * 封装TimeTracker类为React Hook，提供便捷的时间追踪功能
 */

import { useEffect, useRef, useState, useCallback, useMemo } from 'react';
import { TimeTracker, TimeTrackingConfig, TrackerConfigUpdate, ExerciseData } from '@/utils/timeTracker';
import { activeNow } from '@/src/lib/activeClock';
import { useFollowingAway } from '@/src/context/LearningSessionContext';

export interface UseTimeTrackingReturn {
  isTracking: boolean;
  sessionInfo: any;
  trackEvent: (eventType: string, target?: string, data?: any) => void;
  /** 返回这条作答是否确实存进了服务器 */
  trackExercise: (exerciseData: ExerciseData) => Promise<boolean>;
  /** 返回服务器是否确认结束了会话 */
  endSession: (completed?: boolean) => Promise<boolean>;
  updateConfig: (newConfig: TrackerConfigUpdate) => void;
}

/**
 * 主要的时间追踪Hook
 */
export const useTimeTracking = (config: TimeTrackingConfig): UseTimeTrackingReturn => {
  const trackerRef = useRef<TimeTracker | null>(null);
  // 追踪器建好之前的作答，连同作答时的身份与词：补发时只发给同一身份、同一个词的会话
  // resolve：把补发的结果交还给当初作答的地方（练习页据此决定要不要重传）
  const pendingExercisesRef = useRef<{ userId: string; wordId: number; exercise: ExerciseData; resolve: (saved: boolean) => void }[]>([]);
  // 追踪器建好之前记的「进入页面」（各页一挂上就记，那时身份、学习位置都还没读出来，追踪器要等词取到才建）：
  // 先存着，这一页的追踪器建好时补记进去。这个 hook 只属于一页、一步，所以只认身份：记的时候身份还没定的算给
  // 定下来的这个，已经是别人的（换了号）就丢掉。只存这一种：题目、作答这些事件属于某个词，那时还说不准是哪个词，
  // 照旧不补记
  const pendingEventsRef = useRef<{ userId: string; eventType: string; target?: string; data?: any }[]>([]);
  // 这一页已经建过追踪器：之后（换词、重新加载期间）没有追踪器时记的事件不再缓存，免得记进下一个词的会话
  const trackedOnceRef = useRef(false);
  const configRef = useRef(config);
  configRef.current = config;
  const [isTracking, setIsTracking] = useState(false);
  const [sessionInfo, setSessionInfo] = useState<any>(null);
  // 这一页正被带去另一步（服务器位置刚并进来、还没跳过去）：先不建会话，跳走了就不会多出一条极短、按完成结束的
  // 会话；没跳成（守卫解除）再建
  const followingAway = useFollowingAway(config.wordId, config.moduleType);
  // 已经在计的这一页（同一身份、同一个词、同一步）被带去另一步：不中途结束它（跳走时卸载自然结束，没跳成就接着计，
  // 不拆成两条），只是不新建
  const trackingKey = `${config.userId}|${config.wordId}|${config.sessionKey ?? ''}|${config.moduleType}|${config.sessionType}`;
  const [liveKey, setLiveKey] = useState<string | null>(null);
  const ready = config.ready !== false && (!followingAway || liveKey === trackingKey);

  useEffect(() => {
    // 等会话状态从 localStorage 水合完毕再建追踪器。
    // TimeTracker 的构造函数会立刻发 startSession，提前创建会先写出一条
    // initial_level 为 NULL 的会话，随后水合又把它 end 掉再建一条，
    // 每次整页加载凭空多出 0 秒的幽灵会话，污染「学习次数/总时长」统计。
    if (!ready) {
      return;
    }

    // 开始追踪
    trackerRef.current = new TimeTracker(config);
    trackedOnceRef.current = true;
    setIsTracking(true);
    setLiveKey(`${config.userId}|${config.wordId}|${config.sessionKey ?? ''}|${config.moduleType}|${config.sessionType}`);
    // 补记追踪器建好之前的事件
    pendingEventsRef.current.splice(0).forEach((item) => {
      if (!item.userId || item.userId === config.userId) trackerRef.current?.trackEvent(item.eventType, item.target, item.data);
    });
    // 补发追踪器建好之前的作答（TimeTracker 会先等会话在后端建好）。身份或词对不上的
    // 丢弃：那是用户已经离开的那个词的题，不能记进这个词的会话
    const pending = pendingExercisesRef.current.splice(0);
    pending.forEach((item) => {
      if (item.userId === config.userId && item.wordId === config.wordId && trackerRef.current) {
        trackerRef.current.trackExercise(item.exercise).then(item.resolve, () => item.resolve(false));
      } else {
        item.resolve(false);
      }
    });

    // 定期更新会话信息
    const interval = setInterval(() => {
      if (trackerRef.current) {
        setSessionInfo(trackerRef.current.getSessionInfo());
      }
    }, 5000); // 每5秒更新一次

    return () => {
      // 组件卸载时结束追踪。dispose() 必须调用，否则旧实例被 document/window
      // 的监听器强引用而无法回收，还会在 beforeunload 时重复上报
      if (trackerRef.current) {
        trackerRef.current.endSession(configRef.current.isComplete?.({ userId: config.userId, wordId: config.wordId }) ?? true);
        trackerRef.current.dispose();
        trackerRef.current = null;
      }
      setIsTracking(false);
      setLiveKey(null);
      clearInterval(interval);
    };
    // 依赖里放 ready 而不是 initialLevel：档位只在 ready 翻转的那一次被读取，
    // 之后档位再变化也不重建追踪器（否则每变一次就多一条幽灵会话）。
  }, [config.userId, config.wordId, config.sessionKey, config.moduleType, config.sessionType, ready]);

  // 卸载时还没补发的作答：交回「没存上」，不让等它的地方一直等下去
  useEffect(() => () => {
    pendingExercisesRef.current.splice(0).forEach((item) => item.resolve(false));
  }, []);

  // 追踪器建好之后档位才到（换设备时服务器状态晚于本地状态返回）：补写进当前会话。
  // 追踪器本来就带着这个档位时 setInitialLevel 什么也不做
  useEffect(() => {
    if (trackerRef.current && config.initialLevel) {
      trackerRef.current.setInitialLevel(config.initialLevel, config.wordId);
    }
  }, [config.initialLevel, config.wordId]);

  const trackEvent = useCallback((eventType: string, target?: string, data?: any) => {
    if (trackerRef.current) {
      trackerRef.current.trackEvent(eventType, target, data);
      return;
    }
    if (eventType !== 'page_enter' || trackedOnceRef.current || pendingEventsRef.current.length >= 5) return;
    pendingEventsRef.current.push({ userId: configRef.current.userId, eventType, target, data });
  }, []);

  const trackExercise = useCallback(async (exerciseData: ExerciseData): Promise<boolean> => {
    if (trackerRef.current) {
      return trackerRef.current.trackExercise(exerciseData);
    }
    // 追踪器还在等会话状态就绪（例如服务器状态恢复中）时作答不能丢：先存着，建好后补发，
    // 补发的结果再交回来
    return new Promise<boolean>((resolve) => {
      pendingExercisesRef.current.push({
        userId: configRef.current.userId,
        wordId: configRef.current.wordId,
        exercise: exerciseData,
        resolve
      });
    });
  }, []);

  const endSession = useCallback(async (completed: boolean = true): Promise<boolean> => {
    if (!trackerRef.current) return false;
    const ended = await trackerRef.current.endSession(completed);
    if (ended) setIsTracking(false);
    return ended;
  }, []);

  const updateConfig = useCallback((newConfig: TrackerConfigUpdate) => {
    if (trackerRef.current) {
      trackerRef.current.updateConfig(newConfig);
    }
  }, []);

  return {
    isTracking,
    sessionInfo,
    trackEvent,
    trackExercise,
    endSession,
    updateConfig
  };
};

/**
 * 专门用于练习题计时的Hook
 */
export interface UseExerciseTimerReturn {
  startTimer: () => void;
  submitAnswer: () => void;
  recordHesitation: () => void;
  getResponseTime: () => number;
  getActiveSeconds: () => number;
  excludeSince: (mark: number) => void;
  hesitationCount: number;
  isAnswered: boolean;
  startTime: Date | null;
  endTime: Date | null;
  getCurrentTimer: () => number; // 当前计时器（秒）
}

export const useExerciseTimer = (): UseExerciseTimerReturn => {
  const [startTime, setStartTime] = useState<Date | null>(null);
  const [endTime, setEndTime] = useState<Date | null>(null);
  const [hesitationCount, setHesitationCount] = useState(0);
  const [isAnswered, setIsAnswered] = useState(false);

  // 不用每 100 毫秒累加的计时状态：那会让用这个 hook 的整页每秒重渲染 10 次，
  // 页面上依赖追踪函数的 effect 跟着反复执行（线上练习页每秒多写 20 到 30 条进出页面事件）。
  // 当前用时由开始时间现算
  // 这道题开始时前台时钟的读数：用时只算页面在前台的时间（见 activeClock）。开始时间本身照实记（作答记录里的
  // 开始、结束时间是钟点，分析行为时间线要用）
  const activeStartRef = useRef<number | null>(null);
  const startTimer = useCallback(() => {
    const now = new Date();
    activeStartRef.current = activeNow();
    setStartTime(now);
    setEndTime(null);
    setHesitationCount(0);
    setIsAnswered(false);
  }, []);

  const recordHesitation = useCallback(() => {
    setHesitationCount(prev => prev + 1);
  }, []);

  const submitAnswer = useCallback(() => {
    if (!isAnswered && startTime) {
      const now = new Date();
      setEndTime(now);
      setIsAnswered(true);
    }
  }, [isAnswered, startTime]);

  const getResponseTime = useCallback((): number => {
    if (startTime && endTime) {
      return (endTime.getTime() - startTime.getTime()) / 1000;
    }
    return 0;
  }, [startTime, endTime]);

  /** 从这道题开始到现在，页面在前台的秒数。交卷那一刻（判分要等之前）就读，作答记录和事件都用这个数 */
  const getActiveSeconds = useCallback((): number =>
    activeStartRef.current === null ? 0 : Math.max(0, (activeNow() - activeStartRef.current) / 1000), []);

  /** 从前台读数 mark 到现在这段不算进这道题的用时（等判分、等数据的时间） */
  const excludeSince = useCallback((mark: number) => {
    if (activeStartRef.current !== null) activeStartRef.current += Math.max(0, activeNow() - mark);
  }, []);

  const getCurrentTimer = useCallback((): number => {
    if (!startTime) return 0;
    const end = endTime ?? new Date();
    return Math.round((end.getTime() - startTime.getTime()) / 100) / 10; // 保留1位小数
  }, [startTime, endTime]);

  return {
    startTimer,
    submitAnswer,
    recordHesitation,
    getResponseTime,
    getActiveSeconds,
    excludeSince,
    hesitationCount,
    isAnswered,
    startTime,
    endTime,
    getCurrentTimer
  };
};

/**
 * 用于页面导航时的时间追踪Hook
 */
export interface UsePageTrackingReturn {
  trackPageEnter: (pageName: string) => void;
  trackPageLeave: (pageName: string) => void;
  trackNavigation: (from: string, to: string) => void;
}

// 只依赖 trackEvent（它本身不会变），不依赖整个 timeTracker：那个对象每次渲染都是新的，
// 依赖它的函数每次渲染也变，页面里「进入时记一次」的 effect 就会每次渲染都记一组离开、进入
export const usePageTracking = (timeTracker?: UseTimeTrackingReturn): UsePageTrackingReturn => {
  const trackEvent = timeTracker?.trackEvent;
  const trackPageEnter = useCallback((pageName: string) => {
    if (trackEvent) {
      trackEvent('page_enter', 'navigation', {
        pageName,
        timestamp: new Date().toISOString(),
        url: typeof window !== 'undefined' ? window.location.pathname : undefined
      });
    }
  }, [trackEvent]);

  const trackPageLeave = useCallback((pageName: string) => {
    if (trackEvent) {
      trackEvent('page_leave', 'navigation', {
        pageName,
        timestamp: new Date().toISOString()
      });
    }
  }, [trackEvent]);

  const trackNavigation = useCallback((from: string, to: string) => {
    if (trackEvent) {
      trackEvent('navigation', 'router', {
        from,
        to,
        timestamp: new Date().toISOString()
      });
    }
  }, [trackEvent]);

  return useMemo(() => ({
    trackPageEnter,
    trackPageLeave,
    trackNavigation
  }), [trackPageEnter, trackPageLeave, trackNavigation]);
};

/**
 * 用于按钮点击等交互事件的Hook
 */
export interface UseInteractionTrackingReturn {
  trackButtonClick: (buttonId: string, buttonText?: string, additionalData?: any) => void;
  trackInputChange: (inputId: string, inputType: string, value?: any) => void;
  trackAudioPlay: (audioId: string, audioType: string) => void;
  trackSelectionChange: (selectionType: string, oldValue?: any, newValue?: any) => void;
}

export const useInteractionTracking = (timeTracker?: UseTimeTrackingReturn): UseInteractionTrackingReturn => {
  const trackEvent = timeTracker?.trackEvent;
  const trackButtonClick = useCallback((buttonId: string, buttonText?: string, additionalData?: any) => {
    if (trackEvent) {
      trackEvent('button_click', buttonId, {
        buttonText,
        timestamp: new Date().toISOString(),
        ...additionalData
      });
    }
  }, [trackEvent]);

  const trackInputChange = useCallback((inputId: string, inputType: string, value?: any) => {
    if (trackEvent) {
      trackEvent('input_change', inputId, {
        inputType,
        value: typeof value === 'string' ? value.substring(0, 100) : value, // 限制长度
        timestamp: new Date().toISOString()
      });
    }
  }, [trackEvent]);

  const trackAudioPlay = useCallback((audioId: string, audioType: string) => {
    if (trackEvent) {
      trackEvent('audio_play', audioId, {
        audioType,
        timestamp: new Date().toISOString()
      });
    }
  }, [trackEvent]);

  const trackSelectionChange = useCallback((selectionType: string, oldValue?: any, newValue?: any) => {
    if (trackEvent) {
      trackEvent('selection_change', selectionType, {
        oldValue,
        newValue,
        timestamp: new Date().toISOString()
      });
    }
  }, [trackEvent]);

  return useMemo(() => ({
    trackButtonClick,
    trackInputChange,
    trackAudioPlay,
    trackSelectionChange
  }), [trackButtonClick, trackInputChange, trackAudioPlay, trackSelectionChange]);
};

/**
 * 综合Hook - 包含所有时间追踪功能
 */
export interface UseComprehensiveTrackingReturn extends UseTimeTrackingReturn {
  pageTracking: UsePageTrackingReturn;
  interactionTracking: UseInteractionTrackingReturn;
  exerciseTimer: UseExerciseTimerReturn;
}

export const useComprehensiveTracking = (config: TimeTrackingConfig): UseComprehensiveTrackingReturn => {
  const timeTracking = useTimeTracking(config);
  const pageTracking = usePageTracking(timeTracking);
  const interactionTracking = useInteractionTracking(timeTracking);
  const exerciseTimer = useExerciseTimer();

  return {
    ...timeTracking,
    pageTracking,
    interactionTracking,
    exerciseTimer
  };
};

export default useTimeTracking;
