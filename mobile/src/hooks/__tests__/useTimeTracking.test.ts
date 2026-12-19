/* eslint-disable import/first -- jest.mock 必须在 import 之前 */
type EffectEntry = {
  deps?: any[];
  cleanup?: (() => void) | void;
};

// 轻量同步 React Hook 模拟器：不依赖 react-test-renderer，直接驱动真实的 useTimeTracking / LearningProvider
const mockReactState = {
  slots: [] as any[],
  cursor: 0,
  pendingEffects: [] as { slotIndex: number; fn: () => (() => void) | void }[],
  onScheduleRender: null as (() => void) | null,
};

const mockDepsChanged = (prev?: any[], next?: any[]) => {
  if (!prev || !next) return true;
  if (prev.length !== next.length) return true;
  for (let i = 0; i < next.length; i += 1) {
    if (!Object.is(prev[i], next[i])) return true;
  }
  return false;
};

const resetHooks = () => {
  for (const slot of mockReactState.slots) {
    if (slot && typeof slot.cleanup === 'function') {
      slot.cleanup();
    }
  }
  mockReactState.slots = [];
  mockReactState.cursor = 0;
  mockReactState.pendingEffects = [];
  mockReactState.onScheduleRender = null;
};

const flushEffects = () => {
  const queue = mockReactState.pendingEffects.splice(0);
  for (const { slotIndex, fn } of queue) {
    const entry = mockReactState.slots[slotIndex] as EffectEntry;
    if (typeof entry.cleanup === 'function') {
      entry.cleanup();
    }
    entry.cleanup = fn();
  }
};

// 学习位置上下文（useFollowingAway 读它）：默认不挂 Provider
let mockLearningSessionContext: any;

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
      if (idx >= mockReactState.slots.length) {
        mockReactState.slots[idx] = { current: initial };
      }
      return mockReactState.slots[idx];
    },
    useCallback: (fn: any, deps: any[]) => {
      const idx = mockReactState.cursor++;
      const prev = mockReactState.slots[idx];
      if (!prev || mockDepsChanged(prev.deps, deps)) {
        mockReactState.slots[idx] = { fn, deps };
      }
      return mockReactState.slots[idx].fn;
    },
    useMemo: (factory: () => any, deps: any[]) => {
      const idx = mockReactState.cursor++;
      const prev = mockReactState.slots[idx];
      if (!prev || mockDepsChanged(prev.deps, deps)) {
        mockReactState.slots[idx] = { value: factory(), deps };
      }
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
    // 计时 hook 读学习位置上下文（useFollowingAway）：这里不挂 Provider
    useContext: () => mockLearningSessionContext,
    useSyncExternalStore: (subscribe: (cb: () => void) => () => void, getSnapshot: () => any) => {
      const idx = mockReactState.cursor++;
      if (idx >= mockReactState.slots.length) {
        const entry = {
          snapshot: getSnapshot(),
          cleanup: undefined as (() => void) | undefined,
        };
        entry.cleanup = subscribe(() => {
          const next = getSnapshot();
          if (!Object.is(entry.snapshot, next)) {
            entry.snapshot = next;
            mockReactState.onScheduleRender?.();
          }
        });
        mockReactState.slots[idx] = entry;
      }
      const current = getSnapshot();
      mockReactState.slots[idx].snapshot = current;
      return current;
    },
  };
});

const mockSecureStoreMap = new Map<string, string>();
let mockDeleteDelay: (() => Promise<void>) | null = null;
const mockDeleteCalls: string[] = [];

jest.mock('expo-secure-store', () => ({
  getItemAsync: jest.fn(async (key: string) => mockSecureStoreMap.get(key) ?? null),
  setItemAsync: jest.fn(async (key: string, val: string) => {
    mockSecureStoreMap.set(key, val);
  }),
  deleteItemAsync: jest.fn(async (key: string) => {
    mockDeleteCalls.push(key);
    if (mockDeleteDelay) await mockDeleteDelay();
    mockSecureStoreMap.delete(key);
  }),
}));

jest.mock('@react-native-async-storage/async-storage', () => ({
  getItem: jest.fn(async () => null),
  setItem: jest.fn(async () => undefined),
  removeItem: jest.fn(async () => undefined),
}));

jest.mock('@/lib/guestIdentity', () => ({
  ensureGuestId: jest.fn(async () => 'guest_G12345678901234'),
  resetGuestId: jest.fn(async () => 'guest_G99999999999999'),
  storedGuestId: jest.fn(async () => 'guest_G12345678901234'),
  probeStoredGuestId: jest.fn(async () => 'present'),
  isGuestId: (id: string | null | undefined) => typeof id === 'string' && id.startsWith('guest_'),
  keepNewGuestIdInMemoryThisRun: jest.fn(),
}));

import { AppState } from 'react-native';
import { beginAuthTransition, isAuthTransitioning, setActiveAuthUserId, setInMemorySession } from '@/lib/authHeaders';
import { LearningProvider } from '@/context/LearningContext';
import { useTimeTracking, type UseTimeTrackingReturn } from '../useTimeTracking';

const sampleExercise = {
  questionId: 'q1',
  questionType: 'choice',
  userAnswer: '得',
  correctAnswer: '得',
  isCorrect: true,
  startTime: new Date('2026-12-12T00:00:00.000Z'),
  endTime: new Date('2026-12-12T00:00:02.000Z'),
};

describe('useTimeTracking + LearningContext auth transition recovery', () => {
  let originalFetch: typeof globalThis.fetch;

  beforeEach(() => {
    jest.clearAllMocks();
    resetHooks();
    mockLearningSessionContext = undefined;
    mockSecureStoreMap.clear();
    mockDeleteCalls.length = 0;
    mockDeleteDelay = null;
    setInMemorySession(null, null);
    setActiveAuthUserId(null);
    jest.spyOn(AppState, 'addEventListener').mockImplementation(() => ({ remove: jest.fn() }) as any);
    Object.defineProperty(AppState, 'currentState', { value: 'active', configurable: true });
    originalFetch = globalThis.fetch;
  });

  afterEach(() => {
    resetHooks();
    jest.restoreAllMocks();
    globalThis.fetch = originalFetch;
  });

  it('这一页正被带去另一步（服务器位置刚并进来）时不建会话；跟随结束、留在本页时再建', async () => {
    const requests: string[] = [];
    globalThis.fetch = jest.fn(async (url: string) => {
      requests.push(String(url));
      return { ok: true, status: 200, json: async () => ({ success: true }) } as any;
    }) as any;
    let target: { wordId: number; module: string } | null = { wordId: 10, module: 'sentence' };
    mockLearningSessionContext = { followTarget: () => target };
    const RenderWordPage = () => {
      mockReactState.cursor = 0;
      useTimeTracking({ userId: 'guest_G12345678901234', wordId: 10, moduleType: 'word', sessionType: 'learning', ready: true });
      flushEffects();
    };
    mockReactState.onScheduleRender = () => RenderWordPage();
    setActiveAuthUserId('guest_G12345678901234');
    const starts = () => requests.filter(u => u.endsWith('/api/learning/session/start')).length;
    const settleAsync = async () => { for (let i = 0; i < 20; i += 1) await Promise.resolve(); };

    RenderWordPage();
    await settleAsync();
    expect(starts()).toBe(0); // 要被带去例句步：词页不建会话

    target = null; // 没跳成，守卫解除（Provider 重新渲染各页）
    RenderWordPage();
    await settleAsync();
    expect(starts()).toBe(1);
  });

  it('已经在计的这一页被带去另一步：不中途结束它（没跳成就接着计，不拆成两条）', async () => {
    const requests: string[] = [];
    globalThis.fetch = jest.fn(async (url: string) => {
      requests.push(String(url));
      return { ok: true, status: 200, json: async () => ({ success: true }) } as any;
    }) as any;
    let target: { wordId: number; module: string } | null = null;
    mockLearningSessionContext = { followTarget: () => target };
    const RenderWordPage = () => {
      mockReactState.cursor = 0;
      useTimeTracking({ userId: 'guest_G12345678901234', wordId: 10, moduleType: 'word', sessionType: 'learning', ready: true });
      flushEffects();
    };
    mockReactState.onScheduleRender = () => RenderWordPage();
    setActiveAuthUserId('guest_G12345678901234');
    const count = (path: string) => requests.filter(u => u.endsWith(path)).length;
    const settleAsync = async () => { for (let i = 0; i < 20; i += 1) await Promise.resolve(); };

    RenderWordPage();
    await settleAsync();
    expect(count('/api/learning/session/start')).toBe(1);
    target = { wordId: 10, module: 'sentence' }; // 服务器位置并进来：同一个词的例句步
    RenderWordPage();
    await settleAsync();
    target = null; // 没跳成，守卫解除
    RenderWordPage();
    await settleAsync();
    expect(count('/api/learning/session/end')).toBe(0);
    expect(count('/api/learning/session/start')).toBe(1);
  });

  it('重叠认证过渡落到同一访客 ID 时，useTimeTracking 等全部过渡归零后重建可用 tracker', async () => {
    const requests: { url: string; headers: Record<string, string>; body: any }[] = [];
    globalThis.fetch = jest.fn(async (url: string, init?: any) => {
      requests.push({
        url: String(url),
        headers: (init?.headers ?? {}) as Record<string, string>,
        body: init?.body ? JSON.parse(String(init.body)) : null,
      });
      return { ok: true, status: 200, json: async () => ({ success: true }) } as any;
    }) as any;

    let currentUserId = 'account_A';
    let hookResult!: UseTimeTrackingReturn;
    const RenderTrackingHook = () => {
      mockReactState.cursor = 0;
      hookResult = useTimeTracking({
        userId: currentUserId,
        wordId: 10,
        moduleType: 'exercise',
        sessionType: 'exercise',
        ready: true,
      });
      flushEffects();
    };
    mockReactState.onScheduleRender = () => {
      RenderTrackingHook();
    };

    // 初始账号 A 正常工作
    setActiveAuthUserId('account_A');
    setInMemorySession('tokenA', 'alice');
    RenderTrackingHook();

    // 模拟两段重叠的认证过渡（例如 clearAuth 与另一段认证操作并发）
    const end1 = beginAuthTransition();
    const end2 = beginAuthTransition();
    setInMemorySession(null, null);

    // 第一段先结束并把 userId 切到 guest_G，但第二段尚未结束（authTransitionDepth 仍为 1）
    currentUserId = 'guest_G12345678901234';
    setActiveAuthUserId('guest_G12345678901234');
    end1();
    RenderTrackingHook();

    // 过渡期尚未归零，不建立任何 guest_G 或 account_A 的 tracker，避免永久 disabled
    expect(isAuthTransitioning()).toBe(true);
    expect(await hookResult.trackExercise(sampleExercise)).toBe('retryable');

    // 第二段彻底结束，且 currentUserId 仍然是同一个 guest_G（未再变化）
    end2();
    expect(isAuthTransitioning()).toBe(false);

    // useTimeTracking 通过 subscribeAuthTransition 自动重建可用 tracker，首次保存与重试均成功
    const firstSave = await hookResult.trackExercise(sampleExercise);
    const retrySave = await hookResult.trackExercise({ ...sampleExercise, questionId: 'q2' });
    expect(firstSave).toBe('saved');
    expect(retrySave).toBe('saved');

    const recordReqs = requests.filter(r => r.url.endsWith('/api/learning/exercise/record'));
    expect(recordReqs).toHaveLength(2);
    for (const req of recordReqs) {
      expect(req.headers['X-Guest-Id']).toBe('guest_G12345678901234');
      expect(req.body.userId).toBe('guest_G12345678901234');
    }

    await hookResult.endSession(true);
  });

  it('React 批量合并快速 false->true->false 清理（同一访客 ID）时，凭 authEpoch 变更仍重建可用 tracker', async () => {
    const requests: { url: string; headers: Record<string, string>; body: any }[] = [];
    globalThis.fetch = jest.fn(async (url: string, init?: any) => {
      requests.push({
        url: String(url),
        headers: (init?.headers ?? {}) as Record<string, string>,
        body: init?.body ? JSON.parse(String(init.body)) : null,
      });
      return { ok: true, status: 200, json: async () => ({ success: true }) } as any;
    }) as any;

    let hookResult!: UseTimeTrackingReturn;
    let renderDirty = false;
    const RenderTrackingHook = () => {
      renderDirty = false;
      mockReactState.cursor = 0;
      hookResult = useTimeTracking({
        userId: 'guest_G12345678901234',
        wordId: 11,
        moduleType: 'exercise',
        sessionType: 'exercise',
        ready: true,
      });
      flushEffects();
    };
    // 模拟 React 19 自动批处理：状态变更仅标脏，不在中间帧同步提交，直到整批结束后单次提交渲染
    mockReactState.onScheduleRender = () => {
      renderDirty = true;
    };

    // 访客 G 的 tracker 正常建好并工作
    setActiveAuthUserId('guest_G12345678901234');
    RenderTrackingHook();
    expect(await hookResult.trackExercise(sampleExercise)).toBe('saved');

    // 同一访客下触发快速二次清理（false -> true -> false），期间不渲染中间帧
    const endRapid = beginAuthTransition();
    endRapid();

    // React 合并为单次提交：transitioning 仍为 false、userId 仍为 guest_G，但 authEpoch 已递增
    expect(renderDirty).toBe(true);
    RenderTrackingHook();
    expect(isAuthTransitioning()).toBe(false);

    // 重建后的 tracker 首次保存与连续重试全部成功
    expect(await hookResult.trackExercise({ ...sampleExercise, questionId: 'q2' })).toBe('saved');
    expect(await hookResult.trackExercise({ ...sampleExercise, questionId: 'q3' })).toBe('saved');
    expect(await hookResult.trackExercise({ ...sampleExercise, questionId: 'q4' })).toBe('saved');

    const recordReqs = requests.filter(r => r.url.endsWith('/api/learning/exercise/record'));
    expect(recordReqs).toHaveLength(4);
    for (const req of recordReqs) {
      expect(req.headers['X-Guest-Id']).toBe('guest_G12345678901234');
      expect(req.body.userId).toBe('guest_G12345678901234');
    }

    await hookResult.endSession(true);
  });

  it('LearningProvider 并发调用无参 clearAuth() 共享 single-flight Promise，不重复删存储', async () => {
    let releaseDelete!: () => void;
    const gate = new Promise<void>(resolve => {
      releaseDelete = resolve;
    });
    mockDeleteDelay = () => gate;

    mockSecureStoreMap.set('session_token', 'expired_tok');
    mockSecureStoreMap.set('user_id', 'account_A');
    mockSecureStoreMap.set('username', 'alice');

    globalThis.fetch = jest.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ valid: true }),
    })) as any;

    let providerValue: any;
    const renderProvider = () => {
      mockReactState.cursor = 0;
      const el = LearningProvider({ children: null }) as any;
      providerValue = el.props.value;
      flushEffects();
    };
    mockReactState.onScheduleRender = () => {
      renderProvider();
    };

    renderProvider();
    // 等待启动读取完成
    await Promise.resolve();
    await Promise.resolve();

    // 两条路径（如 validateCurrentToken 与 401 回调）并发调用 clearAuth()
    const p1 = providerValue.clearAuth();
    const p2 = providerValue.clearAuth();
    expect(p1).toBe(p2);

    releaseDelete();
    await Promise.all([p1, p2]);

    // 3 个 AUTH_KEYS 只删了一轮（3 次，而非并发 6 次）
    expect(mockDeleteCalls).toHaveLength(3);
    expect(isAuthTransitioning()).toBe(false);
    expect(providerValue.userId).toBe('guest_G12345678901234');
  });
});
