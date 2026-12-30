/**
 * 学习时间追踪工具类
 * 用于记录用户学习行为和时间数据，支持自适应学习算法
 */
import { getApiBaseUrl } from '@/src/lib/apiClient';
import { authenticatedFetch } from '@/src/lib/authClient';
import { getAuthHeaders } from '@/src/lib/authHeaders';
import { noteRejectedRequest } from '@/src/lib/loginCheck';
import { fetchWithTimeout } from '@/src/lib/fetchWithTimeout';
import { isIdentityCurrent } from '@/src/context/LearningContext';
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
  /** 答题那一刻当地和 UTC 差几分钟（endTime.getTimezoneOffset()）。答的时候就记下：没发出去、换了时区再重传时，现算的是新地方的 */
  tzOffset: number;
  /** 用时（秒），只算页面在前台的时间；没给时按结束减开始 */
  responseTimeSeconds?: number;
  hesitationCount?: number;
  confidenceLevel?: number;
  /** 同一道题的第几次作答（答错后再选、照着再写、一轮最后再考都算再一次）；复习日程只看第一次 */
  attemptCount?: number;
  /** 这次作答的编号，重传沿用同一个：服务器存好了、响应却丢了时，重传不会多记一条 */
  attemptId?: string;
  /** 听音选词、连词成句（不排复习，后端另存一张表）：当时的几个选项和选的那个 */
  extra?: { selectedAnswer: string; options: string[] };
  /** 五级的打整词：点了「给第一个字」没有 */
  hintUsed?: boolean;
  contentVersion?: string;
}

/** 建好追踪器以后还能改的配置：会话归属的几项（身份、词、模块、会话类型、推荐）和档位（走 setInitialLevel）不在里面，
 * 见 TimeTracker.updateConfig */
export type TrackerConfigUpdate = Omit<Partial<TimeTrackingConfig>,
  'userId' | 'wordId' | 'moduleType' | 'sessionType' | 'recommendationId' | 'initialLevel'>;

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
  private readonly startFields: Pick<TimeTrackingConfig, 'userId' | 'wordId' | 'sessionType' | 'moduleType' | 'recommendationId'>;
  private apiBaseUrl: string;
  private batchEventTimer: NodeJS.Timeout | null = null;
  /** 在途的事件上报（定时的、结束流程的、关页面的）：页面取消整页加载以后要等它们结算再补发（见 recoverAfterStop） */
  private batchesInFlight = new Set<Promise<void>>();
  /**
   * 还可能有请求在路上的追踪器：用着的，和换下以后还有请求在途、或者正在补发的（见 releaseIfIdle）。
   * window.stop() 掐掉的是整个页面文档的请求，之前离开的页面留下的收尾请求也在里面：都要补发（见 recoverAllAfterStop）
   */
  private static live = new Set<TimeTracker>();
  /** window.stop() 之后补发的几轮：每轮先等在途的请求都结算，再看还缺什么（见 runRecovery） */
  private static readonly RECOVERY_DELAYS_MS = [0, 3_000, 10_000];
  /** 正在补发；补发期间又被掐了一次（又一次 window.stop()）：这一遍完了再来一遍 */
  private recovering: boolean = false;
  private recoverAgain: boolean = false;
  private disabled: boolean = false; // 未登录时停用网络上报，避免 401
  /** 会话已在后端建好（补写档位、作答、事件、结束都要等它，否则后端还查不到这个会话） */
  private started: boolean = false;
  /** 在途的建会话请求：这期间来的作答、定时器、结束都等这一次，不各自再发 */
  private startInFlight: Promise<boolean> | null = null;
  /** 建好会话以后才得知的档位还没确认写进服务器（见 setInitialLevel、flushInitialLevel） */
  private levelUnsent: boolean = false;
  /** 在途的补写档位请求：同时来的几次共用它（普通请求、keepalive 请求各一个） */
  private levelInFlight: Promise<void> | null = null;
  // keepalive 的在途补写，和它发出时会话是否已确认建好：建好之前发的可能先于建会话到达、注定 404
  private levelKeepaliveInFlight: { sending: Promise<void>; afterStart: boolean } | null = null;
  /** 结束时的档位补写（等在途那次、没写成再补一次，跨两次请求）：整段算在途，中间的空当里不算没事（见 releaseIfIdle） */
  private levelEndInFlight: Promise<void> | null = null;
  /** 补写进行中又有一次结束（练习页第一次结束没确认、再结束一次）：这一遍完了档位还没写上就再补一遍 */
  private levelEndAgain: boolean = false;
  /** 建追踪器时所在的页面：会话的开始、结束事件记它（卸载时才重建、才结束的，那时地址已经是下一页） */
  private readonly sessionPageUrl: string | undefined;

  /** 发一次建会话请求；正在建的就等那一次（同时来的几条只发一次）。后端对同一会话的重复建立返回成功 */
  private startAttempt(): Promise<boolean> {
    if (this.started) return Promise.resolve(true);
    if (this.startInFlight) return this.startInFlight;
    // 这一页的身份已经不是共用凭证代表的身份（别的标签页换了号、退出了）：发了也会被后端以 403 拒绝，不发
    if (!isIdentityCurrent(this.startFields.userId)) return Promise.resolve(false);
    const attempt = this.startSession().then(ok => {
      if (ok) this.started = true;
      return ok;
    });
    this.startInFlight = attempt;
    void attempt.then(() => {
      if (this.startInFlight === attempt) this.startInFlight = null;
      this.releaseIfIdle();
    });
    return attempt;
  }

  /**
   * 确保会话建好了：上次没建成（断网、服务器出错，或建成了但响应丢了）就再建一次。
   * 以前只建一次，失败后每条作答都被后端以「会话不存在」拒绝，练习页的重传永远不成功。
   * 已经换下（dispose）的不再建。换了身份的旧追踪器不发（startAttempt 先核对身份；后端也会以 403 拒绝）
   */
  private ensureSessionStarted(): Promise<boolean> {
    if (this.started) return Promise.resolve(true);
    if (this.startInFlight) return this.startInFlight;
    if (this.disposed || this.disabled) return Promise.resolve(false);
    return this.startAttempt();
  }

  /**
   * 结束会话前确保会话建好。能不能建在调用 endSession 的这一刻判断：页面卸载时先结束、再 dispose，结束流程里的
   * 重建不能被随后的 dispose 拦掉（以前在 then 里判断，停留不到 30 秒就离开的页面会话照样没建成、时长和事件全丢）。
   * 接手的是一次在途的建会话请求、它又失败了（弱网下离开页面以后才超时，或者服务器建好了、响应丢了）：
   * 再建一次，只一次（服务器已经建好的会答「已经建过」）
   */
  private ensureSessionForEnd(afterDispose: boolean = false): Promise<boolean> {
    if (this.started) return Promise.resolve(true);
    // afterDispose：换下之前就开始了的结束，被页面的 window.stop() 掐断，补发时照样重建（见 recoverAfterStop）
    if ((this.disposed && !afterDispose) || this.disabled) return Promise.resolve(false);
    const joined = this.startInFlight !== null;
    const first = this.startAttempt();
    return joined ? first.then(ok => ok || this.startAttempt()) : first;
  }

  constructor(config: TimeTrackingConfig, apiBaseUrl: string = getApiBaseUrl()) {
    this.config = config;
    this.apiBaseUrl = apiBaseUrl.replace(/\/$/, '');
    this.sessionId = this.generateSessionId();
    this.startTime = new Date();
    this.sessionPageUrl = typeof window !== 'undefined' ? window.location.pathname : undefined;
    // 建会话请求里的这几项在建追踪器时定下：之后 updateConfig 改了也不变（自评页提交时把模块改成下一步，
    // 重建的会话就会被记成字页、词页）
    this.startFields = {
      userId: config.userId,
      wordId: config.wordId,
      sessionType: config.sessionType,
      moduleType: config.moduleType,
      recommendationId: config.recommendationId
    };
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
    // 停用的不发请求，window.stop() 掐不到它的什么
    if (!this.disabled) TimeTracker.live.add(this);
  }

  private generateSessionId(): string {
    const timestamp = Date.now();
    const random = Math.random().toString(36).slice(2, 11);
    // 编号里不带身份：会话编号会写进日志，访客编号是凭证（见 src/lib/selfPath.ts）
    return `study_${this.config.wordId}_${timestamp}_${random}`;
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
    void this.ensureSessionStarted();

    // 每 30 秒发一批事件。会话第一次没建成（弱网）就先再建一次：以前只有交作答时才重建，字、词、搭配、例句、
    // 自评、辨析页这一趟的事件一直 404、结束会话也 404，学习时长整段丢失（同 App）。还是没建成就先不发，留在队列里。
    // 身份还没定（停用）不用定时
    if (this.disabled) return;
    this.batchEventTimer = setInterval(() => {
      if (!this.canFlushPeriodically()) return;
      void this.ensureSessionStarted().then(ok => {
        // 等会话的时候开始结束了：同下，不抢先用普通请求把最后一批事件发走
        if (!ok || !this.canFlushPeriodically()) return;
        void this.flushInitialLevel();
        return this.sendBatchEvents();
      });
    }, 30000);
  }

  /**
   * 定时器能不能发事件、补写档位：结束请求在路上时不能（剩下的归结束流程发，页面关掉时它改用 keepalive，
   * 定时器抢先用普通请求发走就没了），已确认结束、已换下的也不用；结束没得到确认、页面还开着的照常发
   * （网络恢复以后退回队列的事件、没写上的档位还有机会）
   */
  private canFlushPeriodically(): boolean {
    return !this.disposed && !this.disabled && !this.endConfirmed && this.ending === null;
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
    this.releaseIfIdle();
  }

  private hasInFlight(): boolean {
    return this.startInFlight !== null || this.ending !== null || this.batchesInFlight.size > 0
      || this.levelInFlight !== null || this.levelKeepaliveInFlight !== null || this.levelEndInFlight !== null;
  }

  /** 换下了、没有请求在途、也没在补发：之后的 window.stop() 掐不到它的请求，不再留着 */
  private releaseIfIdle(): void {
    if (this.disposed && !this.recovering && !this.hasInFlight()) TimeTracker.live.delete(this);
  }

  private async startSession(): Promise<boolean> {
    if (this.disabled) return false;
    try {
      const response = await authenticatedFetch('/api/learning/session/start', {
        method: 'POST',
        body: JSON.stringify({
          sessionId: this.sessionId,
          ...this.startFields,
          initialLevel: this.config.initialLevel,
          startTime: this.startTime.toISOString(),
          deviceType: this.getDeviceType()
        })
      });

      const result = await response.json();
      if (result.success) {
        console.log('✅ Time tracking session started:', this.sessionId);
        // 时间记成会话开始的时刻：第一次没建成、过一阵重建成功时，这条不能排在这期间的事件后面
        this.trackEvent('session_start', 'timetracker', {
          config: this.config,
          deviceType: this.getDeviceType()
        }, { timestamp: this.startTime, pageUrl: this.sessionPageUrl });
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
    // 记下「还没写进服务器」，补写成功才清：会话可能其实已经建好、只是响应丢了，那样之后重建只会得到「已经建过」，
    // 不会写进建会话请求里新带的档位。这次没建成、没写成的，等定时器、作答、结束时会话建好了再补写
    this.levelUnsent = true;
    if (!(await this.ensureSessionStarted())) return;
    // 等会话的时候页面可能要关了（结束改用 keepalive）：补写也跟着用 keepalive
    const sending = this.flushInitialLevel({ keepalive: this.endKeepalive });
    // 已经开始结束了才到的档位：结束时的补写看过了、没有要补的，早退出了，结束确认后定时器也停了。这一次没写成就没人再补：
    // 交给结束时的补写接手（等这一次，没写成再补一次）
    if (this.ended) this.startLevelFlushForEnd();
    await sending;
  }

  /**
   * 补写还没确认写进服务器的档位。后端只在档位还空着时写，重复发无妨；正在补写的就等那一次。
   * 这一页的身份已经不是共用凭证代表的身份（别的标签页换了号）时先不发：发了也被拒，换回原身份以后再补。
   * 被拒（403）也不算写完：可能正是换号的那一阵，之后还要再补
   */
  private flushInitialLevel({ keepalive = false }: { keepalive?: boolean } = {}): Promise<void> {
    if (!this.levelUnsent || !this.config.initialLevel || this.disabled) return Promise.resolve();
    if (!keepalive && this.levelInFlight) return this.levelInFlight;
    // keepalive 的在途就等它：普通请求在途时仍可以再发一次 keepalive（页面要关了，普通请求可能被掐掉）。
    // 在途的那次是会话确认建好之前发的、现在已经建好：不等它（它可能 404），再发一次
    const keepaliveInFlight = this.levelKeepaliveInFlight;
    if (keepalive && keepaliveInFlight && (keepaliveInFlight.afterStart || !this.started)) return keepaliveInFlight.sending;
    if (!isIdentityCurrent(this.startFields.userId)) return Promise.resolve();
    const level = this.config.initialLevel;
    const sending = (async () => {
      try {
        const response = await authenticatedFetch('/api/learning/session/initial-level', {
          method: 'POST',
          keepalive,
          // userId 同其他追踪请求：只在开发期（ALLOW_USER_ID_PARAM）被后端采用，正式环境只认凭证
          body: JSON.stringify({ sessionId: this.sessionId, userId: this.startFields.userId, initialLevel: level })
        });
        // 写成了，或者档位本身不合法（再发也一样）：不再补写
        if (response.ok || response.status === 400) this.levelUnsent = false;
      } catch (error) {
        console.error('❌ Failed to set initial level:', error);
      }
    })();
    if (keepalive) {
      this.levelKeepaliveInFlight = { sending, afterStart: this.started };
      void sending.then(() => {
        if (this.levelKeepaliveInFlight?.sending === sending) this.levelKeepaliveInFlight = null;
        this.releaseIfIdle();
      });
    } else {
      this.levelInFlight = sending;
      void sending.then(() => {
        if (this.levelInFlight === sending) this.levelInFlight = null;
        this.releaseIfIdle();
      });
    }
    return sending;
  }

  /**
   * 结束时补写档位：正在补写的就等它，它没写成（离开页面以后才失败）就再补一次，只一次；页面要关了用 keepalive。
   * 只接手在途那次的话，它之后失败了，追踪器已经卸载，档位就永远空着
   */
  private startLevelFlushForEnd(): void {
    if (this.levelEndInFlight) {
      this.levelEndAgain = true;
      return;
    }
    // 跑完就在同一处清掉（不另排一个回调）：判断「不再补」和清掉之间不能有空当，不然那时来的一次结束会被吞掉
    // 先声明再赋值：finally 在第一次 await 之后才跑，那时 flushing 已经有值
    let flushing: Promise<void> | null = null;
    flushing = (async () => {
      try {
        do {
          this.levelEndAgain = false;
          await this.flushInitialLevelForEnd().catch(() => undefined);
        } while (this.levelEndAgain && this.levelUnsent);
      } finally {
        this.levelEndAgain = false;
        if (this.levelEndInFlight === flushing) this.levelEndInFlight = null;
        this.releaseIfIdle();
      }
    })();
    this.levelEndInFlight = flushing;
  }

  private async flushInitialLevelForEnd() {
    // 页面要关了（keepalive）不等在途的普通请求（它可能随页面一起被掐掉），马上用 keepalive 发
    if (this.levelInFlight && !this.endKeepalive) await this.levelInFlight;
    await this.flushInitialLevel({ keepalive: this.endKeepalive });
  }

  /**
   * 记录学习事件
   */
  public trackEvent(eventType: string, target?: string, data?: any,
                    { timestamp = new Date(), pageUrl }: { timestamp?: Date; pageUrl?: string } = {}) {
    // 身份还没定（停用）：不上报，也不攒
    if (this.disabled) return;
    const event: LearningEvent = {
      type: eventType,
      target,
      data,
      timestamp,
      pageUrl: pageUrl ?? (typeof window !== 'undefined' ? window.location.pathname : undefined)
    };
    
    this.events.push(event);
    // 会话一直建不成时定时器不发事件，队列只进不出：同样限长（以前只在发送失败退回队列时限）
    if (this.events.length > TimeTracker.MAX_QUEUED_EVENTS) {
      this.events = this.events.slice(this.events.length - TimeTracker.MAX_QUEUED_EVENTS);
    }
    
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
    if (await this.ensureSessionStarted()) void this.flushInitialLevel({ keepalive: this.endKeepalive });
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
          contentVersion: exerciseData.contentVersion,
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
          ...(exerciseData.hintUsed === undefined ? {} : { hintUsed: exerciseData.hintUsed }),
          // 服务器据此把下次复习排到学习者当地那一天的清早
          tzOffset: exerciseData.tzOffset,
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
   * 结束学习会话。返回服务器是否确认结束了；没确认（断网、服务器出错）时可以再调一次重试。
   * afterDispose 只给 window.stop() 之后的补发用（runRecovery）：换下以后也重建会话，页面别传
   */
  public async endSession(
    completed: boolean = true,
    { keepalive = false, afterDispose = false }: { keepalive?: boolean; afterDispose?: boolean } = {}
  ): Promise<boolean> {
    // 已确认结束：幂等（僵尸实例的 pagehide 会重复调用，不能把做完的会话改写成未完成）。
    // 结束之后才记的事件（自评提交后的跳转、练习收尾以后的点击）、还没写上的档位再发一次：定时器已停，站内离开、
    // 关页面都会走到这里，之后没有机会了。关页面用 keepalive
    if (this.endConfirmed) {
      void this.sendBatchEvents({ keepalive });
      void this.flushInitialLevel({ keepalive });
      return true;
    }
    // 结束请求还在路上：跟着那一次的结果走，不能抢先答「结束了」。这时页面要关了（pagehide），
    // 浏览器会掐掉在途的普通请求：补发一份同样内容的 keepalive 请求（后端重复结束只是写成同样的值）
    if (this.ending) {
      if (keepalive && !this.endKeepalive && this.endBody) {
        this.endKeepalive = true;
        void this.postEnd(this.endBody, true).catch(() => false);
        // 会话已经建好：还没发出去的事件、还没补写的档位也改用 keepalive 马上发（原先安排的那次页面关掉以后就没机会了）。
        // 还没建好就不抢先发：会先于建会话到达、被 404 退回队列，那时结束已经确认、再没有发送的机会
        if (this.started) {
          void this.sendBatchEvents({ keepalive: true });
          void this.flushInitialLevel({ keepalive: true });
        }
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
      }, { pageUrl: this.sessionPageUrl });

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
    // 后端查不到会话回 404，随后建成的会话永远没有结束时间。第一次没建成就再建一次（页面卸载时也建：这是 dispose
    // 之前调的）。还是没建成就不发结束（只会 404 或再等一次超时），算没确认，之后再结束时重来。
    // 页面要关了（keepalive）不能等，照旧马上发
    const sessionReady = keepalive ? null : this.ensureSessionForEnd(afterDispose).catch(() => false);
    const posting = sessionReady
      ? sessionReady.then(ok => {
        if (!ok) return false;
        this.startLevelFlushForEnd();
        return this.postEnd(endBody, this.endKeepalive);
      })
      : this.postEnd(endBody, true);
    this.ending = posting
      .catch(error => {
        console.error('❌ Failed to end session:', error);
        return false;
      })
      .then(confirmed => {
        this.ending = null;
        if (!confirmed) {
          this.releaseIfIdle();
          // 服务器没确认结束：留着再结束一次的机会（练习页收尾再试一次，页面卸载时还会再调一次），用同一份请求体。
          // 以前不论成败都记成已结束，结束请求失败的会话就永远没有结束时间和时长
          return false;
        }
        this.endConfirmed = true;
        if (this.batchEventTimer) {
          clearInterval(this.batchEventTimer);
          this.batchEventTimer = null;
        }
        // 等结束结果的时候记的事件（自评等满 8 秒先往下走，那条跳转事件）：定时器停了，页面可能也已经离开，现在就发
        void this.sendBatchEvents({ keepalive: this.endKeepalive });
        // 发完再看是不是没事了：先看的话，这批事件在途时被 window.stop() 掐掉就没人补（见 recoverAllAfterStop）
        this.releaseIfIdle();
        return true;
      });
    // 剩下的事件另外发，不等它：它挂住时练习页收尾会一直停在 SAVING。同样要等会话建好（事件接口也认会话），
    // 页面要关了（keepalive）就马上发
    if (keepalive) {
      void this.sendBatchEvents({ keepalive: true });
      // 档位补写不先取走什么，会话还没确认建好也试一次（建好了只是响应丢了的话能写上；没建好就是 404，不清待补写）
      void this.flushInitialLevel({ keepalive: true });
    } else {
      void sessionReady!.then(ok => (ok ? this.sendBatchEvents({ keepalive: this.endKeepalive }) : undefined));
    }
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

  private sendBatchEvents(options: { keepalive?: boolean } = {}): Promise<void> {
    const sending = this.postBatchEvents(options);
    this.batchesInFlight.add(sending);
    void sending.finally(() => {
      this.batchesInFlight.delete(sending);
      this.releaseIfIdle();
    });
    return sending;
  }

  /**
   * 页面调用了 window.stop()（自评页取消还在路上的整页加载）：它掐掉的是整个页面文档在途的请求（实测 Chrome 连 keepalive
   * 的也掐），之前离开的页面留下的收尾请求也在内。这一刻还可能有请求在路上的追踪器各自补发（见 runRecovery）；
   * 之后才建的追踪器不受这次影响，不管。页面卸载时先调这个、再让追踪器结束、dispose：结束时新发的请求不会被掐掉
   */
  public static recoverAllAfterStop(): void {
    Array.from(TimeTracker.live).forEach(tracker => tracker.recoverAfterStop());
  }

  private recoverAfterStop(): void {
    if (this.disabled) return;
    this.recoverAgain = true;
    if (this.recovering) return;
    this.recovering = true;
    void (async () => {
      try {
        while (this.recoverAgain) {
          this.recoverAgain = false;
          await this.runRecovery();
        }
      } catch (error) {
        console.error('❌ Failed to recover after the page load was stopped:', error);
      } finally {
        this.recovering = false;
        this.releaseIfIdle();
      }
    })();
  }

  /** 等在途的请求都结算（结算时可能接着发出下一个：建好会话才发结束和事件），最多等几轮 */
  private async settleInFlight(): Promise<void> {
    for (let round = 0; round < 5 && this.hasInFlight(); round += 1) {
      const pending: Promise<unknown>[] = Array.from(this.batchesInFlight);
      if (this.startInFlight) pending.push(this.startInFlight);
      if (this.ending) pending.push(this.ending);
      if (this.levelInFlight) pending.push(this.levelInFlight);
      if (this.levelKeepaliveInFlight) pending.push(this.levelKeepaliveInFlight.sending);
      if (this.levelEndInFlight) pending.push(this.levelEndInFlight);
      await Promise.allSettled(pending);
    }
  }

  /**
   * 还有没送到服务器、又没有别人会发的：已经开始结束、还没确认的结束；结束了（或换下了）、定时器已停的追踪器里
   * 退回队列的事件、没写上的档位。用着、没在结束的追踪器，事件和档位由定时器照常发，不用这里补。
   * 共用凭证代表的已经不是这个身份（换号、退出）：发了也会被后端以 403 拒绝，不补
   */
  private needsRecovery(): boolean {
    if (this.disabled || !isIdentityCurrent(this.startFields.userId)) return false;
    if (this.endBody !== null && !this.endConfirmed) return true;
    if (this.canFlushPeriodically()) return false;
    return this.started && (this.events.length > 0 || (this.levelUnsent && Boolean(this.config.initialLevel)));
  }

  /**
   * 补发：每轮先等在途的请求都以成败结算（被掐掉的会以失败结算，事件退回队列），再看还缺什么。
   * 结束还没确认的再结束一次（沿用第一次的请求体；会话没建好就先重建，换下以后也建，见 afterDispose），事件、档位由
   * 结束流程跟着发；只缺事件、档位的直接发。这一轮发的又失败了（网络还在抖），隔一会儿下一轮再来，最多三轮
   */
  private async runRecovery(): Promise<void> {
    for (const delay of TimeTracker.RECOVERY_DELAYS_MS) {
      if (delay > 0) await new Promise(resolve => setTimeout(resolve, delay));
      await this.settleInFlight();
      if (!this.needsRecovery()) return;
      if (this.endBody !== null && !this.endConfirmed) {
        await this.endSession(true, { afterDispose: true });
      } else {
        if (this.events.length > 0) void this.sendBatchEvents();
        if (this.levelUnsent) void this.flushInitialLevel();
      }
    }
  }

  private async postBatchEvents({ keepalive = false }: { keepalive?: boolean } = {}) {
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
      const authHeaders = getAuthHeaders();
      const response = await fetchWithTimeout(`${this.apiBaseUrl}/api/learning/events/batch`, {
        method: 'POST',
        keepalive,
        headers: { 'Content-Type': 'application/json', ...authHeaders },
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

      // 带着登录凭证被拒：可能是登录失效了，马上查一次（见 loginCheck）
      noteRejectedRequest(response.status, '/api/learning/events/batch', authHeaders['X-Session-Token']);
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
   * 手动更新配置。会话归属的几项（身份、词、模块、会话类型、推荐）不能改：建会话请求按建追踪器时的那份发
   * （见 startFields），改了会让重建的会话和之后的请求对不上；身份、词、模块、会话类型变了 useTimeTracking 会换一个
   * 追踪器，推荐晚到的不改已有会话。档位走 setInitialLevel（要记下待补写）
   */
  public updateConfig(newConfig: TrackerConfigUpdate) {
    // 类型挡不住从变量传进来的多余字段：运行时也只留能改的
    const allowed: Partial<TimeTrackingConfig> = { ...newConfig };
    for (const key of ['userId', 'wordId', 'moduleType', 'sessionType', 'recommendationId', 'initialLevel'] as const) {
      delete allowed[key];
    }
    this.config = { ...this.config, ...allowed };
    this.trackEvent('config_update', 'timetracker', allowed);
  }
}

// 导出工具函数
export const createTimeTracker = (config: TimeTrackingConfig) => {
  return new TimeTracker(config);
};

export default TimeTracker;
