// 作答队列：整个人一条，先进先出。先写进本机存储再发，关掉页面再打开也能接着补
import { unique } from './plan';
import { isExtraType } from '@/src/lib/exercise/kinds';
import { ANSWER, END, KEEP_MS, markUnsaved, parseObject, type LocalStore } from './storage';
import type { ReviewQuestionType } from './types';

/** 建这个词的会话要用的（POST /api/learning/session/start） */
export interface SessionStart {
  sessionId: string;
  wordId: number;
  sessionType: string;
  moduleType: string;
  startTime: string;
  deviceType: string;
  /** 取这一轮时的服务器时间：后端看这以后同一个词有没有先在别的设备上复习完。以前存下的作答没有 */
  roundStartedAt?: string;
}

/** 一节会话的累计时长（POST /api/learning/session/end，后端是覆盖写） */
export interface SessionEnd {
  endTime: string;
  durationSeconds: number;
  activeTimeSeconds: number;
  completed: boolean;
}

interface AnswerItem {
  attemptId: string;
  savedAt: number;
  start: SessionStart;
  /** 作答的请求体，不含 userId、sentAt（发的时候才定） */
  record: Record<string, unknown> & { questionId: string };
  /** 服务器明确拒收、再发也没用。留一个记号：同一道题后面的作答也不能发，不然重考就成了第一次作答 */
  refused?: true;
}

export type Post = (path: string, body: Record<string, unknown>, keepalive?: boolean) => Promise<{ status: number; body: unknown }>;

export interface OutboxDeps {
  store: LocalStore;
  post: Post;
  /** 现在的登录凭证还是这个人的（别的标签页换了号、退出了就不是） */
  isCurrent: (userId: string) => boolean;
  now: () => number;
  /** 过一阵再跑一次，返回取消的函数 */
  later: (run: () => void, ms: number) => () => void;
}

/** done 都交上了；stopped 有交不上的，停在那一条，之后会自己再试 */
export type FlushResult = 'done' | 'stopped';

/**
 * refused：内容不对，谁发、什么时候发都一样；unsaved：收到了、没记上（题目更新过），再发也一样，这个词要重做；
 * forbidden：不是这个人的会话；later：断网、出错，过一阵再发
 */
type Verdict = 'ok' | 'later' | 'refused' | 'unsaved' | 'forbidden' | 'no-session';

const START = '/api/learning/session/start';
const RECORD = '/api/learning/exercise/record';
const FINISH = '/api/learning/session/end';
/** 刚失败过这么久以内的新作答不马上试，等下一次补传（同练习页的 RECORD_RETRY_GAP_MS） */
const RETRY_GAP_MS = 15_000;
const PENDING_WORD_MS = 2 * 24 * 3600_000;
const RETRY_DELAYS_MS = [5_000, 15_000, 30_000, 60_000];

const isItem = (value: Record<string, unknown> | null): value is Record<string, unknown> & AnswerItem => {
  const start = value?.start as Partial<SessionStart> | undefined;
  const record = value?.record as Partial<AnswerItem['record']> | undefined;
  return typeof value?.attemptId === 'string' && typeof value.savedAt === 'number'
    && typeof start?.sessionId === 'string' && typeof start.wordId === 'number' && typeof record?.questionId === 'string';
};

/**
 * 服务器怎么说。只有后端自己给的拒收才算拒收（规矩同 App 的 answerOutbox.ts）：网关、防护页、部署期间也会回 403、404，
 * 那不是后端看过这条作答，留着以后再发
 */
const verdictOf = ({ status, body }: { status: number; body: unknown }): Verdict => {
  const { success, code, error } = (typeof body === 'object' && body !== null ? body : {}) as Record<string, unknown>;
  if (status >= 200 && status < 300) return success === true ? 'ok' : 'later';
  if (success !== false) return 'later';
  // 结束会话的接口回 404 时不带 code
  if (status === 404 && (code === 'SESSION_NOT_FOUND' || error === 'Session not found')) return 'no-session';
  if (status === 403 && code === 'PERMISSION_DENIED') return 'forbidden';
  return status === 400 && typeof error === 'string' && code === undefined ? 'refused' : 'later';
};

/** 答了成功、其实没记上。新题只是附加练习、不影响日程，没记上不要紧；同一条重发答的「已经存过」不带 recorded，算存上了 */
const isUnsaved = (body: unknown, questionType: unknown): boolean =>
  (body as { recorded?: unknown }).recorded === false && !isExtraType(questionType as ReviewQuestionType);

export class AnswerOutbox {
  /** 这一页里确认建好的会话。重开页面后重新建一次，后端对同一个会话号答「已经建过」 */
  private readonly started = new Set<string>();
  private readonly superseded = new Set<string>();
  private readonly listeners = new Set<() => void>();
  private running: Promise<FlushResult> | null = null;
  private failures = 0;
  private lastFailAt = -Infinity;
  private cancelRetry: (() => void) | null = null;

  constructor(private readonly userId: string, private readonly deps: OutboxDeps) {}

  /** 记下一次作答，排到队尾 */
  add(start: SessionStart, record: AnswerItem['record'] & { attemptId: string }): void {
    const { store } = this.deps;
    const keys = store.keys(this.prefix);
    // 编号接着队尾往上数，不用时间：设备时钟往回调过，后答的不能排到前面去
    const last = keys.length ? Number(keys[keys.length - 1].slice(this.prefix.length).split(':')[0]) : 0;
    const item: AnswerItem = { attemptId: record.attemptId, savedAt: this.deps.now(), start, record };
    store.set(`${this.prefix}${String((last || 0) + 1).padStart(8, '0')}:${record.attemptId}`, JSON.stringify(item));
    this.changed();
    // 刚失败过：补传已经排好了，不逐条等超时
    if (this.deps.now() - this.lastFailAt >= RETRY_GAP_MS) void this.flush();
  }

  /** 记下一节会话的累计时长；这一节的作答都交上以后才发，后记的盖掉先记的 */
  end(sessionId: string, end: SessionEnd): void {
    this.deps.store.set(this.endKey(sessionId), JSON.stringify({ ...end, savedAt: this.deps.now() }));
  }

  /** 还有几条作答没交上（被拒收的不算）；给了 sessionIds 就只数这几节的 */
  pending(sessionIds?: string[]): number {
    return this.waiting().filter(({ item }) => !sessionIds || sessionIds.indexOf(item.start.sessionId) >= 0).length;
  }

  /** 这两天做过、作答还没交上的词：服务器还不知道，到期列表里可能还有它。一直交不上的过两天就不算，免得这个词再也复习不到 */
  pendingWords(): number[] {
    return this.waiting().filter(({ item }) => this.deps.now() - item.savedAt < PENDING_WORD_MS).map(({ item }) => item.start.wordId);
  }

  /** 现在存着的各条作答的键（拒收了留着记号的也在内） */
  answerKeys(): string[] {
    return this.deps.store.keys(this.prefix);
  }

  /** 有作答没交上的词，不管放了多久（被拒收的不算） */
  waitingWords(): number[] {
    return unique(this.waiting().map(({ item }) => item.start.wordId));
  }

  /** 这一页里已经建好这节会话 */
  hasSession(sessionId: string): boolean {
    return this.started.has(sessionId);
  }

  /** 没交上的都已经存进浏览器，关掉页面不会丢 */
  isSafe(): boolean {
    return this.waiting().every(({ key }) => this.deps.store.persists(key));
  }

  /** 队列有变化（记下、交上）时通知，返回取消的函数 */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** 从头按顺序补；正在补的话等那一次（它会把中途新记下的也交掉） */
  flush(): Promise<FlushResult> {
    if (!this.running) {
      this.cancelRetry?.();
      this.cancelRetry = null;
      this.running = this.deliver().catch((): FlushResult => 'stopped').then(result => {
        this.running = null;
        this.settle(result);
        // 快交完的时候又记下了新的：接着交
        return result === 'done' && (this.pending() > 0 || this.ends().length > 0) ? this.flush() : result;
      });
    }
    return this.running;
  }

  /** 服务器说这一节是旧的一轮：这个词已经在别的设备上复习完了，剩下的不用做 */
  isSuperseded(sessionId: string): boolean {
    return this.superseded.has(sessionId);
  }

  /** 页面要关了：作答都交上的那几节，时长用 keepalive 马上发，不等结果。作答不这么发，保证不了先后，下次打开再补 */
  flushOnExit(): void {
    if (!this.deps.isCurrent(this.userId)) return;
    const waiting = this.waiting().map(({ item }) => item.start.sessionId);
    this.ends().filter(sessionId => waiting.indexOf(sessionId) < 0).forEach(sessionId => {
      void this.sendEnd(sessionId, true).catch(() => undefined);
    });
  }

  private get prefix(): string {
    return `${ANSWER}${this.userId}:`;
  }

  private get isGuest(): boolean {
    return this.userId.indexOf('guest_') === 0;
  }

  private endKey(sessionId: string): string {
    return `${END}${this.userId}:${sessionId}`;
  }

  private ends(): string[] {
    const prefix = this.endKey('');
    return this.deps.store.keys(prefix).map(key => key.slice(prefix.length));
  }

  private items(): { key: string; item: AnswerItem }[] {
    const { store } = this.deps;
    const found: { key: string; item: AnswerItem }[] = [];
    store.keys(this.prefix).forEach(key => {
      const value = parseObject(store.get(key));
      if (isItem(value)) found.push({ key, item: value });
      else store.remove(key); // 坏了的发不出去，留着只会挡住后面的
    });
    return found;
  }

  private waiting(): { key: string; item: AnswerItem }[] {
    return this.items().filter(({ item }) => !item.refused);
  }

  /** 放了 30 天以上的不再补：按整节算。单扔一节里早的那条，重考的就成了第一次 */
  private dropExpired(): void {
    const { store, now } = this.deps;
    const items = this.items();
    items.forEach(({ key, item }) => {
      const newest = Math.max(...items.filter(other => other.item.start.sessionId === item.start.sessionId).map(other => other.item.savedAt));
      if (now() - newest >= KEEP_MS) store.remove(key);
    });
    this.ends().forEach(sessionId => {
      const savedAt = parseObject(store.get(this.endKey(sessionId)))?.savedAt;
      if (typeof savedAt !== 'number' || now() - savedAt >= KEEP_MS) store.remove(this.endKey(sessionId));
    });
  }

  private async deliver(): Promise<FlushResult> {
    const { store, isCurrent } = this.deps;
    this.dropExpired();
    // 登录的人收到 403：可能是登录刚失效、请求被当成访客，不能当真删掉。这一节先放着，不挡别的节，下次再试。
    // 访客只认访客 ID，403 就是真的不归他（注册并进账号以后才到的，服务器按答的时间收，见后端 merged_owner）
    const held = new Set<string>();
    const recreated = new Set<string>();
    for (;;) {
      const all = this.items();
      const next = all.find(({ item }) => !item.refused && !held.has(item.start.sessionId));
      if (!next) break;
      const { key, item } = next;
      const { sessionId } = item.start;
      const refusedBefore = all.some(other =>
        other.item.refused && other.item.start.sessionId === sessionId && other.item.record.questionId === item.record.questionId);
      if (refusedBefore) {
        store.remove(key);
        continue;
      }
      if (!isCurrent(this.userId)) return 'stopped';
      let verdict: Verdict = 'ok';
      if (!this.started.has(sessionId)) {
        verdict = verdictOf(await this.deps.post(START, { ...item.start, userId: this.userId, sentAt: new Date(this.deps.now()).toISOString() }));
        if (verdict === 'ok') this.started.add(sessionId);
        if (!isCurrent(this.userId)) return 'stopped';
      }
      if (verdict === 'ok') {
        const reply = await this.deps.post(RECORD, {
          ...item.record, sessionId, userId: this.userId, sentAt: new Date(this.deps.now()).toISOString()
        });
        verdict = verdictOf(reply);
        if (verdict === 'ok' && isUnsaved(reply.body, item.record.questionType)) verdict = 'unsaved';
        if (verdict === 'ok' && (reply.body as { superseded?: unknown }).superseded === true) this.superseded.add(sessionId);
      }
      if (verdict === 'later') return 'stopped';
      if (verdict === 'no-session' && !recreated.has(sessionId)) {
        // 以为建好了、服务器却没有：重建一次再交
        recreated.add(sessionId);
        this.started.delete(sessionId);
        continue;
      }
      if (verdict === 'forbidden' && !this.isGuest) {
        held.add(sessionId);
        continue;
      }
      // 等结果的时候可能已经改到别的身份名下（注册）：键不在了就不动
      if (store.get(key) !== null) {
        if (verdict === 'ok') store.remove(key);
        else store.set(key, JSON.stringify({ ...item, refused: true }));
        if (verdict === 'unsaved') markUnsaved(store, this.userId, item.start.wordId, sessionId, this.deps.now());
      }
      this.changed();
    }
    const waiting = this.waiting().map(({ item }) => item.start.sessionId);
    for (const sessionId of this.ends()) {
      if (waiting.indexOf(sessionId) >= 0) continue;
      if (!isCurrent(this.userId)) return 'stopped';
      const verdict = await this.sendEnd(sessionId);
      if (verdict === 'later') return 'stopped';
      if (verdict === 'forbidden' && !this.isGuest) held.add(sessionId);
    }
    return held.size > 0 ? 'stopped' : 'done';
  }

  private async sendEnd(sessionId: string, keepalive = false): Promise<Verdict> {
    const { store } = this.deps;
    const key = this.endKey(sessionId);
    const raw = store.get(key);
    const end = parseObject(raw);
    if (!end) {
      store.remove(key);
      return 'ok';
    }
    const { endTime, durationSeconds, activeTimeSeconds, completed } = end;
    const verdict = verdictOf(await this.deps.post(FINISH, {
      sessionId, userId: this.userId, endTime, durationSeconds, activeTimeSeconds, completed
    }, keepalive));
    if (verdict === 'later' || (verdict === 'forbidden' && !this.isGuest)) return verdict;
    // 会话不存在（作答都被拒收了）：时长没处记，不再发。发的时候又记了新的累计值：留着新的，下次发
    if (store.get(key) === raw) {
      store.remove(key);
      if (completed === true) {
        this.items().forEach(({ key: itemKey, item }) => {
          if (item.refused && item.start.sessionId === sessionId) store.remove(itemKey);
        });
      }
    }
    return verdict;
  }

  /** 交不上的过一阵自己再试，越隔越久；恢复联网时另外会马上试（见 outboxFor） */
  private settle(result: FlushResult): void {
    if (result === 'done') {
      this.failures = 0;
      this.lastFailAt = -Infinity;
    } else {
      this.lastFailAt = this.deps.now();
      const delay = RETRY_DELAYS_MS[Math.min(this.failures, RETRY_DELAYS_MS.length - 1)];
      this.failures += 1;
      if (this.deps.isCurrent(this.userId)) this.cancelRetry = this.deps.later(() => void this.flush(), delay);
    }
    this.changed();
  }

  private changed(): void {
    Array.from(this.listeners).forEach(listener => listener());
  }
}
