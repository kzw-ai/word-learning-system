/**
 * 学习时间追踪工具类
 * 用于记录用户学习行为和时间数据，支持自适应学习算法
 */
import { getApiBaseUrl } from '@/src/lib/apiClient';
import { authenticatedFetch } from '@/src/lib/authClient';
import { getAuthHeaders } from '@/src/lib/authHeaders';
import { fetchWithTimeout } from '@/src/lib/fetchWithTimeout';
import { DEFAULT_IDLE_CAP_SECONDS, splitGap } from '@/utils/activeTime';

export interface TimeTrackingConfig {
  userId: string;
  wordId: number;
  moduleType: string; // 'entrance', 'character', 'word', 'collocation', 'sentence', 'exercise'
  sessionType: string; // 'learning', 'exercise', 'review', 'test'
  /**
   * 学习者在入口页对本词自评的 VKS 档位（A-E）。
   * 后端 learning_session.initial_level 早已就位，但此前前端从不发送，
   * 该列恒为 NULL，论文表 4.3 的头 5 个特征因此没有数据源。
   */
  initialLevel?: string;
  /** 照哪条推荐开始学的（adaptive_recommendation.id），后端据此算推荐效果 */
  recommendationId?: number;
  /**
   * 会话状态是否已从 localStorage 水合完毕。为 false 时 useTimeTracking 不创建
   * 追踪器——提前创建会先写出 initial_level 为 NULL 的幽灵会话。
   */
  ready?: boolean;
  /**
   * 页面卸载（或追踪器随身份、词重建）时这个会话算不算做完，不传就算。
   * owner 是这个会话的身份和词（追踪器重建时页面上已经换成新的了）。练习页有作答没存上时返回 false
   */
  // eslint-disable-next-line no-unused-vars -- 类型签名里的参数名
  isComplete?: (owner: { userId: string; wordId: number }) => boolean;
  /**
   * 两次操作之间最多算多少秒有效时长（见 utils/activeTime.ts），默认 DEFAULT_IDLE_CAP_SECONDS。
   * 内容多的页面（辨析页的英文讲解）设大一些。
   */
  idleCapSeconds?: number;
  /**
   * 同一个词的页面上换了内容、要另记一个会话时改变它（辨析页：目标词相同的两对用词对 ID 区分）
   */
  sessionKey?: string | number;
}

export interface LearningEvent {
  type: string;
  target?: string;
  data?: any;
  timestamp: Date;
  pageUrl?: string;
}

/** 这道题的用时（秒）：给了只算前台时间的用时就用它 */
const responseSeconds = (data: ExerciseData): number =>
  Math.max(0, data.responseTimeSeconds ?? (data.endTime.getTime() - data.startTime.getTime()) / 1000);

export interface ExerciseData {
  questionId: string;
  questionType: string;
  questionContent?: string;
  userAnswer: string;
  correctAnswer: string;
  isCorrect: boolean;
  startTime: Date;
  endTime: Date;
  /** 用时（秒），只算页面在前台的时间；没给时按结束减开始 */
  responseTimeSeconds?: number;
  hesitationCount?: number;
  confidenceLevel?: number;
  /** 同一道题的第几次作答（答错后再选、照着再写、一轮最后再考都算再一次）；复习日程只看第一次 */
  attemptCount?: number;
  /** 这次作答的编号，重传沿用同一个：服务器存好了、响应却丢了时，重传不会多记一条 */
  attemptId?: string;
}

export class TimeTracker {
  /** 待发送事件队列的长度上限，防止后端持续失败时无限堆积 */
  private static readonly MAX_QUEUED_EVENTS = 500;

  /** 用于判定「用户仍在活动」的 DOM 事件 */
  private static readonly ACTIVITY_EVENTS = ['mousedown', 'mousemove', 'keydown', 'scroll', 'wheel', 'touchstart'];

  // 监听器必须持有稳定引用才能被 removeEventListener 摘掉
  private readonly boundVisibilityChange = this.handleVisibilityChange.bind(this);
  private readonly boundUserActivity = this.handleUserActivity.bind(this);
  private readonly boundPageUnload = this.handlePageUnload.bind(this);

  /** 已开始结束（停止累计时长）。结束请求没确认时也不复位：再结束沿用第一次的请求体（见 endBody） */
  private ended: boolean = false;
  /** 服务器已确认结束：之后再调 endSession 直接返回，不会把做完的会话改写成未完成 */
  private endConfirmed: boolean = false;
  /** 在途的结束请求：这期间再调 endSession 等它的结果，不抢先答「结束了」 */
  private ending: Promise<boolean> | null = null;
  private endBody: string | null = null;
  private endKeepalive: boolean = false;
  /** 已随身份、词的变化被换下：不再重建会话、不再发作答（等待中的旧作答到这里就停） */
  private disposed: boolean = false;

  private sessionId: string;
  private startTime: Date;
  private activeTime: number = 0;
  private lastActiveTime: Date;
  private isActive: boolean = true;
  private events: LearningEvent[] = [];
  private config: TimeTrackingConfig;
  private apiBaseUrl: string;
  private batchEventTimer: NodeJS.Timeout | null = null;
  private disabled: boolean = false; // 未登录时停用网络上报，避免 401
  /** 会话是否已在后端建好；补写档位要等它，否则后端还查不到这个会话 */
  private sessionStarted: Promise<boolean> = Promise.resolve(false);

  /**
   * 交作答前确保会话建好了：上次没建成（断网、服务器出错，或建成了但响应丢了）就再建一次。
   * 以前只建一次，失败后每条作答都被后端以「会话不存在」拒绝，练习页的重传永远不成功。
   * 串在同一个 Promise 上，同时来的几条作答只重建一次；后端对同一会话的重复建立返回成功
   */
  private ensureSessionStarted(): Promise<boolean> {
    this.sessionStarted = this.sessionStarted.then(ok => ok || (!this.disposed && this.startSession()));
    return this.sessionStarted;
  }

  constructor(config: TimeTrackingConfig, apiBaseUrl: string = getApiBaseUrl()) {
    this.config = config;
    this.apiBaseUrl = apiBaseUrl.replace(/\/$/, '');
    this.sessionId = this.generateSessionId();
    this.startTime = new Date();
    this.lastActiveTime = new Date();
    // 在后台建的（切走以后请求才返回）：回到前台才开始算有效时长
    this.isActive = typeof document === 'undefined' || !document.hidden;
    // 未登录的访客也记录：后端凭访客 cookie 识别身份（见 src/lib/guestIdentity.ts）。
    // 此前没有 session_token 就整个停用，而注册登录又跑不通，结果线上一条学习数据都没有
    this.disabled = typeof window === 'undefined' || !config.userId;
    if (this.disabled) {
      console.info('⏸️ 身份尚未确定，学习时间追踪暂不上报');
    }

    this.initializeTracking();
  }

  private generateSessionId(): string {
    const timestamp = Date.now();
    const random = Math.random().toString(36).substr(2, 9);
    return `${this.config.userId}_${this.config.wordId}_${timestamp}_${random}`;
  }

  private initializeTracking() {
    // 页面可见性监听
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', this.boundVisibilityChange);

      // 用户活动监听
      TimeTracker.ACTIVITY_EVENTS.forEach(event => {
        document.addEventListener(event, this.boundUserActivity, true);
      });

      // 页面真正离开时结束会话。不用 beforeunload：练习页有作答没存上时会在 beforeunload 里
      // 请用户确认，用户选留下，会话却已经按「没做完」结束了，之后真做完也改不回来
      window.addEventListener('pagehide', this.boundPageUnload);
    }

    // 开始学习会话
    this.sessionStarted = this.startSession();

    // 设置批量事件发送定时器
    this.batchEventTimer = setInterval(() => {
      this.sendBatchEvents();
    }, 30000); // 每30秒发送一次批量事件
  }

  /**
   * 解绑全部监听器并停掉定时器。
   * 此前监听器用的是 .bind(this) 生成的匿名函数且从不移除，每次重建追踪器都会
   * 留下一个被 document/window 强引用的僵尸实例：它仍在处理每一次 mousemove，
   * 并会在 beforeunload 时把已正常结束的会话重新改写成 completed=false。
   */
  dispose() {
    this.disposed = true;
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', this.boundVisibilityChange);
      TimeTracker.ACTIVITY_EVENTS.forEach(event => {
        document.removeEventListener(event, this.boundUserActivity, true);
      });
      window.removeEventListener('pagehide', this.boundPageUnload);
    }

    if (this.batchEventTimer) {
      clearInterval(this.batchEventTimer);
      this.batchEventTimer = null;
    }
  }

  private async startSession(): Promise<boolean> {
    if (this.disabled) return false;
    try {
      const response = await authenticatedFetch('/api/learning/session/start', {
        method: 'POST',
        body: JSON.stringify({
          sessionId: this.sessionId,
          userId: this.config.userId,
          wordId: this.config.wordId,
          sessionType: this.config.sessionType,
          moduleType: this.config.moduleType,
          initialLevel: this.config.initialLevel,
          recommendationId: this.config.recommendationId,
          startTime: this.startTime.toISOString(),
          deviceType: this.getDeviceType()
        })
      });

      const result = await response.json();
      if (result.success) {
        console.log('✅ Time tracking session started:', this.sessionId);
        this.trackEvent('session_start', 'timetracker', {
          config: this.config,
          deviceType: this.getDeviceType()
        });
        return true;
      }
      console.error('❌ Failed to start session:', result.error);
    } catch (error) {
      console.error('❌ Failed to start session:', error);
    }
    return false;
  }

  /**
   * 会话建好之后才得知 VKS 档位时（换设备：本地没有这个词的档位，服务器状态晚到），
   * 把档位补写进当前会话。会话已带档位建立时什么也不做：初始档位不随之后的改动覆盖。
   * wordId 是这个档位所属的词，与本会话的词不同时不写。
   */
  public async setInitialLevel(level: string, wordId: number) {
    if (this.disabled || this.config.initialLevel || wordId !== this.config.wordId) return;
    this.config = { ...this.config, initialLevel: level };
    // 同 trackExercise：等建会话结束，不论成败都照发
    await this.sessionStarted;
    try {
      await authenticatedFetch('/api/learning/session/initial-level', {
        method: 'POST',
        body: JSON.stringify({ sessionId: this.sessionId, initialLevel: level })
      });
    } catch (error) {
      console.error('❌ Failed to set initial level:', error);
    }
  }

  /**
   * 记录学习事件
   */
  public trackEvent(eventType: string, target?: string, data?: any) {
    const event: LearningEvent = {
      type: eventType,
      target,
      data,
      timestamp: new Date(),
      pageUrl: typeof window !== 'undefined' ? window.location.pathname : undefined
    };
    
    this.events.push(event);
    
    console.log('📊 Event tracked:', eventType, target, data);
    
    // 立即发送重要事件
    if (['exercise_submit', 'module_complete', 'error', 'session_end'].includes(eventType)) {
      this.sendEvent(event);
    }
  }

  /**
   * 记录练习数据。返回是否确实存进了服务器：失败时练习页要留着这条作答，收尾时重传，
   * 不能当作已经存好（以前只打一行日志，断网时作答就这样丢了，页面还显示做完）
   */
  public async trackExercise(exerciseData: ExerciseData): Promise<boolean> {
    if (this.disabled) return false;
    // 会话在后端建好之前提交的作答会被拒（会话不存在）：先确保会话建好，没建成就重建。
    // 不论成败都照发：响应丢了不等于会话没建成，真没建成时后端会拒绝
    await this.ensureSessionStarted();
    // 等会话的时候追踪器已经换下（身份或词变了）：这条作答属于旧的词，不能发
    if (this.disposed) return false;
    try {
      const response = await authenticatedFetch('/api/learning/exercise/record', {
        method: 'POST',
        body: JSON.stringify({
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
          // 发出这次请求时的设备时间（重传每次都是新的）：服务器用它校正设备时钟，算出真正答完的时间
          sentAt: new Date().toISOString()
        })
      });

      const result = await response.json();
      if (response.ok && result.success) {
        console.log('✅ Exercise tracked:', exerciseData.questionId);
        this.trackEvent('exercise_recorded', 'exercise', {
          questionId: exerciseData.questionId,
          isCorrect: exerciseData.isCorrect,
          responseTime: responseSeconds(exerciseData)
        });
        return true;
      }
      console.error('❌ Failed to track exercise:', result.error);
      return false;
    } catch (error) {
      console.error('❌ Failed to track exercise:', error);
      return false;
    }
  }

  /** 把上次操作到 now 的间隔记进有效时长（最多一个上限），超出的部分记一条 idle_gap 事件 */
  private accrue(now: Date) {
    const capMs = (this.config.idleCapSeconds ?? DEFAULT_IDLE_CAP_SECONDS) * 1000;
    const { activeMs, idleMs } = splitGap(now.getTime() - this.lastActiveTime.getTime(), capMs);
    this.activeTime += activeMs;
    if (idleMs > 0) {
      this.trackEvent('idle_gap', 'document', {
        idleSeconds: Math.round(idleMs / 1000),
        capSeconds: capMs / 1000,
        lastActivityAt: this.lastActiveTime.toISOString(),
      });
    }
    this.lastActiveTime = now;
  }

  private handleVisibilityChange() {
    // 会话已结束（结束请求还没回来、组件还没卸载）：有效时长已经交了，不再累计、不再记 idle_gap
    if (this.ended) return;
    if (typeof document !== 'undefined') {
      if (document.hidden) {
        // 切到后台之前、最后一次操作之后的那段也算上（此前直接丢掉）
        if (this.isActive) this.accrue(new Date());
        this.isActive = false;
        this.trackEvent('page_blur', 'document');
      } else {
        this.isActive = true;
        this.lastActiveTime = new Date();
        this.trackEvent('page_focus', 'document');
      }
    }
  }

  private handleUserActivity() {
    if (this.isActive && !this.ended) {
      this.accrue(new Date());
    }
  }

  private handlePageUnload() {
    // 页面关掉（关标签页、刷新）：按页面说的算不算做完（练习页：这一轮收尾、作答都存上了才算），没说的按没做完。
    // 结束请求体在第一次结束时定下，关页面先到的话就以这次为准。keepalive：页面关掉后请求还能发完
    const completed = this.config.isComplete?.({ userId: this.config.userId, wordId: this.config.wordId }) ?? false;
    this.endSession(completed, { keepalive: true });
  }

  /**
   * 结束学习会话。返回服务器是否确认结束了；没确认（断网、服务器出错）时可以再调一次重试
   */
  public async endSession(completed: boolean = true, { keepalive = false }: { keepalive?: boolean } = {}): Promise<boolean> {
    // 已确认结束：幂等（僵尸实例的 pagehide 会重复调用，不能把做完的会话改写成未完成）
    if (this.endConfirmed) return true;
    // 结束请求还在路上：跟着那一次的结果走，不能抢先答「结束了」。这时页面要关了（pagehide），
    // 浏览器会掐掉在途的普通请求：补发一份同样内容的 keepalive 请求（后端重复结束只是写成同样的值）
    if (this.ending) {
      if (keepalive && !this.endKeepalive && this.endBody) {
        this.endKeepalive = true;
        void this.postEnd(this.endBody, true).catch(() => false);
      }
      return this.ending;
    }
    // 结束时间、时长在第一次结束时定下：没确认、再结束时（收尾重试、页面卸载）原样重发，
    // 不把等网络、停在小结页的时间算进去
    if (this.endBody === null) {
      this.ended = true;

      const endTime = new Date();
      // 最后一次操作到结束的那段（离开页面时不一定有操作）
      if (this.isActive) this.accrue(endTime);
      const totalDuration = Math.round((endTime.getTime() - this.startTime.getTime()) / 1000);
      const activeDuration = Math.round(this.activeTime / 1000);

      this.trackEvent('session_end', 'timetracker', {
        completed,
        totalDuration,
        activeDuration,
        eventCount: this.events.length
      });

      if (this.disabled) {
        if (this.batchEventTimer) {
          clearInterval(this.batchEventTimer);
          this.batchEventTimer = null;
        }
        this.endConfirmed = true;
        return true;
      }
      this.endBody = JSON.stringify({
        sessionId: this.sessionId,
        userId: this.config.userId,
        endTime: endTime.toISOString(),
        durationSeconds: totalDuration,
        activeTimeSeconds: activeDuration,
        completed,
        eventCount: this.events.length
      });
    }
    this.endKeepalive = keepalive;
    const endBody = this.endBody!;
    // 建会话的请求还在路上（页面一打开就翻走、单字词转页）：等它落库再结束，否则结束请求可能先到，
    // 后端查不到会话回 404，随后建成的会话永远没有结束时间。页面要关了（keepalive）不能等，照旧马上发
    const posting = keepalive
      ? this.postEnd(endBody, true)
      : this.sessionStarted.catch(() => false).then(() => this.postEnd(endBody, this.endKeepalive));
    this.ending = posting
      .catch(error => {
        console.error('❌ Failed to end session:', error);
        return false;
      })
      .then(confirmed => {
        this.ending = null;
        if (!confirmed) {
          // 服务器没确认结束：留着再结束一次的机会（练习页收尾再试一次，页面卸载时还会再调一次），用同一份请求体。
          // 以前不论成败都记成已结束，结束请求失败的会话就永远没有结束时间和时长
          return false;
        }
        this.endConfirmed = true;
        if (this.batchEventTimer) {
          clearInterval(this.batchEventTimer);
          this.batchEventTimer = null;
        }
        return true;
      });
    // 剩下的事件另外发，不等它：它挂住时练习页收尾会一直停在 SAVING。同样要等会话建好（事件接口也认会话），
    // 页面要关了（keepalive）就马上发
    if (keepalive) void this.sendBatchEvents({ keepalive: true });
    else void this.sessionStarted.catch(() => false).then(() => this.sendBatchEvents());
    return this.ending;
  }

  private async postEnd(body: string, keepalive: boolean): Promise<boolean> {
    const response = await authenticatedFetch('/api/learning/session/end', { method: 'POST', keepalive, body });
    const result = await response.json().catch(() => null);
    if (response.ok && result?.success) {
      console.log('✅ Session ended successfully:', this.sessionId);
      return true;
    }
    console.error('❌ Failed to end session:', result?.error);
    return false;
  }

  private async sendEvent(event: LearningEvent) {
    try {
      // 对于单个重要事件，可以考虑单独发送
      console.log('📤 Sending critical event:', event.type);
    } catch (error) {
      console.error('❌ Failed to send event:', error);
    }
  }

  private async sendBatchEvents({ keepalive = false }: { keepalive?: boolean } = {}) {
    // 身份还没定（停用）时不上报：没有身份的请求只会失败、退回队列，每 30 秒重来一次
    if (this.disabled) {
      this.events = [];
      return;
    }
    if (this.events.length === 0) return;

    const eventsToSend = [...this.events];
    this.events = [];

    try {
      console.log('📦 Sending batch events:', eventsToSend.length);
      
      // 带超时：挂住的请求不会一直占着（见 fetchWithTimeout）
      const response = await fetchWithTimeout(`${this.apiBaseUrl}/api/learning/events/batch`, {
        method: 'POST',
        keepalive,
        headers: { 'Content-Type': 'application/json', ...getAuthHeaders() },
        body: JSON.stringify({
          sessionId: this.sessionId,
          userId: this.config.userId,
          events: eventsToSend.map(e => ({
            type: e.type,
            target: e.target,
            data: e.data,
            pageUrl: e.pageUrl,
            timestamp: e.timestamp.toISOString()
          }))
        })
      });

      const result = await response.json();
      if (result.success) {
        console.log(`✅ Batch events sent: ${result.count} recorded`);
      } else {
        console.error('❌ Failed to send batch events:', result.error);
        // 发送失败则重新加回队列
        this.requeueFailed(eventsToSend);
      }
    } catch (error) {
      console.error('❌ Failed to send batch events:', error);
      // 网络错误也重新加回队列
      this.requeueFailed(eventsToSend);
    }
  }

  /**
   * 把发送失败的事件放回队列头部，并限制队列长度。
   * 后端持续报错时（如 5xx）定时器会不断重发，无上限会让队列无限膨胀。
   * 超出上限时丢弃最旧的事件——新事件对分析更有价值。
   */
  private requeueFailed(failedEvents: LearningEvent[]) {
    const merged = [...failedEvents, ...this.events];
    const overflow = merged.length - TimeTracker.MAX_QUEUED_EVENTS;

    if (overflow > 0) {
      console.warn(`⚠️ 事件队列超过 ${TimeTracker.MAX_QUEUED_EVENTS} 条上限，丢弃最旧的 ${overflow} 条`);
      this.events = merged.slice(overflow);
    } else {
      this.events = merged;
    }
  }

  private getDeviceType(): string {
    if (typeof navigator !== 'undefined') {
      if (/Mobi|Android/i.test(navigator.userAgent)) {
        return 'mobile';
      }
    }
    return 'web';
  }

  /**
   * 获取会话信息
   */
  public getSessionInfo() {
    const now = new Date();
    const duration = Math.round((now.getTime() - this.startTime.getTime()) / 1000);
    const activeDuration = Math.round(this.activeTime / 1000);

    return {
      sessionId: this.sessionId,
      startTime: this.startTime,
      duration,
      activeDuration,
      activeRate: duration > 0 ? activeDuration / duration : 0,
      eventCount: this.events.length,
      isActive: this.isActive
    };
  }

  /**
   * 手动更新配置（例如切换到不同模块）
   */
  public updateConfig(newConfig: Partial<TimeTrackingConfig>) {
    this.config = { ...this.config, ...newConfig };
    this.trackEvent('config_update', 'timetracker', newConfig);
  }
}

// 导出工具函数
export const createTimeTracker = (config: TimeTrackingConfig) => {
  return new TimeTracker(config);
};

export default TimeTracker;
