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

jest.mock('@/lib/storage', () => {
  const getLocal = jest.fn(async (_key?: string): Promise<string | null> => null);
  return {
    getLocal,
    // 带重试的读在这里就是读一次（重试本身见 authStorage 的测试），测试照旧通过 getLocal 控制
    getLocalWithRetry: (key: string) => getLocal(key),
    setLocal: jest.fn(async () => undefined),
    removeLocal: jest.fn(async () => undefined),
    removeLocalWithRetry: jest.fn(async () => undefined),
  };
});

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

  it('App 切到后台：在后台不拿出暂存的服务器位置（回来以后重取再定）；回来时没有会丢的东西就换成服务器上的，有作答没存上时一直算在学', async () => {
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
      expect(value.session.wordId).toBe(20); // 过了宽限也不在后台换：暂存的可能已经旧了
      mockFetchLearningState.mockResolvedValueOnce({ ...SERVER_STATE, wordId: 50, word: '气候', module: 'sentence', lastUpdated: '2026-12-10T00:00:00.000Z' });
      Object.defineProperty(AppState, 'currentState', { value: 'active', configurable: true, writable: true });
      appStateHandler!('active'); // 回来：重取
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

  it('在后台待了一分钟、定时器没跑（iOS 挂起）：回前台以重取到的最新位置为准，不先拿出离开前暂存的那份（不先跳去旧的）', async () => {
    (getLocal as jest.Mock).mockResolvedValueOnce(JSON.stringify({
      wordId: 20, word: '学习', module: 'word', lastUpdated: '2026-12-01T00:00:00.000Z',
    }));
    mockFetchLearningState
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce({ ...SERVER_STATE, wordId: 40, word: '天气', module: 'collocation', lastUpdated: '2026-12-10T00:00:00.000Z' })
      .mockResolvedValueOnce({ ...SERVER_STATE, wordId: 50, word: '气候', module: 'sentence', lastUpdated: '2026-12-17T20:00:30.000Z' });
    render();
    await settle();
    value.markStudying({}, 20);
    jest.advanceTimersByTime(5000);
    await settle();
    expect(value.session.wordId).toBe(20); // 正在学：词 40 先存着
    Object.defineProperty(AppState, 'currentState', { value: 'background', configurable: true, writable: true });
    appStateHandler!('background');
    jest.setSystemTime(Date.now() + 60_000); // 时钟走了一分钟，定时器一个都没跑
    Object.defineProperty(AppState, 'currentState', { value: 'active', configurable: true, writable: true });
    appStateHandler!('active');
    await settle();
    expect(value.session.wordId).toBe(50);
    expect(value.serverMove).toMatchObject({ seq: 1, module: 'sentence' }); // 只跟了一次，没先跳去词 40
  });

  it('回来重取到的是空位置（服务器上清空了）：离开前暂存的那份作废，离开学习页以后不再被拿出来', async () => {
    (getLocal as jest.Mock).mockResolvedValueOnce(JSON.stringify({
      wordId: 20, word: '学习', module: 'word', lastUpdated: '2026-12-01T00:00:00.000Z',
    }));
    mockFetchLearningState
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce({ ...SERVER_STATE, wordId: 40, word: '天气', module: 'collocation', lastUpdated: '2026-12-10T00:00:00.000Z' })
      .mockResolvedValueOnce({ wordId: null, word: null, module: null, vksLevel: null, recommendationId: null, lastUpdated: '2026-12-17T20:00:30.000Z' });
    render();
    await settle();
    const page = {};
    value.markStudying(page, 20);
    jest.advanceTimersByTime(5000);
    await settle();
    Object.defineProperty(AppState, 'currentState', { value: 'background', configurable: true, writable: true });
    appStateHandler!('background');
    jest.setSystemTime(Date.now() + 60_000);
    Object.defineProperty(AppState, 'currentState', { value: 'active', configurable: true, writable: true });
    appStateHandler!('active');
    await settle();
    expect(mockFetchLearningState).toHaveBeenCalledTimes(3);
    value.markStudying(page, null);
    jest.advanceTimersByTime(15_100);
    await settle();
    expect(value.session.wordId).toBe(20);
  });

  it('在后台待了一分钟、回来重取失败：离开前暂存的那份还在，离开学习页以后照旧采用', async () => {
    (getLocal as jest.Mock).mockResolvedValueOnce(JSON.stringify({
      wordId: 20, word: '学习', module: 'word', lastUpdated: '2026-12-01T00:00:00.000Z',
    }));
    mockFetchLearningState
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce({ ...SERVER_STATE, wordId: 40, word: '天气', module: 'collocation', lastUpdated: '2026-12-10T00:00:00.000Z' })
      .mockRejectedValue(new Error('offline')); // 回来以后一直断网
    render();
    await settle();
    const page = {};
    value.markStudying(page, 20);
    jest.advanceTimersByTime(5000);
    await settle();
    Object.defineProperty(AppState, 'currentState', { value: 'background', configurable: true, writable: true });
    appStateHandler!('background');
    jest.setSystemTime(Date.now() + 60_000);
    Object.defineProperty(AppState, 'currentState', { value: 'active', configurable: true, writable: true });
    appStateHandler!('active');
    await settle();
    expect(value.session.wordId).toBe(20);
    value.noteUserActivity(); // 回来以后接着学
    value.markStudying(page, null); // 离开学习页
    jest.advanceTimersByTime(15_100);
    await settle();
    expect(value.session.wordId).toBe(40);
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

  it('后台只记在本机的步骤：之后保护解除，回来重取换成了另一台设备的位置，不再补传本机的', async () => {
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
    jest.advanceTimersByTime(30_000); // 宽限到期：在后台不拿出暂存的（回来以后重取再定）
    await settle();
    expect(value.session.wordId).toBe(20);
    jest.advanceTimersByTime(2000);
    await settle();
    (saveLearningState as jest.Mock).mockClear();
    // 人回来了：重取到另一台设备的位置，采用；本机后台记的那一步已经不算数，不补传，也不刷新时间
    mockFetchLearningState.mockResolvedValueOnce({ ...SERVER_STATE, wordId: 50, word: '气候', module: 'sentence', lastUpdated: '2026-12-17T20:00:02.000Z' });
    Object.defineProperty(AppState, 'currentState', { value: 'active', configurable: true, writable: true });
    appStateHandler!('active');
    await settle();
    jest.advanceTimersByTime(1500);
    await settle();
    expect(saveLearningState).not.toHaveBeenCalled();
    expect(value.session.wordId).toBe(50);
    expect(value.session.lastUpdated).toBe('2026-12-17T20:00:02.000Z');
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

  // 取到过以后：App 一直开着（在后台挂着），人去另一台设备学了一阵再回来，也要知道那边学到了哪
  const loadOnceThenStudy = async (keep: () => boolean) => {
    (getLocal as jest.Mock).mockResolvedValueOnce(JSON.stringify({
      wordId: 20, word: '学习', module: 'word', lastUpdated: '2026-12-17T19:00:00.000Z',
    }));
    mockFetchLearningState.mockResolvedValueOnce(null); // 第一次取到：服务器上没有更新的
    render();
    await settle();
    expect(value.serverStateLoaded).toBe(true);
    expect(mockFetchLearningState).toHaveBeenCalledTimes(1);
    const page = {};
    value.markStudying(page, 20, keep);
    return page;
  };
  const leaveFor = async (ms: number, advanceTimers: boolean) => {
    Object.defineProperty(AppState, 'currentState', { value: 'background', configurable: true, writable: true });
    appStateHandler!('background');
    if (advanceTimers) jest.advanceTimersByTime(ms);
    else jest.setSystemTime(Date.now() + ms); // iOS 挂起：时钟走了，定时器没跑
    Object.defineProperty(AppState, 'currentState', { value: 'active', configurable: true, writable: true });
    appStateHandler!('active');
    await settle();
  };

  it('取到过以后：离开不满 30 秒回来不再取；离开一分钟回来再取，另一台设备更新的位置照常采用并跟过去', async () => {
    await loadOnceThenStudy(() => false);
    await leaveFor(10_000, true);
    expect(mockFetchLearningState).toHaveBeenCalledTimes(1);
    expect(value.session.wordId).toBe(20);

    // 切走以后另一台设备记下的
    mockFetchLearningState.mockResolvedValueOnce({ ...SERVER_STATE, wordId: 50, word: '气候', module: 'sentence', lastUpdated: '2026-12-17T20:00:40.000Z' });
    await leaveFor(60_000, false);
    expect(mockFetchLearningState).toHaveBeenCalledTimes(2);
    expect(value.session.wordId).toBe(50);
    expect(value.session.module).toBe('sentence');
    expect(value.serverMove).toMatchObject({ seq: 1, module: 'sentence' });
  });

  it('取到过以后离开一分钟、回来时页面上有会丢的东西：再取，但先存着；离开学习页以后再按时间比较', async () => {
    const page = await loadOnceThenStudy(() => true);
    mockFetchLearningState.mockResolvedValueOnce({ ...SERVER_STATE, wordId: 50, word: '气候', module: 'sentence', lastUpdated: '2026-12-17T20:00:40.000Z' });
    await leaveFor(60_000, false);
    expect(mockFetchLearningState).toHaveBeenCalledTimes(2);
    expect(value.session.wordId).toBe(20);
    expect(value.serverMove).toBeNull();
    value.markStudying(page, null); // 离开学习页
    jest.advanceTimersByTime(15_100); // 交接时间过了没人接手
    await settle();
    expect(value.session.wordId).toBe(50);
  });

  it('取到过以后离开一分钟、回来再取失败：照常隔 5 秒再取，取到就用', async () => {
    await loadOnceThenStudy(() => false);
    mockFetchLearningState
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce({ ...SERVER_STATE, wordId: 50, word: '气候', module: 'sentence', lastUpdated: '2026-12-17T20:00:40.000Z' });
    await leaveFor(60_000, false);
    expect(mockFetchLearningState).toHaveBeenCalledTimes(2);
    expect(value.session.wordId).toBe(20);
    expect(value.serverStateLoaded).toBe(true); // 已经取到过：各页照常记学习位置
    jest.advanceTimersByTime(5000);
    await settle();
    expect(mockFetchLearningState).toHaveBeenCalledTimes(3);
    expect(value.session.wordId).toBe(50);
  });

  it('回来重取失败、又切到后台：在后台超过 30 秒时重试取到的先存着（不在后台把页面带去看板），回来重取到最新的再跟过去', async () => {
    await loadOnceThenStudy(() => false);
    mockFetchLearningState
      .mockRejectedValueOnce(new Error('offline')) // 回来重取失败
      .mockRejectedValueOnce(new Error('offline')) // 后台第 5 秒
      .mockRejectedValueOnce(new Error('offline')) // 后台第 15 秒
      // 后台第 35 秒联网了：另一台设备练完到了看板
      .mockResolvedValueOnce({ ...SERVER_STATE, wordId: 40, word: '天气', module: 'dashboard', lastUpdated: '2026-12-17T20:01:20.000Z' })
      // 回来重取：那边接着学到了词 50 的例句
      .mockResolvedValueOnce({ ...SERVER_STATE, wordId: 50, word: '气候', module: 'sentence', lastUpdated: '2026-12-17T20:02:20.000Z' });
    await leaveFor(60_000, false);
    expect(mockFetchLearningState).toHaveBeenCalledTimes(2);
    expect(value.session.wordId).toBe(20);
    Object.defineProperty(AppState, 'currentState', { value: 'background', configurable: true, writable: true });
    appStateHandler!('background'); // 又切走
    for (const ms of [5000, 10_000, 20_000]) {
      jest.advanceTimersByTime(ms);
      await settle();
    }
    expect(mockFetchLearningState).toHaveBeenCalledTimes(5);
    expect(value.session.wordId).toBe(20); // 在后台不并进来
    expect(value.serverMove).toBeNull(); // 页面没被带去看板
    jest.advanceTimersByTime(60_000);
    await settle();
    Object.defineProperty(AppState, 'currentState', { value: 'active', configurable: true, writable: true });
    appStateHandler!('active');
    await settle();
    expect(mockFetchLearningState).toHaveBeenCalledTimes(6);
    expect(value.session.wordId).toBe(50);
    expect(value.serverMove).toMatchObject({ seq: 1, module: 'sentence' }); // 只跟了这一次
  });

  it('回来重取失败、又切到后台，在后台重试取到了、回来重取又失败：存着的那份不丢，离开学习页以后照旧按时间比较', async () => {
    const page = await loadOnceThenStudy(() => false);
    mockFetchLearningState
      .mockRejectedValueOnce(new Error('offline'))
      .mockRejectedValueOnce(new Error('offline'))
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce({ ...SERVER_STATE, wordId: 40, word: '天气', module: 'collocation', lastUpdated: '2026-12-17T20:01:20.000Z' })
      .mockRejectedValue(new Error('offline')); // 回来以后一直断网
    await leaveFor(60_000, false);
    Object.defineProperty(AppState, 'currentState', { value: 'background', configurable: true, writable: true });
    appStateHandler!('background');
    for (const ms of [5000, 10_000, 20_000]) {
      jest.advanceTimersByTime(ms);
      await settle();
    }
    expect(value.session.wordId).toBe(20);
    jest.advanceTimersByTime(60_000);
    await settle();
    Object.defineProperty(AppState, 'currentState', { value: 'active', configurable: true, writable: true });
    appStateHandler!('active');
    await settle();
    expect(value.session.wordId).toBe(20); // 回来重取失败，人在学习页上：不换
    value.noteUserActivity(); // 回来以后接着学
    value.markStudying(page, null); // 离开学习页
    jest.advanceTimersByTime(15_100);
    await settle();
    expect(value.session.wordId).toBe(40);
  });

  it('一直没取到、切到后台超过 30 秒才第一次取到（另一台设备切走以前记的）：先存着；这时补记的步骤只记本机、不上传，回来重取后采用', async () => {
    const { saveLearningState } = jest.requireMock('@/lib/apiClient');
    (getLocal as jest.Mock).mockResolvedValueOnce(JSON.stringify({
      wordId: 20, word: '学习', module: 'word', lastUpdated: '2026-12-17T19:00:00.000Z',
    }));
    const other = { ...SERVER_STATE, wordId: 50, word: '气候', module: 'collocation', lastUpdated: '2026-12-17T20:00:30.000Z' };
    mockFetchLearningState
      .mockRejectedValueOnce(new Error('offline')) // 第 0 秒
      .mockRejectedValueOnce(new Error('offline')) // 第 5 秒
      .mockRejectedValueOnce(new Error('offline')) // 第 15 秒
      .mockRejectedValueOnce(new Error('offline')) // 第 35 秒
      .mockResolvedValueOnce(other) // 第 75 秒：在后台 39 秒了，第一次取到
      .mockResolvedValueOnce(other); // 回来重取
    render();
    await settle();
    value.markStudying({}, 20); // 翻到了例句页（还没取到，例句页不记步骤）
    for (const ms of [5000, 10_000, 20_000]) {
      jest.advanceTimersByTime(ms);
      await settle();
    }
    expect(mockFetchLearningState).toHaveBeenCalledTimes(4);
    jest.advanceTimersByTime(1000); // 第 36 秒切走：另一台设备第 30 秒记的在这之前
    Object.defineProperty(AppState, 'currentState', { value: 'background', configurable: true, writable: true });
    appStateHandler!('background');
    jest.advanceTimersByTime(39_000);
    await settle();
    expect(mockFetchLearningState).toHaveBeenCalledTimes(5);
    expect(value.serverStateLoaded).toBe(true);
    expect(value.session.wordId).toBe(20); // 在后台不并进来
    (saveLearningState as jest.Mock).mockClear();
    value.updateSession({ module: 'sentence' }); // 取到了：例句页补记自己的步骤
    await settle();
    jest.advanceTimersByTime(2000);
    await settle();
    expect(saveLearningState).not.toHaveBeenCalled(); // 不按「现在」上传、盖掉另一台设备的
    expect(value.session.lastUpdated).toBe('2026-12-17T19:00:00.000Z');
    jest.advanceTimersByTime(60_000);
    await settle();
    Object.defineProperty(AppState, 'currentState', { value: 'active', configurable: true, writable: true });
    appStateHandler!('active');
    await settle();
    jest.advanceTimersByTime(2000);
    await settle();
    expect(mockFetchLearningState).toHaveBeenCalledTimes(6);
    expect(saveLearningState).not.toHaveBeenCalled(); // 回来也不补传本机那一步
    expect(value.session.wordId).toBe(50);
    expect(value.serverMove).toMatchObject({ seq: 1, module: 'collocation' });
  });

  it('页面上有会丢的东西、切到后台超过 30 秒才取到另一台设备切走以前记的：照旧（先存着、不跳），这时补记的步骤照常上传（人在那之后才离开这台设备）', async () => {
    const { saveLearningState } = jest.requireMock('@/lib/apiClient');
    (getLocal as jest.Mock).mockResolvedValueOnce(JSON.stringify({
      wordId: 20, word: '学习', module: 'exercise', lastUpdated: '2026-12-17T19:00:00.000Z',
    }));
    mockFetchLearningState
      .mockRejectedValueOnce(new Error('offline'))
      .mockRejectedValueOnce(new Error('offline'))
      .mockRejectedValueOnce(new Error('offline'))
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce({ ...SERVER_STATE, wordId: 50, word: '气候', module: 'collocation', lastUpdated: '2026-12-17T20:00:30.000Z' });
    render();
    await settle();
    value.markStudying({}, 20, () => true); // 练习页，题上填着答案
    for (const ms of [5000, 10_000, 20_000]) {
      jest.advanceTimersByTime(ms);
      await settle();
    }
    jest.advanceTimersByTime(1000);
    Object.defineProperty(AppState, 'currentState', { value: 'background', configurable: true, writable: true });
    appStateHandler!('background');
    jest.advanceTimersByTime(39_000);
    await settle();
    expect(value.serverStateLoaded).toBe(true);
    expect(value.session.wordId).toBe(20);
    expect(value.serverMove).toBeNull();
    (saveLearningState as jest.Mock).mockClear();
    value.updateSession({ module: 'dashboard' }); // 练习在后台收尾了
    await settle();
    jest.advanceTimersByTime(2000);
    await settle();
    expect(saveLearningState).toHaveBeenCalledTimes(1);
  });

  // 一直没取到：第 0、5、15、35 秒都失败，第 36 秒切到后台，第 75 秒（在后台 39 秒）第一次取到
  const firstFetchAfterAway = async (server: object, page: () => void) => {
    (getLocal as jest.Mock).mockResolvedValueOnce(JSON.stringify({
      wordId: 20, word: '学习', module: 'word', lastUpdated: '2026-12-17T19:00:00.000Z',
    }));
    mockFetchLearningState
      .mockRejectedValueOnce(new Error('offline'))
      .mockRejectedValueOnce(new Error('offline'))
      .mockRejectedValueOnce(new Error('offline'))
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(server);
    render();
    await settle();
    page();
    for (const ms of [5000, 10_000, 20_000]) {
      jest.advanceTimersByTime(ms);
      await settle();
    }
    jest.advanceTimersByTime(1000);
    Object.defineProperty(AppState, 'currentState', { value: 'background', configurable: true, writable: true });
    appStateHandler!('background');
    jest.advanceTimersByTime(39_000);
    await settle();
    expect(mockFetchLearningState).toHaveBeenCalledTimes(5);
  };

  it('停在首页、看板这类不在学的页面：后台超过 30 秒时取到的照旧并进来（这些页面不跟着跳）', async () => {
    await firstFetchAfterAway(
      { ...SERVER_STATE, wordId: 40, word: '天气', module: 'dashboard', lastUpdated: '2026-12-17T20:00:30.000Z' },
      () => { value.enterNotStudyingPage(); },
    );
    expect(value.session.wordId).toBe(40);
    expect(value.session.module).toBe('dashboard');
  });

  it('停在自评页这类页面：后台超过 30 秒时取到的先存着；回来重取失败，进了首页就拿出来采用', async () => {
    await firstFetchAfterAway(
      { ...SERVER_STATE, wordId: 40, word: '天气', module: 'entrance', lastUpdated: '2026-12-17T20:00:30.000Z' },
      () => undefined,
    );
    expect(value.session.wordId).toBe(20);
    mockFetchLearningState.mockRejectedValue(new Error('offline')); // 回来以后一直断网
    jest.advanceTimersByTime(60_000);
    await settle();
    Object.defineProperty(AppState, 'currentState', { value: 'active', configurable: true, writable: true });
    appStateHandler!('active');
    await settle();
    expect(mockFetchLearningState).toHaveBeenCalledTimes(6);
    expect(value.session.wordId).toBe(20);
    value.enterNotStudyingPage(); // 回到首页
    await settle();
    expect(value.session.wordId).toBe(40);
  });

  it('后台超过 30 秒时取到的比本机旧：先存着也不影响本机，这时补记的步骤照常上传', async () => {
    const { saveLearningState } = jest.requireMock('@/lib/apiClient');
    (getLocal as jest.Mock).mockResolvedValueOnce(JSON.stringify({
      wordId: 20, word: '学习', module: 'word', lastUpdated: '2026-12-17T19:00:00.000Z',
    }));
    mockFetchLearningState
      .mockRejectedValueOnce(new Error('offline'))
      .mockRejectedValueOnce(new Error('offline'))
      .mockRejectedValueOnce(new Error('offline'))
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce({ ...SERVER_STATE, wordId: 50, word: '气候', module: 'collocation', lastUpdated: '2026-12-17T18:00:00.000Z' });
    render();
    await settle();
    value.markStudying({}, 20);
    for (const ms of [5000, 10_000, 20_000]) {
      jest.advanceTimersByTime(ms);
      await settle();
    }
    jest.advanceTimersByTime(1000);
    Object.defineProperty(AppState, 'currentState', { value: 'background', configurable: true, writable: true });
    appStateHandler!('background');
    jest.advanceTimersByTime(39_000);
    await settle();
    expect(value.serverStateLoaded).toBe(true);
    (saveLearningState as jest.Mock).mockClear();
    value.updateSession({ module: 'sentence' });
    await settle();
    jest.advanceTimersByTime(2000);
    await settle();
    expect(saveLearningState).toHaveBeenCalledTimes(1);
    expect(value.session.wordId).toBe(20);
    expect(value.session.module).toBe('sentence');
  });

  it('回来那一刻拿出来比较的暂存旧位置被丢弃：不关回来的窗口，随后重取到的另一台设备的新位置照常采用', async () => {
    (getLocal as jest.Mock).mockResolvedValueOnce(JSON.stringify({
      wordId: 20, word: '学习', module: 'word', lastUpdated: '2026-12-17T19:00:00.000Z',
    }));
    mockFetchLearningState
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce({ ...SERVER_STATE, wordId: 30, word: '天气', module: 'word', lastUpdated: '2026-12-17T19:30:00.000Z' });
    render();
    await settle();
    value.markStudying({}, 20);
    jest.advanceTimersByTime(5000);
    await settle();
    expect(value.session.wordId).toBe(20); // 正在学：先存着
    value.updateSession({ module: 'collocation' }); // 本机接着学，记下的位置比暂存的那份新
    await settle();
    mockFetchLearningState.mockResolvedValueOnce({ ...SERVER_STATE, wordId: 50, word: '气候', module: 'sentence', lastUpdated: '2026-12-17T20:01:30.000Z' });
    await leaveFor(60_000, false);
    expect(mockFetchLearningState).toHaveBeenCalledTimes(3);
    expect(value.session.wordId).toBe(50);
    expect(value.session.module).toBe('sentence');
  });

  it('取成功后退避从头算：之后离开一阵回来再取失败，隔 5 秒就再取（不接着上次的 40 秒）', async () => {
    mockFetchLearningState
      .mockRejectedValueOnce(new Error('offline'))
      .mockRejectedValueOnce(new Error('offline'))
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(null);
    render();
    await settle();
    for (const ms of [5000, 10_000, 20_000]) {
      jest.advanceTimersByTime(ms);
      await settle();
    }
    expect(mockFetchLearningState).toHaveBeenCalledTimes(4);
    expect(value.serverStateLoaded).toBe(true);
    mockFetchLearningState.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(null);
    await leaveFor(60_000, false);
    expect(mockFetchLearningState).toHaveBeenCalledTimes(5);
    jest.advanceTimersByTime(5000);
    await settle();
    expect(mockFetchLearningState).toHaveBeenCalledTimes(6);
  });

  it('iOS 回来时先 inactive 再 active：同一次回前台只发一个请求，它失败了照常等 5 秒再取', async () => {
    await loadOnceThenStudy(() => false);
    const resync = deferred<any>();
    mockFetchLearningState.mockReturnValueOnce(resync.promise).mockResolvedValueOnce(null);
    Object.defineProperty(AppState, 'currentState', { value: 'background', configurable: true, writable: true });
    appStateHandler!('background');
    jest.setSystemTime(Date.now() + 60_000);
    Object.defineProperty(AppState, 'currentState', { value: 'inactive', configurable: true, writable: true });
    appStateHandler!('inactive');
    Object.defineProperty(AppState, 'currentState', { value: 'active', configurable: true, writable: true });
    appStateHandler!('active');
    await settle();
    expect(mockFetchLearningState).toHaveBeenCalledTimes(2);
    resync.reject(new Error('offline'));
    await settle();
    await settle();
    expect(mockFetchLearningState).toHaveBeenCalledTimes(2); // 没有马上连发第二次
    jest.advanceTimersByTime(5000);
    await settle();
    expect(mockFetchLearningState).toHaveBeenCalledTimes(3);
  });

  it('后台只记在本机的步骤，离开超过 30 秒才回来：不按「现在」补传，重取到的新位置也先存着（受保护），离开后再按时间比', async () => {
    const { saveLearningState } = jest.requireMock('@/lib/apiClient');
    (getLocal as jest.Mock).mockResolvedValueOnce(JSON.stringify({
      wordId: 20, word: '学习', module: 'sentence', lastUpdated: '2026-12-01T00:00:00.000Z',
    }));
    mockFetchLearningState
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce({ ...SERVER_STATE, wordId: 50, word: '气候', module: 'sentence', lastUpdated: '2026-12-17T20:00:02.000Z' });
    render();
    await settle();
    const page = {};
    let typed = true;
    value.markStudying(page, 20, () => typed); // 练习页填着答案
    Object.defineProperty(AppState, 'currentState', { value: 'background', configurable: true, writable: true });
    appStateHandler!('background');
    jest.advanceTimersByTime(5000);
    await settle();
    expect(value.session.wordId).toBe(20); // 受保护：暂存
    (saveLearningState as jest.Mock).mockClear();
    value.updateSession({ module: 'exercise' }); // 「已取到」后练习页自动记自己的步骤：只记本机
    await settle();
    // 另一台设备接着学到了词 80；这边一分钟后才回来（定时器没跑）
    mockFetchLearningState.mockResolvedValueOnce({ ...SERVER_STATE, wordId: 80, word: '而', module: 'word', lastUpdated: '2026-12-17T20:00:50.000Z' });
    jest.setSystemTime(Date.now() + 60_000);
    Object.defineProperty(AppState, 'currentState', { value: 'active', configurable: true, writable: true });
    appStateHandler!('active');
    await settle();
    jest.advanceTimersByTime(1500);
    await settle();
    expect(saveLearningState).not.toHaveBeenCalled();
    expect(value.session.lastUpdated).toBe('2026-12-01T00:00:00.000Z');
    expect(value.session.wordId).toBe(20); // 还受保护：先存着
    typed = false;
    value.markStudying(page, null); // 交完题离开练习页
    jest.advanceTimersByTime(15_100);
    await settle();
    expect(value.session.wordId).toBe(80);
  });

  it('切走时防抖中的保存立刻发出（不等回来才发、盖掉另一台设备的新进度），之后不重发；在后台记下的也不等防抖', async () => {
    const { saveLearningState } = jest.requireMock('@/lib/apiClient');
    mockFetchLearningState.mockResolvedValueOnce(null);
    render();
    await settle();
    (saveLearningState as jest.Mock).mockClear();
    value.updateSession({ wordId: 20, word: '学习', module: 'word' });
    await settle();
    expect(saveLearningState).not.toHaveBeenCalled(); // 还在 1 秒防抖里
    Object.defineProperty(AppState, 'currentState', { value: 'inactive', configurable: true, writable: true });
    appStateHandler!('inactive'); // iOS 切走先到 inactive
    await settle();
    expect(saveLearningState).toHaveBeenCalledTimes(1);
    expect(saveLearningState).toHaveBeenLastCalledWith('guest_1', expect.objectContaining({ wordId: 20, module: 'word' }), expect.objectContaining({ seq: expect.any(Number) }));
    Object.defineProperty(AppState, 'currentState', { value: 'background', configurable: true, writable: true });
    appStateHandler!('background');
    jest.advanceTimersByTime(1500);
    await settle();
    expect(saveLearningState).toHaveBeenCalledTimes(1); // 防抖定时器已撤，不再发第二次
    value.updateSession({ module: 'collocation' }); // 后台里记下的（没有暂存的服务器位置，照常上传）
    await settle();
    expect(saveLearningState).toHaveBeenCalledTimes(2);
    expect(saveLearningState).toHaveBeenLastCalledWith('guest_1', expect.objectContaining({ wordId: 20, module: 'collocation' }), expect.objectContaining({ seq: expect.any(Number) }));
  });

  it('保存带上「记下以来过了多久」：排在慢请求后面、挂起一分钟才发出的，服务器据此知道它是旧的', async () => {
    const { saveLearningState } = jest.requireMock('@/lib/apiClient');
    mockFetchLearningState.mockResolvedValueOnce(null);
    render();
    await settle();
    const slow = deferred<void>();
    (saveLearningState as jest.Mock).mockClear().mockReturnValueOnce(slow.promise);
    const t0 = Date.now();
    value.updateSession({ wordId: 20, word: '学习', module: 'word' });
    jest.advanceTimersByTime(1000);
    await settle();
    expect(saveLearningState).toHaveBeenCalledTimes(1);
    const first = (saveLearningState as jest.Mock).mock.calls[0][2];
    expect(first.recordedAt).toBe(t0); // 记下的时刻，不是防抖到点的时刻
    expect(typeof first.clientId).toBe('string');
    value.updateSession({ module: 'collocation' });
    Object.defineProperty(AppState, 'currentState', { value: 'background', configurable: true, writable: true });
    appStateHandler!('background'); // 切走：立刻发出，但排在还没回来的那个后面
    await settle();
    expect(saveLearningState).toHaveBeenCalledTimes(1);
    jest.setSystemTime(Date.now() + 60_000); // 挂起一分钟
    slow.resolve();
    await settle();
    expect(saveLearningState).toHaveBeenCalledTimes(2);
    const [, body, origin] = (saveLearningState as jest.Mock).mock.calls[1];
    expect(body.module).toBe('collocation');
    expect(Date.now() - origin.recordedAt).toBeGreaterThanOrEqual(60_000); // 发出时算出的「多久以前」包括挂起的一分钟
    // 同一个来源、顺序号往后排：服务器按顺序号定同一来源的先后
    expect(origin.clientId).toBe(first.clientId);
    expect(origin.seq).toBeGreaterThan(first.seq);
  });

  it('iOS 回来时 inactive 发出的重取在 active 之前就失败了：同一次回前台不再发第二个，照常等 5 秒', async () => {
    await loadOnceThenStudy(() => false);
    mockFetchLearningState.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(null);
    Object.defineProperty(AppState, 'currentState', { value: 'background', configurable: true, writable: true });
    appStateHandler!('background');
    jest.setSystemTime(Date.now() + 60_000);
    Object.defineProperty(AppState, 'currentState', { value: 'inactive', configurable: true, writable: true });
    appStateHandler!('inactive');
    await settle();
    await settle(); // 断网，很快就失败了
    expect(mockFetchLearningState).toHaveBeenCalledTimes(2);
    Object.defineProperty(AppState, 'currentState', { value: 'active', configurable: true, writable: true });
    appStateHandler!('active');
    await settle();
    expect(mockFetchLearningState).toHaveBeenCalledTimes(2);
    jest.advanceTimersByTime(4900);
    await settle();
    expect(mockFetchLearningState).toHaveBeenCalledTimes(2);
    jest.advanceTimersByTime(200); // 退避没跳级：还是 5 秒
    await settle();
    expect(mockFetchLearningState).toHaveBeenCalledTimes(3);
  });

  it('离开期间发出、回来以后才成功的旧请求：不用（不把页面带走），接着再取一次，另一台设备在这期间记下的位置照常采用并跟过去', async () => {
    (getLocal as jest.Mock).mockResolvedValueOnce(JSON.stringify({
      wordId: 20, word: '学习', module: 'word', lastUpdated: '2026-12-17T19:00:00.000Z',
    }));
    const stale = deferred<any>();
    mockFetchLearningState
      .mockRejectedValueOnce(new Error('offline'))
      .mockReturnValueOnce(stale.promise)
      .mockResolvedValueOnce({ ...SERVER_STATE, wordId: 50, word: '气候', module: 'sentence', lastUpdated: '2026-12-17T20:01:00.000Z' });
    render();
    await settle();
    expect(mockFetchLearningState).toHaveBeenCalledTimes(1); // 没取到，5 秒后再取
    value.markStudying({}, 20, () => false); // 在学本机的词 20（没有会丢的东西）
    Object.defineProperty(AppState, 'currentState', { value: 'background', configurable: true, writable: true });
    appStateHandler!('background');
    jest.advanceTimersByTime(5000); // 在后台时退避到点，发出第二个请求，迟迟不回
    await settle();
    expect(mockFetchLearningState).toHaveBeenCalledTimes(2);
    jest.setSystemTime(Date.now() + 60_000);
    Object.defineProperty(AppState, 'currentState', { value: 'active', configurable: true, writable: true });
    appStateHandler!('active');
    await settle();
    expect(mockFetchLearningState).toHaveBeenCalledTimes(2); // 在途：不并发
    // 它读到的是离开期间的服务器：比本机新的词 40，但另一台设备随后又学到了词 50
    const third = deferred<any>();
    mockFetchLearningState.mockReset().mockReturnValueOnce(third.promise);
    stale.resolve({ ...SERVER_STATE, wordId: 40, word: '天气', module: 'word', lastUpdated: '2026-12-17T20:00:30.000Z' });
    await settle();
    await settle();
    expect(mockFetchLearningState).toHaveBeenCalledTimes(1); // 接着再取
    expect(value.session.wordId).toBe(20); // 旧快照不用：页面不被带去词 40
    expect(value.serverMove).toBeNull();
    third.resolve({ ...SERVER_STATE, wordId: 50, word: '气候', module: 'sentence', lastUpdated: '2026-12-17T20:01:00.000Z' });
    await settle();
    expect(value.serverStateLoaded).toBe(true);
    expect(value.session.wordId).toBe(50);
    expect(value.serverMove).toMatchObject({ module: 'sentence' });
  });

  it('从没取到过时，离开前发出的旧请求回来以后才到：不算取到（各页还不记学习位置），等回来以后的那次取到才算', async () => {
    const stale = deferred<any>();
    const fresh = deferred<any>();
    mockFetchLearningState
      .mockRejectedValueOnce(new Error('offline'))
      .mockReturnValueOnce(stale.promise)
      .mockReturnValueOnce(fresh.promise);
    render();
    await settle();
    Object.defineProperty(AppState, 'currentState', { value: 'background', configurable: true, writable: true });
    appStateHandler!('background');
    jest.advanceTimersByTime(5000);
    await settle();
    jest.setSystemTime(Date.now() + 60_000);
    Object.defineProperty(AppState, 'currentState', { value: 'active', configurable: true, writable: true });
    appStateHandler!('active');
    await settle();
    stale.resolve(null);
    await settle();
    await settle();
    expect(mockFetchLearningState).toHaveBeenCalledTimes(3);
    expect(value.serverStateLoaded).toBe(false);
    fresh.resolve({ ...SERVER_STATE, wordId: 50, word: '气候', module: 'sentence', lastUpdated: '2026-12-17T20:01:00.000Z' });
    await settle();
    expect(value.serverStateLoaded).toBe(true);
    expect(value.session.wordId).toBe(50);
  });

  it('iOS 回来时 inactive 撞上离开前的在途请求、它在 active 之前就结束：随后马上再取的那次算这次回来发的，active 不再发', async () => {
    const stale = deferred<any>();
    const refetch = deferred<any>();
    mockFetchLearningState
      .mockRejectedValueOnce(new Error('offline'))
      .mockReturnValueOnce(stale.promise)
      .mockReturnValueOnce(refetch.promise)
      .mockResolvedValueOnce(null);
    render();
    await settle();
    Object.defineProperty(AppState, 'currentState', { value: 'background', configurable: true, writable: true });
    appStateHandler!('background');
    jest.advanceTimersByTime(5000); // 退避到点，在后台发出第二个请求
    await settle();
    jest.setSystemTime(Date.now() + 60_000);
    Object.defineProperty(AppState, 'currentState', { value: 'inactive', configurable: true, writable: true });
    appStateHandler!('inactive'); // 回来：先 inactive，重取撞上在途的那个
    await settle();
    stale.resolve(null); // 它在 active 之前结束，马上再取一次
    await settle();
    await settle();
    expect(mockFetchLearningState).toHaveBeenCalledTimes(3);
    Object.defineProperty(AppState, 'currentState', { value: 'active', configurable: true, writable: true });
    appStateHandler!('active');
    await settle();
    expect(mockFetchLearningState).toHaveBeenCalledTimes(3);
    refetch.reject(new Error('offline')); // 再取的那次失败：照常等 5 秒，不马上连发
    await settle();
    await settle();
    expect(mockFetchLearningState).toHaveBeenCalledTimes(3);
    jest.advanceTimersByTime(5000);
    await settle();
    expect(mockFetchLearningState).toHaveBeenCalledTimes(4);
  });

  it('回来重取还在途时又切走、再回来：这是另一次回前台，在途的那个失败了马上再取', async () => {
    await loadOnceThenStudy(() => false);
    const resync = deferred<any>();
    mockFetchLearningState.mockReturnValueOnce(resync.promise).mockResolvedValueOnce(null);
    await leaveFor(60_000, false); // 第一次回来：重取，在途
    expect(mockFetchLearningState).toHaveBeenCalledTimes(2);
    await leaveFor(5_000, false); // 又切走一下再回来
    expect(mockFetchLearningState).toHaveBeenCalledTimes(2); // 在途：不并发第二个
    resync.reject(new Error('offline'));
    await settle();
    await settle();
    expect(mockFetchLearningState).toHaveBeenCalledTimes(3); // 没推进定时器就又取了
  });
});
