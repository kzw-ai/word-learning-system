import { useEffect, useRef, useState, useCallback } from 'react';
import { TimeTracker, TimeTrackingConfig, ExerciseData } from '@/utils/timeTracker';
import { activeNow } from '@/src/lib/activeClock';
import { useFollowingAway } from '@/src/context/LearningSessionContext';

export interface UseTimeTrackingReturn {
  /** 返回这条作答是否确实存进了服务器 */
  trackExercise: (exerciseData: ExerciseData) => Promise<boolean>;
  /** 返回服务器是否确认结束了会话 */
  endSession: (completed?: boolean) => Promise<boolean>;
}

/**
 * 主要的时间追踪Hook
 */
export const useTimeTracking = (config: TimeTrackingConfig): UseTimeTrackingReturn => {
  const trackerRef = useRef<TimeTracker | null>(null);
  // 追踪器建好之前的作答，连同作答时的身份与词：补发时只发给同一身份、同一个词的会话
  // resolve：把补发的结果交还给当初作答的地方（练习页据此决定要不要重传）
  const pendingExercisesRef = useRef<{ userId: string; wordId: number; exercise: ExerciseData; resolve: (saved: boolean) => void }[]>([]);
  const configRef = useRef(config);
  configRef.current = config;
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
    setLiveKey(`${config.userId}|${config.wordId}|${config.sessionKey ?? ''}|${config.moduleType}|${config.sessionType}`);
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

    return () => {
      // 组件卸载时结束追踪。dispose() 必须调用，否则旧实例被 document/window
      // 的监听器强引用而无法回收，还会在 beforeunload 时重复上报
      if (trackerRef.current) {
        trackerRef.current.endSession(configRef.current.isComplete?.({ userId: config.userId, wordId: config.wordId }) ?? true);
        trackerRef.current.dispose();
        trackerRef.current = null;
      }
      setLiveKey(null);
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
    return trackerRef.current.endSession(completed);
  }, []);

  return { trackExercise, endSession };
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

  // 页面切到后台时前台时钟会停，作答记录里的开始和结束时间仍用实际钟点。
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

  /** 从这道题开始到现在，页面在前台的秒数。交卷那一刻（判分要等之前）就读 */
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

export default useTimeTracking;
