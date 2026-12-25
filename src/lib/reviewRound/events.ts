// 行为事件（听发音、点按钮、改选这些）：练习页由 TimeTracker 上报，这里每个词一节会话、不能各开一个追踪器，另外攒着一起发。
// 只供分析用，丢了不影响学习：不存本机，发不出去的留到下一次，太多了丢最旧的
import type { Post } from './outbox';

export interface RoundEvent {
  type: string;
  target?: string;
  data?: Record<string, unknown>;
  pageUrl: string;
  timestamp: string;
}

const PATH = '/api/learning/events/batch';
const MAX_WAITING = 300;

export class EventLog {
  private waiting: { sessionId: string; event: RoundEvent }[] = [];

  constructor(private readonly deps: {
    userId: string;
    post: Post;
    now: () => number;
    pageUrl: () => string;
    /** 这一节会话建好了没有：第一次交作答时才建，没建好的事件先攒着 */
    hasSession: (sessionId: string) => boolean;
  }) {}

  add(sessionId: string, type: string, target?: string, data?: Record<string, unknown>): void {
    const event = { type, target, data, pageUrl: this.deps.pageUrl(), timestamp: new Date(this.deps.now()).toISOString() };
    this.waiting = [...this.waiting, { sessionId, event }].slice(-MAX_WAITING);
  }

  /** 把会话已经建好的都发出去。keepalive：页面要关了 */
  async flush(keepalive = false): Promise<void> {
    const ready = this.waiting.filter(({ sessionId }) => this.deps.hasSession(sessionId));
    if (ready.length === 0) return;
    this.waiting = this.waiting.filter(item => ready.indexOf(item) < 0);
    const bySession = ready.reduce<Record<string, RoundEvent[]>>((all, { sessionId, event }) =>
      ({ ...all, [sessionId]: [...(all[sessionId] ?? []), event] }), {});
    await Promise.all(Object.keys(bySession).map(async sessionId => {
      const events = bySession[sessionId];
      const { status } = await this.deps.post(PATH, { sessionId, userId: this.deps.userId, events }, keepalive).catch(() => ({ status: 0 }));
      // 断网、服务器出错的放回去；明确不收的（会话不是这个人的之类）不再发
      if (status === 0 || status >= 500) {
        this.waiting = [...events.map(event => ({ sessionId, event })), ...this.waiting].slice(-MAX_WAITING);
      }
    }));
  }
}
