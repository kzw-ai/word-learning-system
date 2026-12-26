// 源文件：utils/timeTracker.ts（网页版）。RN 版：DOM 事件（visibilitychange/mouse/keyboard/beforeunload）
// 换成 AppState；v1 策略「App 在前台就算在学」，idle_gap 只在切后台时产生。后端协议不变。
import { AppState, type AppStateStatus } from 'react-native';
import { getApiBaseUrl } from './apiClient';
import { authenticatedFetch } from './authClient';
import { getActiveAuthUserId, getAuthEpoch, isAuthTransitioning } from './authHeaders';
import { DEFAULT_IDLE_CAP_SECONDS, splitGap } from './activeTime';
import {
  addToOutbox,
  canTrustForbidden,
  isAppRejection,
  noteRecordOutcome,
  recordOutcome,
  removeFromOutbox,
  type OutboxItem,
} from './answerOutbox';

export interface TimeTrackingConfig {
  userId: string;
  wordId: number;
  moduleType: string; // 'entrance', 'character', 'word', 'collocation', 'sentence', 'exercise'
  sessionType: string; // 'learning', 'exercise', 'review', 'test'
  initialLevel?: string;
  recommendationId?: number;
  /** 会话状态是否已水合完毕。false 时 useTimeTracking 不建追踪器。 */
  ready?: boolean;
  /** 两次操作之间最多算多少秒有效时长（见 activeTime.ts）。 */
  idleCapSeconds?: number;
  /** 同一个词换了内容要另记一个会话时改变它。 */
  sessionKey?: string | number;
  /** 页面卸载时这节算不算做完（练习页：有作答没存上就离开不算）。不给就算做完（同网页）。 */
  isComplete?: (owner: { userId: string; wordId: number }) => boolean;
}

export interface LearningEvent {
  type: string;
  target?: string;
  data?: any;
  timestamp: Date;
}

export interface ExerciseData {
  questionId: string;
  questionType: string;
  questionContent?: string;
  userAnswer: string;
  correctAnswer: string;
  isCorrect: boolean;
  startTime: Date;
  endTime: Date;
  hesitationCount?: number;
  confidenceLevel?: number;
  attemptCount?: number;
  /** 这次作答的编号，重传沿用同一个：服务器存好了、响应却丢了时，重传不会多记一条 */
  attemptId?: string;
  /** 只算 App 在前台的用时（秒，见 activeClock）；没有时按结束减开始 */
  responseTimeSeconds?: number;
  /** 听音选词、补部件、连词成句（不排复习，后端另存一张表）：当时的几个选项和选的那个 */
  extra?: { selectedAnswer: string; options: string[] };
}

/** 上报一次作答的结果。saved：服务器存上了；rejected：服务器明确拒收（重传也没用）；retryable：没送到或出错，要重传 */
export type RecordResult = 'saved' | 'rejected' | 'retryable';

/** 上报的单题用时：有前台用时就用它，不会是负数 */
export const responseSeconds = (data: ExerciseData): number =>
  Math.max(0, data.responseTimeSeconds ?? (data.endTime.getTime() - data.startTime.getTime()) / 1000);

export class TimeTracker {
  private static readonly MAX_QUEUED_EVENTS = 500;

  private sessionId: string;
  private startTime: Date;
  private activeTime = 0;
  private lastActiveTime: Date;
  private isActive = true;
  private events: LearningEvent[] = [];
  private config: TimeTrackingConfig;
  private apiBaseUrl: string;
  private batchEventTimer: ReturnType<typeof setInterval> | null = null;
  private disabled: boolean;
  private ended = false;
  // 服务器确认结束了：之后再调 endSession（卸载时还会调一次）直接返回，不把做完的会话改写成没做完
  private endConfirmed = false;
  // 结束请求还在路上：再调就跟着它的结果走
  private ending: Promise<boolean> | null = null;
  // 第一次结束时定下的结束时间、时长（请求体）：没确认、再结束时原样重发，不把等网络、停在小结页的时间算进去
  private endBody: string | null = null;
  // 判完分还没记进本机队列的作答（按作答先后）。前面的没记上（存储一时出错）时后面的也先不记：
  // 不然队列里只有后一条，补传时它先到服务器，第二次作答就被当成了第一次
  private unpersisted: ExerciseData[] = [];
  private persistedIds = new Set<string>();
  private persistTail: Promise<void> = Promise.resolve();
  private disposed = false;
  private readonly authEpoch: number;
  private sessionStarted: Promise<boolean> = Promise.resolve(false);
  // 建会话被服务器明确拒收（会话属于别人、身份对不上）：再建也没用，这节的作答按拒收处理
  private startRejected = false;
  private readonly boundAppState = this.handleAppState.bind(this);
  private subscription: { remove: () => void } | null = null;

  constructor(config: TimeTrackingConfig, apiBaseUrl: string = getApiBaseUrl()) {
    this.config = config;
    this.apiBaseUrl = apiBaseUrl.replace(/\/$/, '');
    this.sessionId = this.generateSessionId();
    this.startTime = new Date();
    this.lastActiveTime = new Date();
    this.isActive = AppState.currentState === 'active';
    this.authEpoch = getAuthEpoch();
    // 未登录也记录：后端凭 X-Guest-Id 识别访客身份。身份未确定或正处于认证切换过渡期时直接禁用，过渡结束后亦不得复活。
    this.disabled = !config.userId || isAuthTransitioning();
    if (this.disabled) {
      console.info('⏸️ 身份尚未确定或正在切换，学习时间追踪暂不上报');
      return;
    }
    this.initializeTracking();
  }

  /** 建这节会话的请求体：建会话、待传队列补传时重放（服务器对同一会话号幂等）都用它 */
  private sessionStartBody(): Record<string, unknown> {
    return {
      sessionId: this.sessionId,
      userId: this.config.userId,
      wordId: this.config.wordId,
      sessionType: this.config.sessionType,
      moduleType: this.config.moduleType,
      initialLevel: this.config.initialLevel,
      recommendationId: this.config.recommendationId,
      startTime: this.startTime.toISOString(),
      deviceType: 'mobile',
    };
  }

  private generateSessionId(): string {
    const timestamp = Date.now();
    const random = Math.random().toString(36).substr(2, 9);
    return `${this.config.userId}_${this.config.wordId}_${timestamp}_${random}`;
  }

  private initializeTracking() {
    this.subscription = AppState.addEventListener('change', this.boundAppState);
    this.sessionStarted = this.startSession();
    this.batchEventTimer = setInterval(() => {
      this.sendBatchEvents();
    }, 30000);
  }

  dispose() {
    this.disposed = true;
    this.subscription?.remove();
    this.subscription = null;
    if (this.batchEventTimer) {
      clearInterval(this.batchEventTimer);
      this.batchEventTimer = null;
    }
  }

  /** 校验认证未处于切换过渡期、认证代次与当前生效身份均未变化，clearAuth 一旦开始（无论新旧 tracker）即刻失效 */
  private isIdentityActive(): boolean {
    if (this.disabled || isAuthTransitioning()) return false;
    if (getAuthEpoch() !== this.authEpoch) return false;
    const active = getActiveAuthUserId();
    return active === null || active === this.config.userId;
  }

  private async startSession(): Promise<boolean> {
    if (this.disabled || this.disposed || !this.isIdentityActive()) return false;
    try {
      const response = await authenticatedFetch('/api/learning/session/start', {
        method: 'POST',
        expectedAuthEpoch: this.authEpoch,
        body: JSON.stringify(this.sessionStartBody()),
      });
      const result = await response.json().catch(() => null);
      // 只认后端自己的拒收（见 isAppRejection）；403 还要身份确认过才当真（见 canTrustForbidden）：钥匙串里的凭证可能属于别的账号
      if (!response.ok && isAppRejection(response.status, result, 'start')
        && (response.status !== 403 || canTrustForbidden(this.config.userId))) {
        this.startRejected = true;
        console.error('❌ Session start rejected:', response.status);
        return false;
      }
      if (response.ok && result?.success === true) {
        if (!this.disposed && this.isIdentityActive()) {
          this.trackEvent('session_start', 'timetracker', { config: this.config, deviceType: 'mobile' });
        }
        return true;
      }
      console.error('❌ Failed to start session:', result?.error ?? response.status);
    } catch (error) {
      console.error('❌ Failed to start session:', error);
    }
    return false;
  }

  /** 确认会话已在服务端建好；若首次启动因弱网失败，并发调用共享同一次重连（single-flight） */
  private async ensureSessionStarted(): Promise<boolean> {
    if (this.disabled || this.disposed || !this.isIdentityActive()) return false;
    const prev = this.sessionStarted;
    const ok = await prev;
    if (this.disposed || !this.isIdentityActive()) return false;
    if (ok) return true;
    if (this.startRejected) return false;
    // 仅当还没有其他并发调用替换掉失败的 promise 时才发起新的一次 startSession
    if (this.sessionStarted === prev) {
      this.sessionStarted = this.startSession();
    }
    const retried = await this.sessionStarted;
    return retried && !this.disposed && this.isIdentityActive();
  }

  /** 会话建好之后才得知 VKS 档位时补写。 */
  public async setInitialLevel(level: string, wordId: number) {
    if (this.disabled || this.disposed || !this.isIdentityActive() || this.config.initialLevel || wordId !== this.config.wordId) {
      return;
    }
    this.config = { ...this.config, initialLevel: level };
    if (!(await this.ensureSessionStarted())) return;
    if (this.disposed || !this.isIdentityActive()) return;
    try {
      await authenticatedFetch('/api/learning/session/initial-level', {
        method: 'POST',
        expectedAuthEpoch: this.authEpoch,
        body: JSON.stringify({ sessionId: this.sessionId, initialLevel: level }),
      });
    } catch (error) {
      console.error('❌ Failed to set initial level:', error);
    }
  }

  public trackEvent(eventType: string, target?: string, data?: any) {
    const now = new Date();
    // 连续前台操作时刷新活跃计时点，避免长练习被误截断成 90 秒
    const isActivity =
      eventType !== 'idle_gap' &&
      eventType !== 'app_blur' &&
      eventType !== 'app_focus' &&
      eventType !== 'session_start' &&
      eventType !== 'session_end';
    if (isActivity && this.isActive && !this.ended) {
      this.accrue(now);
    }
    const event: LearningEvent = { type: eventType, target, data, timestamp: now };
    this.events.push(event);
  }

  private buildRecord(exerciseData: ExerciseData) {
    return {
      sessionId: this.sessionId,
      userId: this.config.userId,
      questionId: exerciseData.questionId,
      questionType: exerciseData.questionType,
      questionContent: exerciseData.questionContent,
      userAnswer: exerciseData.userAnswer,
      correctAnswer: exerciseData.correctAnswer,
      isCorrect: exerciseData.isCorrect,
      startTime: exerciseData.startTime.toISOString(),
      endTime: exerciseData.endTime.toISOString(),
      responseTimeSeconds: responseSeconds(exerciseData),
      hesitationCount: exerciseData.hesitationCount || 0,
      confidenceLevel: exerciseData.confidenceLevel,
      attemptCount: exerciseData.attemptCount ?? 1,
      isFirstAttempt: (exerciseData.attemptCount ?? 1) === 1,
      attemptId: exerciseData.attemptId,
      ...exerciseData.extra,
      // 答题那一刻当地和 UTC 差几分钟（补传时也用当时的）：服务器把下次复习排到学习者当地那一天的清早
      tzOffset: exerciseData.endTime.getTimezoneOffset(),
    };
  }

  private outboxItem(exerciseData: ExerciseData): OutboxItem {
    return {
      attemptId: exerciseData.attemptId!,
      owner: this.config.userId,
      sessionStart: this.sessionStartBody(),
      record: this.buildRecord(exerciseData),
      savedAt: Date.now(),
    };
  }

  /** 服务器对这次作答有了最终答复：不用再记进本机（还没记的不记了，记了的删掉） */
  private settle(attemptId: string) {
    this.unpersisted = this.unpersisted.filter(item => item.attemptId !== attemptId);
    void removeFromOutbox(this.config.userId, attemptId);
  }

  /**
   * 判完分就把这次作答记进本机的待传队列（见 answerOutbox），不等网络：前面的作答还没存上、页面被关、
   * App 被系统回收时都不丢，下次打开由 AnswerOutboxFlusher 补传。按作答先后记：前面有没记上的先补记它，
   * 补不上这条也不记（见 unpersisted）。返回这条记上了没有
   */
  public persistExercise(exerciseData: ExerciseData): Promise<boolean> {
    const attemptId = exerciseData.attemptId;
    if (this.disabled || this.disposed || !this.isIdentityActive() || !attemptId) {
      return Promise.resolve(false);
    }
    if (this.persistedIds.has(attemptId)) return Promise.resolve(true);
    if (!this.unpersisted.some(item => item.attemptId === attemptId)) this.unpersisted.push(exerciseData);
    const owner = this.config.userId;
    const run = this.persistTail.then(async () => {
      while (this.unpersisted.length > 0) {
        const head = this.unpersisted[0];
        const headId = head.attemptId!;
        // 服务器已经答复过的（练习页直接发存上了）不用再记
        if (!recordOutcome(owner, headId) && !(await addToOutbox(this.outboxItem(head)))) return;
        this.unpersisted = this.unpersisted.filter(item => item !== head);
        this.persistedIds.add(headId);
      }
    });
    this.persistTail = run.catch(() => undefined);
    return run.then(
      () => this.persistedIds.has(attemptId),
      () => false
    );
  }

  /** 后台补传已经拿到这条的答复（练习页这边还没收到响应、或者超时了）：照它算 */
  private knownOutcome(attemptId: string | undefined): RecordResult | null {
    if (!attemptId) return null;
    const known = recordOutcome(this.config.userId, attemptId);
    if (!known) return null;
    this.settle(attemptId);
    return known;
  }

  /** 上报一次作答（结果见 RecordResult） */
  public async trackExercise(exerciseData: ExerciseData): Promise<RecordResult> {
    if (this.isActive && !this.ended) {
      this.accrue(new Date());
    }
    if (this.disabled || this.disposed || !this.isIdentityActive()) return 'retryable';
    const record = this.buildRecord(exerciseData);
    const owner = this.config.userId;
    const attemptId = exerciseData.attemptId;
    // 后台补传已经有了答复：照它算，不用再发。等本机、建会话、网络的时候后台也可能拿到答复，每一步之后再看一眼
    const known = this.knownOutcome(attemptId);
    if (known) return known;
    // 练习页判完分时已经记过（persistExercise）；这里再记一次兜底（同一个 attemptId 只记一次）
    if (attemptId) await this.persistExercise(exerciseData);
    if (!(await this.ensureSessionStarted())) {
      if (this.startRejected && attemptId && this.isIdentityActive()) {
        // 后台补传已经存上的照它算（noteRecordOutcome 不改写已存上的）
        noteRecordOutcome(owner, attemptId, 'rejected');
        return this.knownOutcome(attemptId) ?? 'rejected';
      }
      return this.knownOutcome(attemptId) ?? 'retryable';
    }
    if (this.disposed || !this.isIdentityActive()) return 'retryable';
    const knownBeforeSend = this.knownOutcome(attemptId);
    if (knownBeforeSend) return knownBeforeSend;
    try {
      const response = await authenticatedFetch('/api/learning/exercise/record', {
        method: 'POST',
        expectedAuthEpoch: this.authEpoch,
        // sentAt：发出这次请求时的设备时间（重传每次都是新的），服务器用它校正设备时钟、算出真正答完的时间
        body: JSON.stringify({ ...record, sentAt: new Date().toISOString() }),
      });
      const result = await response.json().catch(() => null);
      if (response.ok && result?.success === true) {
        if (attemptId) {
          noteRecordOutcome(owner, attemptId, 'saved');
          this.settle(attemptId);
        }
        return 'saved';
      }
      console.error('❌ Failed to track exercise:', result?.error ?? response.status);
      // 服务器明确拒收的（题不属于这节、会话不存在之类）重传也没用：从待传队列删掉，告诉练习页不用再重试，
      // 否则它一直排在前面，后面的作答都传不上、收尾也过不去。但它没存上：练习页不能按做完算
      // 等响应的时候换了身份：这次的拒收不一定是真拒收（可能是按新身份认的），不记、不删，留着重传
      if (isAppRejection(response.status, result, 'record') && (response.status !== 403 || canTrustForbidden(owner))
        && this.isIdentityActive()) {
        if (!attemptId) return 'rejected';
        // 后台补传已经存上的，不按这次的拒收算（noteRecordOutcome 不改写已存上的）
        noteRecordOutcome(owner, attemptId, 'rejected');
        return this.knownOutcome(attemptId) ?? 'rejected';
      }
      return this.knownOutcome(attemptId) ?? 'retryable';
    } catch (error) {
      console.error('❌ Failed to track exercise:', error);
      return this.knownOutcome(attemptId) ?? 'retryable';
    }
  }

  private accrue(now: Date) {
    const capMs = (this.config.idleCapSeconds ?? DEFAULT_IDLE_CAP_SECONDS) * 1000;
    const { activeMs, idleMs } = splitGap(now.getTime() - this.lastActiveTime.getTime(), capMs);
    this.activeTime += activeMs;
    if (idleMs > 0) {
      this.trackEvent('idle_gap', 'appstate', {
        idleSeconds: Math.round(idleMs / 1000),
        capSeconds: capMs / 1000,
        lastActivityAt: this.lastActiveTime.toISOString(),
      });
    }
    this.lastActiveTime = now;
  }

  private handleAppState(nextState: AppStateStatus) {
    if (this.ended) return;
    if (nextState === 'active') {
      if (this.isActive) return;
      this.isActive = true;
      this.lastActiveTime = new Date();
      this.trackEvent('app_focus', 'appstate');
    } else {
      // iOS 切后台会依次经过 inactive → background，仅首次失活时结算并上报，避免重复 app_blur
      if (!this.isActive) return;
      this.accrue(new Date());
      this.isActive = false;
      this.trackEvent('app_blur', 'appstate');
      void this.sendBatchEvents();
    }
  }

  /**
   * 结束会话；返回服务器是否确认结束。没确认（断网、出错）时留着再结束一次的机会：练习页收尾再点、页面卸载时都会再调。
   * 结束时间、时长在第一次调时定下，再调原样重发
   */
  public async endSession(completed: boolean = true): Promise<boolean> {
    if (this.endConfirmed) return true;
    if (this.ending) return this.ending;

    if (this.endBody === null) {
      this.ended = true;
      const endTime = new Date();
      if (this.isActive) this.accrue(endTime);
      const totalDuration = Math.round((endTime.getTime() - this.startTime.getTime()) / 1000);
      const activeDuration = Math.round(this.activeTime / 1000);

      this.trackEvent('session_end', 'timetracker', {
        completed,
        totalDuration,
        activeDuration,
        eventCount: this.events.length,
      });
      this.endBody = JSON.stringify({
        sessionId: this.sessionId,
        userId: this.config.userId,
        endTime: endTime.toISOString(),
        durationSeconds: totalDuration,
        activeTimeSeconds: activeDuration,
        completed,
        eventCount: this.events.length,
      });
    }

    if (this.disabled || !this.isIdentityActive()) {
      if (this.batchEventTimer) {
        clearInterval(this.batchEventTimer);
        this.batchEventTimer = null;
      }
      this.endConfirmed = true;
      return true;
    }
    const body = this.endBody;
    // 会话建好了就直接结束（卸载时紧接着 dispose，不能再经过 ensureSessionStarted，它见 dispose 了会放弃）；
    // 建会话失败过、页面还在（练习收尾）：先重建（同一会话号，服务器幂等）再结束
    const ending = this.sessionStarted
      .catch(() => false)
      .then(ok => (ok || this.disposed ? ok : this.ensureSessionStarted().catch(() => false)))
      .then(async started => {
        // 等待 session/start 期间若身份已切换，绝不携带新身份凭证发送旧账号的 end / batch
        if (!started || !this.isIdentityActive()) return false;
        // 剩下的事件另外发，不等它：它挂住时练习收尾、自评 Continue 会一直等（同网页）。
        // 放在会话确认建好之后：建会话失败过、刚重建的，早发就按旧的失败结果放弃了
        void this.sendBatchEvents();
        const response = await authenticatedFetch('/api/learning/session/end', {
          method: 'POST',
          expectedAuthEpoch: this.authEpoch,
          body,
        });
        const result = await response.json().catch(() => null);
        if (response.ok && result?.success === true) return true;
        console.error('❌ Failed to end session:', result?.error);
        return false;
      })
      .catch(error => {
        console.error('❌ Failed to end session:', error);
        return false;
      })
      .then(confirmed => {
        this.ending = null;
        // 没确认结束：留着再结束一次的机会（同一份请求体）。以前不论成败都记成已结束，失败的会话就永远没有结束时间和时长
        if (!confirmed) return false;
        this.endConfirmed = true;
        if (this.batchEventTimer) {
          clearInterval(this.batchEventTimer);
          this.batchEventTimer = null;
        }
        return true;
      });
    this.ending = ending;
    return ending;
  }

  private async sendBatchEvents() {
    if (this.disabled || this.events.length === 0 || !this.isIdentityActive()) return;
    const started = this.ended ? await this.sessionStarted : await this.ensureSessionStarted();
    if (!started || this.events.length === 0 || !this.isIdentityActive()) return;
    const eventsToSend = [...this.events];
    this.events = [];
    try {
      const response = await authenticatedFetch('/api/learning/events/batch', {
        method: 'POST',
        expectedAuthEpoch: this.authEpoch,
        body: JSON.stringify({
          sessionId: this.sessionId,
          userId: this.config.userId,
          events: eventsToSend.map(e => ({
            type: e.type,
            target: e.target,
            data: e.data,
            timestamp: e.timestamp.toISOString(),
          })),
        }),
      });
      const result = await response.json();
      if (!response.ok || result?.success !== true) {
        this.requeueFailed(eventsToSend);
      }
    } catch {
      this.requeueFailed(eventsToSend);
    }
  }

  private requeueFailed(failedEvents: LearningEvent[]) {
    const merged = [...failedEvents, ...this.events];
    const overflow = merged.length - TimeTracker.MAX_QUEUED_EVENTS;
    this.events = overflow > 0 ? merged.slice(overflow) : merged;
  }

  public getSessionInfo() {
    const now = new Date();
    const duration = Math.round((now.getTime() - this.startTime.getTime()) / 1000);
    let liveActiveMs = this.activeTime;
    if (this.isActive && !this.ended) {
      const capMs = (this.config.idleCapSeconds ?? DEFAULT_IDLE_CAP_SECONDS) * 1000;
      liveActiveMs += splitGap(now.getTime() - this.lastActiveTime.getTime(), capMs).activeMs;
    }
    const activeDuration = Math.round(liveActiveMs / 1000);
    return {
      sessionId: this.sessionId,
      startTime: this.startTime,
      duration,
      activeDuration,
      activeRate: duration > 0 ? activeDuration / duration : 0,
      eventCount: this.events.length,
      isActive: this.isActive,
    };
  }

  public updateConfig(newConfig: Partial<TimeTrackingConfig>) {
    this.config = { ...this.config, ...newConfig };
    this.trackEvent('config_update', 'timetracker', newConfig);
  }
}

export const createTimeTracker = (config: TimeTrackingConfig) => new TimeTracker(config);

export default TimeTracker;
