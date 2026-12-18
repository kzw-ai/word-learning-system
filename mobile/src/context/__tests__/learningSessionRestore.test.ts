/* eslint-disable import/first -- jest.mock 必须在 import 之前 */
// 学习位置从服务器取回：取不到时隔一阵再取、回到前台立刻再取；身份往返（访客 → 账号 → 访客）时，
// 上一轮在途的请求和 3 秒兜底定时器不能把这一轮还没取到的状态提前标成「取到了」「恢复完」。
// 用一个轻量的同步 Hook 模拟器直接驱动真实的 LearningSessionProvider（同 useTimeTracking.test.ts）

type EffectEntry = { deps?: any[]; cleanup?: (() => void) | void };

const mockReactState = {
  slots: [] as any[],
  cursor: 0,
  pendingEffects: [] as { slotIndex: number; fn: () => (() => void) | void }[],
  onScheduleRender: null as (() => void) | null,
};

const mockDepsChanged = (prev?: any[], next?: any[]) => {
  if (!prev || !next) return true;
  if (prev.length !== next.length) return true;
  return next.some((value, i) => !Object.is(prev[i], value));
};

jest.mock('react', () => {
  const actual = jest.requireActual('react');
  return {
    ...actual,
    useState: (initial: any) => {
      const idx = mockReactState.cursor++;
      if (idx >= mockReactState.slots.length) {
        mockReactState.slots[idx] = typeof initial === 'function' ? initial() : initial;
      }
      const setState = (next: any) => {
        const prev = mockReactState.slots[idx];
        const value = typeof next === 'function' ? next(prev) : next;
        if (!Object.is(prev, value)) {
          mockReactState.slots[idx] = value;
          mockReactState.onScheduleRender?.();
        }
      };
      return [mockReactState.slots[idx], setState];
    },
    useRef: (initial: any) => {
      const idx = mockReactState.cursor++;
      if (idx >= mockReactState.slots.length) mockReactState.slots[idx] = { current: initial };
      return mockReactState.slots[idx];
    },
    useCallback: (fn: any, deps: any[]) => {
      const idx = mockReactState.cursor++;
      const prev = mockReactState.slots[idx];
      if (!prev || mockDepsChanged(prev.deps, deps)) mockReactState.slots[idx] = { fn, deps };
      return mockReactState.slots[idx].fn;
    },
    useMemo: (factory: () => any, deps: any[]) => {
      const idx = mockReactState.cursor++;
      const prev = mockReactState.slots[idx];
      if (!prev || mockDepsChanged(prev.deps, deps)) mockReactState.slots[idx] = { value: factory(), deps };
      return mockReactState.slots[idx].value;
    },
    useEffect: (fn: () => (() => void) | void, deps?: any[]) => {
      const idx = mockReactState.cursor++;
      const prev = mockReactState.slots[idx] as EffectEntry | undefined;
      if (!prev || mockDepsChanged(prev.deps, deps)) {
        mockReactState.slots[idx] = { deps, cleanup: prev?.cleanup };
        mockReactState.pendingEffects.push({ slotIndex: idx, fn });
      }
    },
  };
});

let mockUserId = 'guest_1';
jest.mock('../LearningContext', () => ({
  useLearningContext: () => ({ userId: mockUserId }),
}));

const mockFetchLearningState = jest.fn();
jest.mock('@/lib/apiClient', () => ({
  fetchLearningState: (...args: any[]) => mockFetchLearningState(...args),
  saveLearningState: jest.fn(async () => undefined),
}));

jest.mock('@/lib/storage', () => ({
  getLocal: jest.fn(async () => null),
  setLocal: jest.fn(async () => undefined),
  removeLocal: jest.fn(async () => undefined),
}));

import { AppState } from 'react-native';
import { getLocal } from '@/lib/storage';
import { LearningSessionProvider } from '../LearningSessionContext';

type Deferred<T> = { promise: Promise<T>; resolve: (v: T) => void; reject: (e: unknown) => void };
const deferred = <T,>(): Deferred<T> => {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
};

const SERVER_STATE = { wordId: 5, word: '气候', module: 'word', vksLevel: null, recommendationId: null, lastUpdated: '2026-12-18T00:00:00.000Z' };

describe('LearningSessionProvider: restoring the learning position from the server', () => {
  let value: any;
  let dirty = false;
  let appStateHandler: ((state: string) => void) | null = null;

  const flushEffects = () => {
    for (const { slotIndex, fn } of mockReactState.pendingEffects.splice(0)) {
      const entry = mockReactState.slots[slotIndex] as EffectEntry;
      if (typeof entry.cleanup === 'function') entry.cleanup();
      entry.cleanup = fn();
    }
  };
  const render = () => {
    let rounds = 0;
    do {
      dirty = false;
      mockReactState.cursor = 0;
      const element: any = (LearningSessionProvider as any)({ children: null });
      value = element.props.value;
      flushEffects();
    } while (dirty && ++rounds < 20);
  };
  const settle = async () => {
    for (let i = 0; i < 20; i += 1) await Promise.resolve();
    render();
  };

  beforeEach(() => {
    jest.useFakeTimers();
    // 固定「现在」：用例里的服务器时间（12-10、12-18）和本机新写的时间比先后，不随跑测试的日期变
    jest.setSystemTime(new Date('2026-12-17T20:00:00.000Z'));
    mockReactState.slots = [];
    mockReactState.cursor = 0;
    mockReactState.pendingEffects = [];
    mockReactState.onScheduleRender = () => { dirty = true; };
    mockFetchLearningState.mockReset();
    mockUserId = 'guest_1';
    // Provider 里有不止一个 AppState 监听（回前台重取、记切后台的时刻）：事件发给所有监听
    const handlers = new Set<(state: string) => void>();
    appStateHandler = (state: string) => { for (const h of [...handlers]) h(state); };
    jest.spyOn(AppState, 'addEventListener').mockImplementation(((_: string, handler: any) => {
      handlers.add(handler);
      return { remove: () => { handlers.delete(handler); } };
    }) as any);
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    Object.defineProperty(AppState, 'currentState', { value: 'active', configurable: true, writable: true });
  });

  afterEach(() => {
    for (const slot of mockReactState.slots) {
      if (slot && typeof slot.cleanup === 'function') slot.cleanup();
    }
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('取不到时隔 5 秒再取，取到以后才算 serverStateLoaded', async () => {
    mockFetchLearningState
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(SERVER_STATE);
    render();
    await settle();
    expect(value.hydrated).toBe(true);
    expect(value.restored).toBe(true); // 失败也算恢复完，追踪器不用一直等
    expect(value.serverStateLoaded).toBe(false);
    expect(mockFetchLearningState).toHaveBeenCalledTimes(1);

    jest.advanceTimersByTime(5000);
    await settle();
    expect(mockFetchLearningState).toHaveBeenCalledTimes(2);
    expect(value.serverStateLoaded).toBe(true);
    expect(value.session.wordId).toBe(5);
  });

  it('取不到时，App 回到前台立刻再取', async () => {
    mockFetchLearningState
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(SERVER_STATE);
    render();
    await settle();
    expect(value.serverStateLoaded).toBe(false);
    expect(appStateHandler).not.toBeNull();

    appStateHandler!('active');
    await settle();
    expect(mockFetchLearningState).toHaveBeenCalledTimes(2);
    expect(value.serverStateLoaded).toBe(true);
    // 取到了就不再重试
    jest.advanceTimersByTime(120_000);
    appStateHandler?.('active');
    await settle();
    expect(mockFetchLearningState).toHaveBeenCalledTimes(2);
  });

  it('服务器换了词又没带词形：不沿用本地那个词的词形', async () => {
    (getLocal as jest.Mock).mockResolvedValueOnce(JSON.stringify({
      wordId: 20, word: '学习', module: 'word', lastUpdated: '2026-12-01T00:00:00.000Z',
    }));
    mockFetchLearningState.mockResolvedValueOnce({ ...SERVER_STATE, wordId: 50, word: null, module: 'sentence' });
    render();
    await settle();
    expect(value.serverStateLoaded).toBe(true);
    expect(value.session.wordId).toBe(50);
    expect(value.session.word).toBeNull();
    expect(value.session.module).toBe('sentence');
  });

  it('服务器还是同一个词、没带词形：保留本地的词形', async () => {
    (getLocal as jest.Mock).mockResolvedValueOnce(JSON.stringify({
      wordId: 50, word: '气候', module: 'word', lastUpdated: '2026-12-01T00:00:00.000Z',
    }));
    mockFetchLearningState.mockResolvedValueOnce({ ...SERVER_STATE, wordId: 50, word: null, module: 'sentence' });
    render();
    await settle();
    expect(value.session.word).toBe('气候');
    expect(value.session.module).toBe('sentence');
  });

  it('身份往返时，上一轮的旧响应和 3 秒定时器不改这一轮的状态', async () => {
    const first = deferred<any>();
    const accountRound = deferred<any>();
    const third = deferred<any>();
    mockFetchLearningState
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(accountRound.promise)
      .mockReturnValueOnce(third.promise);

    render();
    await settle();
    expect(mockFetchLearningState).toHaveBeenNthCalledWith(1, 'guest_1');
    jest.advanceTimersByTime(2000);

    mockUserId = 'account_A';
    render();
    await settle();
    mockUserId = 'guest_1';
    render();
    await settle();
    expect(mockFetchLearningState).toHaveBeenNthCalledWith(3, 'guest_1');

    // 第一轮的请求这时才回来：不算这一轮取到的
    first.resolve(SERVER_STATE);
    await settle();
    expect(value.serverStateLoaded).toBe(false);
    expect(value.restored).toBe(false);
    expect(value.session.wordId).toBeNull();

    // 第一轮的 3 秒兜底到点（这一轮的还差 2 秒）：不算这一轮恢复完
    jest.advanceTimersByTime(1000);
    await settle();
    expect(value.restored).toBe(false);

    third.resolve(SERVER_STATE);
    await settle();
    expect(value.serverStateLoaded).toBe(true);
    expect(value.restored).toBe(true);
    expect(value.session.wordId).toBe(5);
  });

  it('身份往返时，上一轮的请求一直不回来：它的 3 秒定时器到点也不算这一轮恢复完', async () => {
    const never = deferred<any>();
    const accountRound = deferred<any>();
    const third = deferred<any>();
    mockFetchLearningState
      .mockReturnValueOnce(never.promise)
      .mockReturnValueOnce(accountRound.promise)
      .mockReturnValueOnce(third.promise);
    render();
    await settle();
    jest.advanceTimersByTime(2000);
    mockUserId = 'account_A';
    render();
    await settle();
    mockUserId = 'guest_1';
    render();
    await settle();
    // 第一轮的定时器本该在这时到点（这一轮的还差 2 秒）
    jest.advanceTimersByTime(1000);
    await settle();
    expect(value.restored).toBe(false);
    jest.advanceTimersByTime(2000);
    await settle();
    expect(value.restored).toBe(true); // 这一轮自己的 3 秒到了
    expect(value.serverStateLoaded).toBe(false);
  });

  it('一直取不到：按 5、10、20、40、60、60 秒的间隔再取', async () => {
    mockFetchLearningState.mockRejectedValue(new Error('offline'));
    render();
    await settle();
    expect(mockFetchLearningState).toHaveBeenCalledTimes(1);
    let calls = 1;
    for (const gap of [5000, 10_000, 20_000, 40_000, 60_000, 60_000]) {
      jest.advanceTimersByTime(gap - 1);
      await settle();
      expect(mockFetchLearningState).toHaveBeenCalledTimes(calls);
      jest.advanceTimersByTime(1);
      await settle();
      calls += 1;
      expect(mockFetchLearningState).toHaveBeenCalledTimes(calls);
    }
  });

  it('本地那份还没读完时回到前台：不取（读完以后才取）', async () => {
    const local = deferred<string | null>();
    (getLocal as jest.Mock).mockReturnValueOnce(local.promise);
    mockFetchLearningState.mockResolvedValue(SERVER_STATE);
    render();
    await settle();
    appStateHandler!('active');
    await settle();
    expect(mockFetchLearningState).toHaveBeenCalledTimes(0);
    local.resolve(null);
    await settle();
    expect(mockFetchLearningState).toHaveBeenCalledTimes(1);
    expect(value.serverStateLoaded).toBe(true);
  });

  it('请求在途时连着回到前台：只发一次', async () => {
    const pending = deferred<any>();
    mockFetchLearningState.mockReturnValueOnce(pending.promise);
    render();
    await settle();
    appStateHandler!('active');
    appStateHandler!('active');
    await settle();
    expect(mockFetchLearningState).toHaveBeenCalledTimes(1);
    pending.resolve(SERVER_STATE);
    await settle();
    expect(value.serverStateLoaded).toBe(true);
  });

  it('重试才取到、服务器上是另一个词：用户正在学习页上学本机的词时不换（只标成已取到）', async () => {
    (getLocal as jest.Mock).mockResolvedValueOnce(JSON.stringify({
      wordId: 20, word: '学习', module: 'exercise', lastUpdated: '2026-12-01T00:00:00.000Z',
    }));
    mockFetchLearningState
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce({ ...SERVER_STATE, wordId: 50, word: '气候', module: 'sentence' });
    render();
    await settle();
    expect(value.session.wordId).toBe(20);
    value.markStudying({}, 20); // 练习页显示出了词 20 的题
    jest.advanceTimersByTime(5000);
    await settle();
    expect(mockFetchLearningState).toHaveBeenCalledTimes(2);
    expect(value.serverStateLoaded).toBe(true);
    expect(value.session.wordId).toBe(20);
    expect(value.session.word).toBe('学习');
    expect(value.session.module).toBe('exercise');
  });

  it('重试才取到、服务器上还是这个词：照常按时间合并', async () => {
    (getLocal as jest.Mock).mockResolvedValueOnce(JSON.stringify({
      wordId: 50, word: '气候', module: 'word', lastUpdated: '2026-12-01T00:00:00.000Z',
    }));
    mockFetchLearningState
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce({ ...SERVER_STATE, wordId: 50, module: 'sentence' });
    render();
    await settle();
    jest.advanceTimersByTime(5000);
    await settle();
    expect(value.serverStateLoaded).toBe(true);
    expect(value.session.module).toBe('sentence');
  });

  it('重试才取到、服务器上是另一个词：只是停在首页（没有正在学的）时照常换成服务器上的', async () => {
    (getLocal as jest.Mock).mockResolvedValueOnce(JSON.stringify({
      wordId: 20, word: '学习', module: 'exercise', lastUpdated: '2026-12-01T00:00:00.000Z',
    }));
    mockFetchLearningState
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce({ ...SERVER_STATE, wordId: 50, word: '气候', module: 'sentence' });
    render();
    await settle();
    jest.advanceTimersByTime(5000);
    await settle();
    expect(value.serverStateLoaded).toBe(true);
    expect(value.session.wordId).toBe(50);
    expect(value.session.module).toBe('sentence');
  });

  it('别的页撤销不算：这一页的登记还在，重试取回另一个词时不换', async () => {
    (getLocal as jest.Mock).mockResolvedValueOnce(JSON.stringify({
      wordId: 20, word: '学习', module: 'word', lastUpdated: '2026-12-01T00:00:00.000Z',
    }));
    mockFetchLearningState
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce({ ...SERVER_STATE, wordId: 50, word: '气候', module: 'sentence' });
    render();
    await settle();
    value.markStudying({}, 20);
    value.markStudying({}, null); // 另一页（另一个 owner）撤销
    jest.advanceTimersByTime(5000);
    await settle();
    expect(value.serverStateLoaded).toBe(true);
    expect(value.session.wordId).toBe(20);
    // 过了交接时间也还是：这一页的登记没被别人撤掉，暂存的服务器位置不会被用上
    jest.advanceTimersByTime(20_000);
    await settle();
    expect(value.session.wordId).toBe(20);
  });

  it('撤销后的交接时间里（翻到下一步、新页还没取到数据）不换；交接时间过了没人接手，再用暂存的服务器位置', async () => {
    (getLocal as jest.Mock).mockResolvedValueOnce(JSON.stringify({
      wordId: 20, word: '学习', module: 'word', lastUpdated: '2026-12-01T00:00:00.000Z',
    }));
    mockFetchLearningState
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce({ ...SERVER_STATE, wordId: 50, word: '气候', module: 'sentence' });
    render();
    await settle();
    const page = {};
    value.markStudying(page, 20);
    value.markStudying(page, null); // 旧页卸载
    jest.advanceTimersByTime(5000);
    await settle();
    expect(value.serverStateLoaded).toBe(true);
    expect(value.session.wordId).toBe(20); // 交接时间里，没被换掉
    jest.advanceTimersByTime(15_000);
    await settle();
    expect(value.session.wordId).toBe(50); // 没有页面接手：离开了学习页，用回服务器上更新的
    expect(value.session.module).toBe('sentence');
  });

  it('交接时间里新页接手了：一直不换；之后离开时本机已经记过新位置，暂存的旧服务器位置不再用', async () => {
    (getLocal as jest.Mock).mockResolvedValueOnce(JSON.stringify({
      wordId: 20, word: '学习', module: 'word', lastUpdated: '2026-12-01T00:00:00.000Z',
    }));
    mockFetchLearningState
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce({ ...SERVER_STATE, wordId: 50, word: '气候', module: 'sentence', lastUpdated: '2026-12-10T00:00:00.000Z' });
    render();
    await settle();
    const wordPage = {};
    const phrasesPage = {};
    value.markStudying(wordPage, 20);
    value.markStudying(wordPage, null);
    jest.advanceTimersByTime(5000);
    await settle();
    value.markStudying(phrasesPage, 20); // 搭配页取到了词，接手
    jest.advanceTimersByTime(20_000);
    await settle();
    expect(value.session.wordId).toBe(20);
    value.updateSession({ module: 'collocation' }); // 本机记了新位置（时间是现在）
    render();
    value.markStudying(phrasesPage, null);
    jest.advanceTimersByTime(15_000);
    await settle();
    expect(value.session.wordId).toBe(20);
    expect(value.session.module).toBe('collocation');
  });

  it('App 切到后台：30 秒宽限内还算正在学，过了就换成服务器上的；有作答没存上时一直算', async () => {
    for (const unsaved of [false, true]) {
      mockReactState.slots = [];
      mockReactState.pendingEffects = [];
      mockFetchLearningState.mockReset();
      Object.defineProperty(AppState, 'currentState', { value: 'active', configurable: true, writable: true });
      (getLocal as jest.Mock).mockResolvedValueOnce(JSON.stringify({
        wordId: 20, word: '学习', module: 'exercise', lastUpdated: '2026-12-01T00:00:00.000Z',
      }));
      mockFetchLearningState
        .mockRejectedValueOnce(new Error('offline'))
        // 服务器上那份是切走之前就有的（另一台设备早先的进度）
        .mockResolvedValueOnce({ ...SERVER_STATE, wordId: 50, word: '气候', module: 'sentence', lastUpdated: '2026-12-10T00:00:00.000Z' });
      render();
      await settle();
      value.markStudying({}, 20, () => unsaved);
      Object.defineProperty(AppState, 'currentState', { value: 'background', configurable: true, writable: true });
      appStateHandler!('background');
      jest.advanceTimersByTime(5000);
      await settle();
      expect(value.serverStateLoaded).toBe(true);
      expect(value.session.wordId).toBe(20); // 刚切走：宽限时间里，不换
      jest.advanceTimersByTime(26_000);
      await settle();
      expect(value.session.wordId).toBe(unsaved ? 20 : 50);
      for (const slot of mockReactState.slots) {
        if (slot && typeof slot.cleanup === 'function') slot.cleanup();
      }
    }
  });

  it('换了身份：上一个身份登记的「正在学」不算数', async () => {
    mockFetchLearningState
      .mockResolvedValueOnce(null)
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce({ ...SERVER_STATE, wordId: 50, word: '气候', module: 'sentence' });
    render();
    await settle();
    value.markStudying({}, 20);
    mockUserId = 'account_A';
    render();
    await settle();
    jest.advanceTimersByTime(5000);
    await settle();
    expect(mockFetchLearningState).toHaveBeenLastCalledWith('account_A');
    expect(value.session.wordId).toBe(50);
  });

  it('回到首页（不在学的页面）：不等交接时间，马上用暂存的服务器位置', async () => {
    for (const order of ['home-first', 'release-first']) {
      mockReactState.slots = [];
      mockReactState.pendingEffects = [];
      mockFetchLearningState.mockReset();
      (getLocal as jest.Mock).mockResolvedValueOnce(JSON.stringify({
        wordId: 20, word: '学习', module: 'word', lastUpdated: '2026-12-01T00:00:00.000Z',
      }));
      mockFetchLearningState
        .mockRejectedValueOnce(new Error('offline'))
        .mockResolvedValueOnce({ ...SERVER_STATE, wordId: 50, word: '气候', module: 'sentence', lastUpdated: '2026-12-10T00:00:00.000Z' });
      render();
      await settle();
      const page = {};
      value.markStudying(page, 20);
      jest.advanceTimersByTime(5000);
      await settle();
      expect(value.session.wordId).toBe(20); // 正在学：先存着
      let leaveHome: () => void;
      if (order === 'home-first') {
        leaveHome = value.enterNotStudyingPage(); // 首页先挂上（转场时常见）
        value.markStudying(page, null);
      } else {
        value.markStudying(page, null); // 学习页先卸载，进入交接
        leaveHome = value.enterNotStudyingPage();
      }
      await settle();
      expect(value.session.wordId).toBe(50);
      leaveHome();
      for (const slot of mockReactState.slots) {
        if (slot && typeof slot.cleanup === 'function') slot.cleanup();
      }
    }
  });

  it('下拉通知中心这类 inactive：还算在前台，不换', async () => {
    (getLocal as jest.Mock).mockResolvedValueOnce(JSON.stringify({
      wordId: 20, word: '学习', module: 'word', lastUpdated: '2026-12-01T00:00:00.000Z',
    }));
    mockFetchLearningState
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce({ ...SERVER_STATE, wordId: 50, word: '气候', module: 'sentence' });
    render();
    await settle();
    value.markStudying({}, 20);
    Object.defineProperty(AppState, 'currentState', { value: 'inactive', configurable: true, writable: true });
    appStateHandler!('inactive');
    jest.advanceTimersByTime(40_000);
    await settle();
    expect(value.serverStateLoaded).toBe(true);
    expect(value.session.wordId).toBe(20);
  });

  it('并进来的服务器位置换了词或步骤：发出 serverMove（带服务器记的步骤），学习步骤页据此跟过去', async () => {
    (getLocal as jest.Mock).mockResolvedValueOnce(JSON.stringify({
      wordId: 20, word: '学习', module: 'word', lastUpdated: '2026-12-01T00:00:00.000Z',
    }));
    mockFetchLearningState.mockResolvedValueOnce({ ...SERVER_STATE, wordId: 50, word: '气候', module: 'sentence', lastUpdated: '2026-12-10T00:00:00.000Z' });
    render();
    expect(value.serverMove).toBeNull();
    await settle();
    expect(value.session.wordId).toBe(50);
    expect(value.serverMove).toMatchObject({ seq: 1, module: 'sentence' });
  });

  it('服务器上的比本机旧：不合并，也不发 serverMove', async () => {
    (getLocal as jest.Mock).mockResolvedValueOnce(JSON.stringify({
      wordId: 20, word: '学习', module: 'word', lastUpdated: '2026-12-15T00:00:00.000Z',
    }));
    mockFetchLearningState.mockResolvedValueOnce({ ...SERVER_STATE, wordId: 50, word: '气候', module: 'sentence', lastUpdated: '2026-12-10T00:00:00.000Z' });
    render();
    await settle();
    expect(value.serverStateLoaded).toBe(true);
    expect(value.session.wordId).toBe(20);
    expect(value.serverMove).toBeNull();
  });

  it('只修正入口步骤（带着没变的 module 一起传）：只改本机，不刷新时间、不上传', async () => {
    (getLocal as jest.Mock).mockResolvedValueOnce(JSON.stringify({
      wordId: 30, word: '当', module: 'word', entryModule: 'character', lastUpdated: '2026-12-01T00:00:00.000Z',
    }));
    mockFetchLearningState.mockResolvedValueOnce(null);
    render();
    await settle();
    const { saveLearningState } = jest.requireMock('@/lib/apiClient');
    (saveLearningState as jest.Mock).mockClear();
    value.updateSession({ module: 'word', entryModule: 'word' });
    await settle();
    jest.advanceTimersByTime(2000);
    await settle();
    expect(value.session.entryModule).toBe('word');
    expect(value.session.lastUpdated).toBe('2026-12-01T00:00:00.000Z');
    expect(saveLearningState).not.toHaveBeenCalled();
  });

  it('重试才取到、同一个词但服务器记的是另一步：正在学时也先存着，离开以后再用', async () => {
    (getLocal as jest.Mock).mockResolvedValueOnce(JSON.stringify({
      wordId: 50, word: '气候', module: 'word', lastUpdated: '2026-12-01T00:00:00.000Z',
    }));
    mockFetchLearningState
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce({ ...SERVER_STATE, wordId: 50, module: 'sentence', lastUpdated: '2026-12-10T00:00:00.000Z' });
    render();
    await settle();
    const page = {};
    value.markStudying(page, 50);
    jest.advanceTimersByTime(5000);
    await settle();
    expect(value.serverStateLoaded).toBe(true);
    expect(value.session.module).toBe('word'); // 不把正在学的这一步带走
    expect(value.serverMove).toBeNull();
    value.markStudying(page, null);
    const leave = value.enterNotStudyingPage();
    await settle();
    expect(value.session.module).toBe('sentence');
    leave();
  });

  it('并进来的服务器位置换了步骤、跟随还没处理完：步骤页按自己的步骤记的不算；处理完或 10 秒后照常', async () => {
    for (const release of ['settle', 'expire']) {
      mockReactState.slots = [];
      mockReactState.pendingEffects = [];
      mockFetchLearningState.mockReset();
      (getLocal as jest.Mock).mockResolvedValueOnce(JSON.stringify({
        wordId: 50, word: '气候', module: 'word', lastUpdated: '2026-12-01T00:00:00.000Z',
      }));
      mockFetchLearningState.mockResolvedValueOnce({ ...SERVER_STATE, wordId: 50, module: 'dashboard', lastUpdated: '2026-12-10T00:00:00.000Z' });
      render();
      await settle();
      expect(value.session.module).toBe('dashboard');
      expect(value.serverMove).toMatchObject({ seq: 1, module: 'dashboard' });
      value.updateSession({ module: 'word' }); // 还挂着的词页按自己的步骤记
      await settle();
      expect(value.session.module).toBe('dashboard');
      expect(value.session.lastUpdated).toBe('2026-12-10T00:00:00.000Z');
      if (release === 'settle') value.settleServerMove(value.serverMove.guardId);
      else jest.advanceTimersByTime(10_001);
      value.updateSession({ module: 'word' });
      await settle();
      expect(value.session.module).toBe('word');
      for (const slot of mockReactState.slots) {
        if (slot && typeof slot.cleanup === 'function') slot.cleanup();
      }
    }
  });

  it('在后台待了一分钟、定时器没跑（iOS 挂起）：回前台时补用暂存的服务器位置', async () => {
    (getLocal as jest.Mock).mockResolvedValueOnce(JSON.stringify({
      wordId: 20, word: '学习', module: 'word', lastUpdated: '2026-12-01T00:00:00.000Z',
    }));
    mockFetchLearningState
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce({ ...SERVER_STATE, wordId: 50, word: '气候', module: 'sentence', lastUpdated: '2026-12-10T00:00:00.000Z' });
    render();
    await settle();
    value.markStudying({}, 20);
    jest.advanceTimersByTime(5000);
    await settle();
    expect(value.session.wordId).toBe(20); // 正在学：先存着
    Object.defineProperty(AppState, 'currentState', { value: 'background', configurable: true, writable: true });
    appStateHandler!('background');
    jest.setSystemTime(Date.now() + 60_000); // 时钟走了一分钟，定时器一个都没跑
    Object.defineProperty(AppState, 'currentState', { value: 'active', configurable: true, writable: true });
    appStateHandler!('active');
    await settle();
    expect(value.session.wordId).toBe(50);
    expect(value.serverMove).toMatchObject({ seq: 1, module: 'sentence' });
  });

  it('在后台待了一分钟，回前台立刻重取：取回的服务器位置照常采用；回来时有作答会丢的仍保留', async () => {
    for (const typed of [false, true]) {
      mockReactState.slots = [];
      mockReactState.pendingEffects = [];
      mockFetchLearningState.mockReset();
      Object.defineProperty(AppState, 'currentState', { value: 'active', configurable: true, writable: true });
      (getLocal as jest.Mock).mockResolvedValueOnce(JSON.stringify({
        wordId: 20, word: '学习', module: 'exercise', lastUpdated: '2026-12-01T00:00:00.000Z',
      }));
      mockFetchLearningState
        .mockRejectedValueOnce(new Error('offline'))
        .mockResolvedValueOnce({ ...SERVER_STATE, wordId: 50, word: '气候', module: 'sentence', lastUpdated: '2026-12-10T00:00:00.000Z' });
      render();
      await settle();
      value.markStudying({}, 20, () => typed);
      Object.defineProperty(AppState, 'currentState', { value: 'background', configurable: true, writable: true });
      appStateHandler!('background');
      jest.setSystemTime(Date.now() + 60_000);
      Object.defineProperty(AppState, 'currentState', { value: 'active', configurable: true, writable: true });
      appStateHandler!('active'); // 回前台：还没取到，立刻重取
      await settle();
      expect(mockFetchLearningState).toHaveBeenCalledTimes(2);
      expect(value.serverStateLoaded).toBe(true);
      expect(value.session.wordId).toBe(typed ? 20 : 50);
      for (const slot of mockReactState.slots) {
        if (slot && typeof slot.cleanup === 'function') slot.cleanup();
      }
    }
  });

  it('切到后台以后另一台设备上才有的记录：宽限内也照常采用（人去了那台设备）；有作答会丢时仍保留', async () => {
    for (const unsaved of [false, true]) {
      jest.setSystemTime(new Date('2026-12-17T20:00:00.000Z')); // 每轮都从同一时刻切走
      mockReactState.slots = [];
      mockReactState.pendingEffects = [];
      mockFetchLearningState.mockReset();
      Object.defineProperty(AppState, 'currentState', { value: 'active', configurable: true, writable: true });
      (getLocal as jest.Mock).mockResolvedValueOnce(JSON.stringify({
        wordId: 20, word: '学习', module: 'word', lastUpdated: '2026-12-01T00:00:00.000Z',
      }));
      mockFetchLearningState
        .mockRejectedValueOnce(new Error('offline'))
        // 切走（12-17 20:00）之后 2 秒，另一台设备记下的
        .mockResolvedValueOnce({ ...SERVER_STATE, wordId: 50, word: '气候', module: 'sentence', lastUpdated: '2026-12-17T20:00:02.000Z' });
      render();
      await settle();
      value.markStudying({}, 20, () => unsaved);
      Object.defineProperty(AppState, 'currentState', { value: 'background', configurable: true, writable: true });
      appStateHandler!('background');
      jest.advanceTimersByTime(5000); // 第 5 秒重试取到：还在 30 秒宽限内
      await settle();
      expect(value.serverStateLoaded).toBe(true);
      expect(value.session.wordId).toBe(unsaved ? 20 : 50);
      for (const slot of mockReactState.slots) {
        if (slot && typeof slot.cleanup === 'function') slot.cleanup();
      }
    }
  });

  it('回前台的窗口：用户一动（点了下一步）就结束，迟到的服务器位置不把人从新页面带走', async () => {
    (getLocal as jest.Mock).mockResolvedValueOnce(JSON.stringify({
      wordId: 20, word: '学习', module: 'word', lastUpdated: '2026-12-01T00:00:00.000Z',
    }));
    const late = deferred<any>();
    mockFetchLearningState
      .mockRejectedValueOnce(new Error('offline'))
      .mockReturnValueOnce(late.promise);
    render();
    await settle();
    const wordPage = {};
    value.markStudying(wordPage, 20);
    Object.defineProperty(AppState, 'currentState', { value: 'background', configurable: true, writable: true });
    appStateHandler!('background');
    jest.setSystemTime(Date.now() + 60_000);
    Object.defineProperty(AppState, 'currentState', { value: 'active', configurable: true, writable: true });
    appStateHandler!('active'); // 回前台：立刻重取（请求挂着）
    await settle();
    // 用户回来接着学：点了下一步（触摸），翻到搭配页；新页还在取词，没登记
    value.noteUserActivity();
    value.markStudying(wordPage, null);
    late.resolve({ ...SERVER_STATE, wordId: 50, word: '气候', module: 'sentence', lastUpdated: '2026-12-10T00:00:00.000Z' });
    await settle();
    expect(value.serverStateLoaded).toBe(true);
    expect(value.session.wordId).toBe(20);
  });

  it('第一次取到的晚到、同一个词另一步：练习页有会丢的东西时先存着，不把练习页带走', async () => {
    for (const typed of [false, true]) {
      mockReactState.slots = [];
      mockReactState.pendingEffects = [];
      mockFetchLearningState.mockReset();
      (getLocal as jest.Mock).mockResolvedValueOnce(JSON.stringify({
        wordId: 50, word: '气候', module: 'exercise', lastUpdated: '2026-12-01T00:00:00.000Z',
      }));
      const late = deferred<any>();
      mockFetchLearningState.mockReturnValueOnce(late.promise);
      render();
      await settle();
      value.markStudying({}, 50, () => typed);
      late.resolve({ ...SERVER_STATE, wordId: 50, module: 'sentence', lastUpdated: '2026-12-10T00:00:00.000Z' });
      await settle();
      expect(value.serverStateLoaded).toBe(true);
      expect(value.session.module).toBe(typed ? 'exercise' : 'sentence');
      expect(value.serverMove === null).toBe(typed);
      for (const slot of mockReactState.slots) {
        if (slot && typeof slot.cleanup === 'function') slot.cleanup();
      }
    }
  });

  it('回前台时题上填着答案：不开回来的窗口，回来交完这道题后迟到的服务器位置也不把练习换掉', async () => {
    (getLocal as jest.Mock).mockResolvedValueOnce(JSON.stringify({
      wordId: 20, word: '学习', module: 'exercise', lastUpdated: '2026-12-01T00:00:00.000Z',
    }));
    const late = deferred<any>();
    mockFetchLearningState
      .mockRejectedValueOnce(new Error('offline'))
      .mockReturnValueOnce(late.promise);
    render();
    await settle();
    let typed = true;
    value.markStudying({}, 20, () => typed);
    Object.defineProperty(AppState, 'currentState', { value: 'background', configurable: true, writable: true });
    appStateHandler!('background');
    jest.setSystemTime(Date.now() + 60_000);
    Object.defineProperty(AppState, 'currentState', { value: 'active', configurable: true, writable: true });
    appStateHandler!('active');
    await settle();
    typed = false; // 回来 2 秒后交了这道题，存上了
    jest.setSystemTime(Date.now() + 2000);
    late.resolve({ ...SERVER_STATE, wordId: 50, word: '气候', module: 'sentence', lastUpdated: '2026-12-10T00:00:00.000Z' });
    await settle();
    expect(value.serverStateLoaded).toBe(true);
    expect(value.session.wordId).toBe(20);
  });

  it('后台暂存着切走后另一台设备的位置时，受保护页面自动记的步骤只记本机、不上传；回到前台再补传', async () => {
    const { saveLearningState } = jest.requireMock('@/lib/apiClient');
    (getLocal as jest.Mock).mockResolvedValueOnce(JSON.stringify({
      wordId: 20, word: '学习', module: 'sentence', lastUpdated: '2026-12-01T00:00:00.000Z',
    }));
    mockFetchLearningState
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce({ ...SERVER_STATE, wordId: 50, word: '气候', module: 'sentence', lastUpdated: '2026-12-17T20:00:02.000Z' });
    render();
    await settle();
    value.markStudying({}, 20, () => true); // 练习页填着答案
    Object.defineProperty(AppState, 'currentState', { value: 'background', configurable: true, writable: true });
    appStateHandler!('background');
    jest.advanceTimersByTime(5000);
    await settle();
    expect(value.session.wordId).toBe(20); // 受保护：暂存
    (saveLearningState as jest.Mock).mockClear();
    value.updateSession({ module: 'exercise' }); // 「已取到」后练习页自动记自己的步骤
    await settle();
    jest.advanceTimersByTime(2000);
    await settle();
    expect(value.session.module).toBe('exercise');
    expect(value.session.lastUpdated).toBe('2026-12-01T00:00:00.000Z');
    expect(saveLearningState).not.toHaveBeenCalled();
    // 人回来了（几秒后）：以这台设备此刻为准补传
    Object.defineProperty(AppState, 'currentState', { value: 'active', configurable: true, writable: true });
    appStateHandler!('active');
    await settle();
    jest.advanceTimersByTime(1500);
    await settle();
    expect(saveLearningState).toHaveBeenCalledTimes(1);
    expect(value.session.lastUpdated).not.toBe('2026-12-01T00:00:00.000Z');
  });

  it('后台只记在本机的步骤：之后保护解除、宽限到期换成了另一台设备的位置，回到前台不再补传本机的', async () => {
    const { saveLearningState } = jest.requireMock('@/lib/apiClient');
    (getLocal as jest.Mock).mockResolvedValueOnce(JSON.stringify({
      wordId: 20, word: '学习', module: 'sentence', lastUpdated: '2026-12-01T00:00:00.000Z',
    }));
    mockFetchLearningState
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce({ ...SERVER_STATE, wordId: 50, word: '气候', module: 'sentence', lastUpdated: '2026-12-17T20:00:02.000Z' });
    render();
    await settle();
    let keep = true;
    value.markStudying({}, 20, () => keep); // 练习页填着答案
    Object.defineProperty(AppState, 'currentState', { value: 'background', configurable: true, writable: true });
    appStateHandler!('background');
    jest.advanceTimersByTime(5000);
    await settle();
    expect(value.session.wordId).toBe(20); // 受保护：暂存
    (saveLearningState as jest.Mock).mockClear();
    value.updateSession({ module: 'exercise' });
    await settle();
    jest.advanceTimersByTime(2000);
    await settle();
    expect(saveLearningState).not.toHaveBeenCalled();
    keep = false; // 作答在后台存好了，没有会丢的了
    jest.advanceTimersByTime(30_000); // 宽限到期
    await settle();
    expect(value.session.wordId).toBe(50); // 换成了另一台设备的
    const adopted = value.session.lastUpdated;
    jest.advanceTimersByTime(2000);
    await settle();
    (saveLearningState as jest.Mock).mockClear();
    // 人回来了：本机后台记的那一步已经不算数，不补传，也不刷新时间
    Object.defineProperty(AppState, 'currentState', { value: 'active', configurable: true, writable: true });
    appStateHandler!('active');
    await settle();
    jest.advanceTimersByTime(1500);
    await settle();
    expect(saveLearningState).not.toHaveBeenCalled();
    expect(value.session.wordId).toBe(50);
    expect(value.session.lastUpdated).toBe(adopted);
  });

  it('守卫一直没被跟随组件解除：到点自己解除，并让各页重新看', async () => {
    (getLocal as jest.Mock).mockResolvedValueOnce(JSON.stringify({
      wordId: 50, word: '气候', module: 'word', lastUpdated: '2026-12-01T00:00:00.000Z',
    }));
    mockFetchLearningState.mockResolvedValueOnce({ ...SERVER_STATE, wordId: 50, module: 'sentence', lastUpdated: '2026-12-10T00:00:00.000Z' });
    render();
    await settle();
    expect(value.followTarget()).toEqual({ wordId: 50, module: 'sentence' });
    const epoch = value.followEpoch;
    jest.advanceTimersByTime(10_100);
    await settle();
    expect(value.followTarget()).toBeNull();
    expect(value.followEpoch).toBe(epoch + 1);
  });

  it('请求在途时回到前台、它随后失败：马上再取一次，不等退避', async () => {
    (getLocal as jest.Mock).mockResolvedValueOnce(JSON.stringify({
      wordId: 20, word: '学习', module: 'word', lastUpdated: '2026-12-01T00:00:00.000Z',
    }));
    const first = deferred<any>();
    mockFetchLearningState
      .mockReturnValueOnce(first.promise)
      .mockResolvedValueOnce({ ...SERVER_STATE, wordId: 50, word: '气候', module: 'sentence', lastUpdated: '2026-12-10T00:00:00.000Z' });
    render();
    await settle();
    expect(mockFetchLearningState).toHaveBeenCalledTimes(1);
    appStateHandler!('active'); // 在途：记一笔
    first.reject(new Error('offline'));
    await settle();
    await settle();
    expect(mockFetchLearningState).toHaveBeenCalledTimes(2); // 没推进定时器就又取了
    expect(value.serverStateLoaded).toBe(true);
  });

  it('重试才取到、本机没有在学的词：用服务器上的', async () => {
    mockFetchLearningState
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce({ ...SERVER_STATE, wordId: 50, word: '气候', module: 'sentence' });
    render();
    await settle();
    expect(value.session.wordId).toBeNull();
    jest.advanceTimersByTime(5000);
    await settle();
    expect(value.session.wordId).toBe(50);
    expect(value.session.module).toBe('sentence');
  });
});
