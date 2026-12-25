// 源文件：hooks/useTimeTracking.ts（网页版）。RN 版：TimeTracker 内部用 AppState，hook 结构照搬。
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { getAuthStateSnapshot, subscribeAuthState } from '@/lib/authHeaders';
import { TimeTracker, type TimeTrackingConfig, type ExerciseData, type RecordResult } from '@/lib/timeTracker';
import { useFollowingAway } from '@/context/LearningSessionContext';
import { activeNow } from '@/lib/activeClock';

export interface UseTimeTrackingReturn {
  isTracking: boolean;
  sessionInfo: any;
  trackEvent: (eventType: string, target?: string, data?: any) => void;
  /** 上报一次作答：saved 存上了，rejected 服务器明确拒收（不用重试，但没存上），retryable 要重传 */
  trackExercise: (exerciseData: ExerciseData) => Promise<RecordResult>;
  /** 判完分就把作答记进本机待传队列（不等网络）；追踪器没建好时返回 false */
  persistExercise: (exerciseData: ExerciseData) => Promise<boolean>;
  endSession: (completed?: boolean) => Promise<boolean>;
  updateConfig: (newConfig: Partial<TimeTrackingConfig>) => void;
}

export const useTimeTracking = (config: TimeTrackingConfig): UseTimeTrackingReturn => {
  const trackerRef = useRef<TimeTracker | null>(null);
  // 卸载时读最新的 isComplete（页面每次渲染传的新函数）
  const configRef = useRef(config);
  configRef.current = config;
  const [isTracking, setIsTracking] = useState(false);
  const [sessionInfo, setSessionInfo] = useState<any>(null);
  const { authEpoch, transitioning: authTransitioning } = useSyncExternalStore(
    subscribeAuthState,
    getAuthStateSnapshot,
    getAuthStateSnapshot
  );
  // 这一页正被带去另一步（服务器位置刚并进来、还没跳过去）：先不建会话，跳走了就不会多出一条极短、按完成结束的
  // 会话；没跳成（守卫解除）再建（同网页）
  const followingAway = useFollowingAway(config.wordId, config.moduleType);
  // 已经在计的这一页（同一身份、同一个词、同一步）被带去另一步：不中途结束它（跳走时卸载自然结束，没跳成就接着计，
  // 不拆成两条），只是不新建（同网页）
  const trackingKey = `${config.userId}|${config.wordId}|${config.sessionKey ?? ''}|${config.moduleType}|${config.sessionType}`;
  const [liveKey, setLiveKey] = useState<string | null>(null);
  const ready = config.ready !== false && (!followingAway || liveKey === trackingKey);

  useEffect(() => {
    // 等会话状态水合完毕且认证切换过渡彻底结束再建追踪器；
    // 依赖 authEpoch 确保即便 React 批量合并了快速 false->true->false 过渡，旧代次 tracker 也会重建。
    if (!ready || authTransitioning) return;

    trackerRef.current = new TimeTracker(config);
    setIsTracking(true);
    setLiveKey(`${config.userId}|${config.wordId}|${config.sessionKey ?? ''}|${config.moduleType}|${config.sessionType}`);

    const interval = setInterval(() => {
      if (trackerRef.current) setSessionInfo(trackerRef.current.getSessionInfo());
    }, 5000);

    return () => {
      const tracker = trackerRef.current;
      if (tracker) {
        const completed = configRef.current.isComplete?.({ userId: config.userId, wordId: config.wordId }) ?? true;
        // 结束请求没确认（断网、出错，或者正在路上的那次随后失败）：再试一次
        void tracker.endSession(completed).then(ok => (ok ? ok : tracker.endSession(completed)));
        tracker.dispose();
        trackerRef.current = null;
      }
      setIsTracking(false);
      setLiveKey(null);
      clearInterval(interval);
    };
  }, [config.userId, config.wordId, config.sessionKey, config.moduleType, config.sessionType, ready, authTransitioning, authEpoch]);

  // 追踪器建好之后档位才到：补写进当前会话。
  useEffect(() => {
    if (trackerRef.current && config.initialLevel) {
      trackerRef.current.setInitialLevel(config.initialLevel, config.wordId);
    }
  }, [config.initialLevel, config.wordId]);

  const trackEvent = useCallback((eventType: string, target?: string, data?: any) => {
    if (trackerRef.current) trackerRef.current.trackEvent(eventType, target, data);
  }, []);

  // 不在 hook 层另存待发队列：追踪器尚未就绪时直接返回 retryable，由调用方（exercise.tsx）单一队列负责重传，杜绝重复提交
  const trackExercise = useCallback(async (exerciseData: ExerciseData): Promise<RecordResult> => {
    if (!trackerRef.current) return 'retryable';
    return trackerRef.current.trackExercise(exerciseData);
  }, []);

  const persistExercise = useCallback((exerciseData: ExerciseData): Promise<boolean> => {
    if (!trackerRef.current) return Promise.resolve(false);
    return trackerRef.current.persistExercise(exerciseData);
  }, []);

  const endSession = useCallback(async (completed: boolean = true) => {
    if (!trackerRef.current) return false;
    const confirmed = await trackerRef.current.endSession(completed);
    if (confirmed) setIsTracking(false);
    return confirmed;
  }, []);

  const updateConfig = useCallback((newConfig: Partial<TimeTrackingConfig>) => {
    if (trackerRef.current) trackerRef.current.updateConfig(newConfig);
  }, []);

  return { isTracking, sessionInfo, trackEvent, trackExercise, persistExercise, endSession, updateConfig };
};

export interface UseExerciseTimerReturn {
  startTimer: () => void;
  submitAnswer: () => void;
  recordHesitation: () => void;
  getResponseTime: () => number;
  /** 从这道题开始到现在，App 在前台的秒数（见 activeClock）。交卷那一刻（判分要等之前）就读 */
  getActiveSeconds: () => number;
  /** 从前台读数 mark 到现在这段不算进这道题的用时（等判分、等数据的时间） */
  excludeSince: (mark: number) => void;
  /** 这道题改选了几次；改选的那一刻就算上，不等画出来 */
  getHesitationCount: () => number;
  isAnswered: boolean;
  startTime: Date | null;
  endTime: Date | null;
  getCurrentTimer: () => number;
}

/** 练习题计时：只存起止时间，用时现算，避免每秒重渲染。 */
export const useExerciseTimer = (): UseExerciseTimerReturn => {
  const [startTime, setStartTime] = useState<Date | null>(null);
  const [endTime, setEndTime] = useState<Date | null>(null);
  const hesitationsRef = useRef(0);
  const [isAnswered, setIsAnswered] = useState(false);

  // 这道题开始时前台时钟的读数：用时只算 App 在前台的时间。开始时间本身照实记（作答记录里的开始、结束是钟点）
  const activeStartRef = useRef<number | null>(null);

  const startTimer = useCallback(() => {
    const now = new Date();
    activeStartRef.current = activeNow();
    setStartTime(now);
    setEndTime(null);
    hesitationsRef.current = 0;
    setIsAnswered(false);
  }, []);

  const recordHesitation = useCallback(() => {
    hesitationsRef.current += 1;
  }, []);

  const getHesitationCount = useCallback(() => hesitationsRef.current, []);

  const submitAnswer = useCallback(() => {
    if (!isAnswered && startTime) {
      const now = new Date();
      setEndTime(now);
      setIsAnswered(true);
    }
  }, [isAnswered, startTime]);

  const getResponseTime = useCallback((): number => {
    if (startTime && endTime) return (endTime.getTime() - startTime.getTime()) / 1000;
    return 0;
  }, [startTime, endTime]);

  const getCurrentTimer = useCallback((): number => {
    if (!startTime) return 0;
    const end = endTime ?? new Date();
    return Math.round((end.getTime() - startTime.getTime()) / 100) / 10;
  }, [startTime, endTime]);

  const getActiveSeconds = useCallback((): number =>
    activeStartRef.current === null ? 0 : Math.max(0, (activeNow() - activeStartRef.current) / 1000), []);

  const excludeSince = useCallback((mark: number) => {
    if (activeStartRef.current !== null) activeStartRef.current += Math.max(0, activeNow() - mark);
  }, []);

  return {
    startTimer,
    submitAnswer,
    recordHesitation,
    getResponseTime,
    getActiveSeconds,
    excludeSince,
    getHesitationCount,
    isAnswered,
    startTime,
    endTime,
    getCurrentTimer,
  };
};

export interface UseComprehensiveTrackingReturn extends UseTimeTrackingReturn {
  exerciseTimer: UseExerciseTimerReturn;
}

export const useComprehensiveTracking = (config: TimeTrackingConfig): UseComprehensiveTrackingReturn => {
  const timeTracking = useTimeTracking(config);
  const exerciseTimer = useExerciseTimer();
  return { ...timeTracking, exerciseTimer };
};

export default useTimeTracking;
