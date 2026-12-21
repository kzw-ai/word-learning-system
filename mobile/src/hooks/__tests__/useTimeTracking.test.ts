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
  isTemporaryGuestId: () => false,
  isGuestIdSaved: jest.fn(() => true),
  takeTemporaryGuestIdThisRun: jest.fn(() => 'guest_G12345678901234'),
  allowGuestIdPersistenceNow: jest.fn(),
  persistUnsavedGuestId: jest.fn(async () => undefined),
}));

import { AppState } from 'react-native';
import { beginAuthTransition, getActiveAuthUserId, getSignInCount, isAuthTransitioning, noteSignIn, setActiveAuthUserId, setInMemorySession, setStoredTokenIgnored } from '@/lib/authHeaders';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { ensureGuestId, isGuestIdSaved, takeTemporaryGuestIdThisRun } from '@/lib/guestIdentity';
import { LearningProvider } from '@/context/LearningContext';
import * as startupIdentityModule from '@/lib/startupIdentity';
import { resolveStartupIdentity } from '@/lib/startupIdentity';
import { commitSignIn, persistSignIn } from '@/lib/signInPersistence';
import { acknowledgeSignInNotice, dismissSignInNotice, getSignInNotice, showSignInNotice, subscribeSignInNotice } from '@/lib/signInNotice';
import * as SecureStore from 'expo-secure-store';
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
  // 这条用例里先后发布到提示层状态的提示（根布局上的 SignInNotice 据此显示；这里没渲染组件，不证明真显示了）
  const noticesPublished: string[] = [];
  let unsubscribeNotices: () => void = () => undefined;
  const signOutNotices = () => noticesPublished.filter(kind => kind.startsWith('sign-out'));

  beforeEach(() => {
    jest.clearAllMocks();
    resetHooks();
    mockLearningSessionContext = undefined;
    mockSecureStoreMap.clear();
    mockDeleteCalls.length = 0;
    mockDeleteDelay = null;
    setInMemorySession(null, null);
    setActiveAuthUserId(null);
    // 退出时钥匙串删不掉的用例会让这次运行不再读钥匙串里的凭证：每条用例从头开始
    setStoredTokenIgnored(false);
    jest.spyOn(AppState, 'addEventListener').mockImplementation(() => ({ remove: jest.fn() }) as any);
    Object.defineProperty(AppState, 'currentState', { value: 'active', configurable: true });
    originalFetch = globalThis.fetch;
    dismissSignInNotice();
    noticesPublished.length = 0;
    unsubscribeNotices = subscribeSignInNotice(() => {
      const notice = getSignInNotice();
      if (notice) noticesPublished.push(notice.kind);
    });
  });

  afterEach(() => {
    unsubscribeNotices();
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

  const renderLearningProvider = () => {
    const view: { value: any } = { value: undefined };
    const render = () => {
      mockReactState.cursor = 0;
      const el = LearningProvider({ children: null }) as any;
      view.value = el.props.value;
      flushEffects();
    };
    mockReactState.onScheduleRender = render;
    render();
    return view;
  };
  const settleMicrotasks = async () => { for (let i = 0; i < 40; i += 1) await Promise.resolve(); };

  it('登录失效后的清理卡在读访客 ID 时重新登录了（同一账号）：清理做完不再把身份换回访客', async () => {
    mockSecureStoreMap.set('session_token', 'tok_A');
    mockSecureStoreMap.set('user_id', 'acct_A');
    mockSecureStoreMap.set('username', 'alice');
    globalThis.fetch = jest.fn(async () => ({
      ok: true, status: 200, json: async () => ({ success: true, valid: true, user_id: 'acct_A' }),
    })) as any;
    const provider = renderLearningProvider();
    await settleMicrotasks();
    expect(provider.value.userId).toBe('acct_A');

    let releaseGuest!: (id: string) => void;
    (ensureGuestId as jest.Mock).mockImplementationOnce(() => new Promise<string>(resolve => { releaseGuest = resolve; }));
    const clearing = provider.value.clearAuth();
    await settleMicrotasks();
    // 同登录页：过渡里存好凭证、换身份
    const endLogin = beginAuthTransition();
    setInMemorySession('tok_A2', 'alice');
    setActiveAuthUserId('acct_A');
    endLogin();
    provider.value.setUserId('acct_A');
    releaseGuest('guest_G12345678901234');
    await clearing;
    await settleMicrotasks();
    expect(getActiveAuthUserId()).toBe('acct_A');
    expect(provider.value.userId).toBe('acct_A');
    expect(isAuthTransitioning()).toBe(false);
  });

  it('全局身份在别处换了（前一个 Provider 那里没做完的登录）：切换做完以后这个 Provider 跟上，切换中不跟', async () => {
    const provider = renderLearningProvider();
    await settleMicrotasks();
    expect(provider.value.userId).toBe('guest_G12345678901234');
    const endLogin = beginAuthTransition();
    setInMemorySession('tok_B', 'bob');
    setActiveAuthUserId('acct_B');
    expect(provider.value.userId).toBe('guest_G12345678901234');
    endLogin();
    expect(provider.value.userId).toBe('acct_B');
  });

  it('Provider 重新挂载、沿用这次运行的登录账号：照常校验一次凭证', async () => {
    mockSecureStoreMap.set('session_token', 'tok_A');
    mockSecureStoreMap.set('user_id', 'acct_A');
    const validations: string[] = [];
    globalThis.fetch = jest.fn(async (url: string) => {
      if (String(url).endsWith('/api/auth/validate')) validations.push(String(url));
      return { ok: true, status: 200, json: async () => ({ success: true, valid: true, user_id: 'acct_A' }) } as any;
    }) as any;
    const first = renderLearningProvider();
    await settleMicrotasks();
    expect(first.value.userId).toBe('acct_A');
    expect(validations).toHaveLength(1);
    resetHooks();
    const second = renderLearningProvider();
    await settleMicrotasks();
    expect(second.value.userId).toBe('acct_A');
    expect(validations).toHaveLength(2);
  });

  const holdNextGuestRead = () => {
    let release!: (id: string) => void;
    (ensureGuestId as jest.Mock).mockImplementationOnce(() => new Promise<string>(resolve => { release = resolve; }));
    return (id: string) => release(id);
  };

  it('重新挂载以后又退出了一次（两次清理重叠）：并进前一个 Provider 那次清理，最后是访客、切换都做完', async () => {
    mockSecureStoreMap.set('session_token', 'tok_A');
    mockSecureStoreMap.set('user_id', 'acct_A');
    globalThis.fetch = jest.fn(async () => ({
      ok: true, status: 200, json: async () => ({ success: true, valid: true, user_id: 'acct_A' }),
    })) as any;
    const first = renderLearningProvider();
    await settleMicrotasks();
    const releaseFirst = holdNextGuestRead();
    const firstClear = first.value.clearAuth();
    await settleMicrotasks();
    resetHooks();
    const second = renderLearningProvider();
    await settleMicrotasks();
    // 正在退出：不先沿用切换前的账号，等清理做完由订阅跟上
    expect(second.value.userId).toBe('');
    const secondClear = second.value.clearAuth();
    expect(secondClear).toBe(firstClear);
    releaseFirst('guest_G12345678901234');
    await secondClear;
    await settleMicrotasks();
    expect(getActiveAuthUserId()).toBe('guest_G12345678901234');
    expect(second.value.userId).toBe('guest_G12345678901234');
    expect(isAuthTransitioning()).toBe(false);
  });

  it('启动时校验发现登录失效、静默退回访客，访客 ID 没存住：告诉学习者进度可能保不住', async () => {
    mockSecureStoreMap.set('session_token', 'tok_A');
    mockSecureStoreMap.set('user_id', 'acct_A');
    globalThis.fetch = jest.fn(async () => ({
      ok: true, status: 200, json: async () => ({ success: true, valid: false }),
    })) as any;
    (isGuestIdSaved as jest.Mock).mockReturnValueOnce(false);
    (ensureGuestId as jest.Mock).mockResolvedValueOnce('guest_T0000000000000000');
    const provider = renderLearningProvider();
    await settleMicrotasks();
    await settleMicrotasks();
    expect(provider.value.userId).toBe('guest_T0000000000000000');
    expect(noticesPublished).toEqual(['progress-not-kept']);
  });

  it.each([
    ['登录没读出来', 'sign-in', 'sign-in-not-loaded', 'guest_S1000000000000000'],
    ['登录没读出来，访客 ID 也没存住：合成一条', 'sign-in-and-progress', 'data-not-loaded', 'guest_S2000000000000000'],
    ['访客 ID 没存住', 'progress', 'progress-not-kept', 'guest_S3000000000000000'],
  ] as const)('启动时按访客进入、身份或数据没读好存好：用提示层告诉学习者（%s）', async (_name, startupNotice, expected, guestId) => {
    jest.spyOn(startupIdentityModule, 'resolveStartupIdentity')
      .mockResolvedValueOnce({ kind: 'guest', id: guestId, notice: startupNotice });
    const provider = renderLearningProvider();
    await settleMicrotasks();
    expect(provider.value.userId).toBe(guestId);
    expect(noticesPublished).toEqual([expected]);
  });

  it('删凭证期间重新登录了：删不掉也不再记「待清理」（不然下次启动删掉刚登录的凭证）', async () => {
    mockSecureStoreMap.set('session_token', 'tok_A');
    mockSecureStoreMap.set('user_id', 'acct_A');
    globalThis.fetch = jest.fn(async () => ({
      ok: true, status: 200, json: async () => ({ success: true, valid: true, user_id: 'acct_A' }),
    })) as any;
    const provider = renderLearningProvider();
    await settleMicrotasks();
    let failDelete!: () => void;
    const gate = new Promise<void>((_, reject) => { failDelete = () => reject(new Error('keychain')); });
    gate.catch(() => undefined);
    mockDeleteDelay = () => gate;
    const clearing = provider.value.clearAuth();
    await settleMicrotasks();
    const endLogin = beginAuthTransition();
    setInMemorySession('tok_A2', 'alice');
    setActiveAuthUserId('acct_A');
    endLogin();
    failDelete();
    await clearing;
    await settleMicrotasks();
    expect((AsyncStorage.setItem as jest.Mock).mock.calls.filter(([k]) => k === 'auth.clearPending')).toHaveLength(0);
    expect(getActiveAuthUserId()).toBe('acct_A');
    // 登录以后不再接着删后面几项（那时已经是新登录写进去的了）
    expect(mockDeleteCalls).toEqual(['session_token']);
    expect(ensureGuestId).not.toHaveBeenCalled();
  });

  // 抢在 Provider 前面挂上回调：启动结果一送出就先做完一次退出（结果送到 Provider 之前的那一刻发生的切换）
  const switchToGuestBeforeProviderSees = (guestId: string) => {
    void resolveStartupIdentity().then(() => {
      const end = beginAuthTransition();
      setInMemorySession(null, null);
      setActiveAuthUserId(guestId);
      end();
    });
  };

  it('启动结果送到之前别处刚做完一次身份切换：Provider 跟上现在的身份，不按过时的结果把全局身份换回账号', async () => {
    mockSecureStoreMap.set('session_token', 'tok_A');
    mockSecureStoreMap.set('user_id', 'acct_A');
    globalThis.fetch = jest.fn(async () => ({
      ok: true, status: 200, json: async () => ({ success: true, valid: true, user_id: 'acct_A' }),
    })) as any;
    switchToGuestBeforeProviderSees('guest_X1234567890123');
    const provider = renderLearningProvider();
    await settleMicrotasks();
    expect(getActiveAuthUserId()).toBe('guest_X1234567890123');
    expect(provider.value.userId).toBe('guest_X1234567890123');
  });

  it('重新挂载沿用身份、结果送到之前刚切换过：跟上实际生效的身份，不把切换前的账号写回全局', async () => {
    mockSecureStoreMap.set('session_token', 'tok_A');
    mockSecureStoreMap.set('user_id', 'acct_A');
    globalThis.fetch = jest.fn(async () => ({
      ok: true, status: 200, json: async () => ({ success: true, valid: true, user_id: 'acct_A' }),
    })) as any;
    const first = renderLearningProvider();
    await settleMicrotasks();
    expect(first.value.userId).toBe('acct_A');
    resetHooks();
    switchToGuestBeforeProviderSees('guest_X1234567890123');
    const second = renderLearningProvider();
    await settleMicrotasks();
    expect(getActiveAuthUserId()).toBe('guest_X1234567890123');
    expect(second.value.userId).toBe('guest_X1234567890123');
  });

  it('别处先发布了同一个账号（代次变了、身份没变）：Provider 照常按启动结果校验凭证', async () => {
    mockSecureStoreMap.set('session_token', 'tok_A');
    mockSecureStoreMap.set('user_id', 'acct_A');
    globalThis.fetch = jest.fn(async () => ({
      ok: true, status: 200, json: async () => ({ success: true, valid: true, user_id: 'acct_A' }),
    })) as any;
    void resolveStartupIdentity().then(() => setActiveAuthUserId('acct_A'));
    const provider = renderLearningProvider();
    await settleMicrotasks();
    expect(provider.value.userId).toBe('acct_A');
    expect((globalThis.fetch as jest.Mock).mock.calls.map(([url]) => String(url)).some(url => url.includes('/api/auth/validate'))).toBe(true);
  });

  it('自动清理卡住时账号页点了退出（排在后面），随后重新登录同一账号：排队的退出不再删新凭证、不换成访客', async () => {
    mockSecureStoreMap.set('session_token', 'tok_A');
    mockSecureStoreMap.set('user_id', 'acct_A');
    mockSecureStoreMap.set('username', 'alice');
    globalThis.fetch = jest.fn(async () => ({
      ok: true, status: 200, json: async () => ({ success: true, valid: true, user_id: 'acct_A' }),
    })) as any;
    const provider = renderLearningProvider();
    await settleMicrotasks();
    expect(provider.value.userId).toBe('acct_A');
    const releaseGuest = holdNextGuestRead();
    const autoClear = provider.value.clearAuth();
    await settleMicrotasks();
    const signOut = provider.value.clearAuth({ clearLocalUserId: 'acct_A' });
    // 同登录页：服务器登录成功以后写凭证、换身份
    const endLogin = beginAuthTransition();
    expect(await persistSignIn({ session_token: 'tok_A2', user_id: 'acct_A', username: 'alice' }, true)).toBe(true);
    setActiveAuthUserId('acct_A');
    endLogin();
    releaseGuest('guest_G12345678901234');
    await autoClear;
    await signOut;
    await settleMicrotasks();
    expect(mockSecureStoreMap.get('session_token')).toBe('tok_A2');
    expect(getActiveAuthUserId()).toBe('acct_A');
    expect(isAuthTransitioning()).toBe(false);
  });

  it.each([
    ['登回同一个账号：它在本机的学习位置不清', 'acct_A', false],
    ['登了别的账号：原账号在本机的学习位置照样清', 'acct_B', true],
  ])('账号页退出、删凭证期间%s', async (_label, nextAccount, cleared) => {
    mockSecureStoreMap.set('session_token', 'tok_A');
    mockSecureStoreMap.set('user_id', 'acct_A');
    globalThis.fetch = jest.fn(async () => ({
      ok: true, status: 200, json: async () => ({ success: true, valid: true, user_id: 'acct_A' }),
    })) as any;
    const provider = renderLearningProvider();
    await settleMicrotasks();
    let releaseDelete!: () => void;
    const gate = new Promise<void>(resolve => { releaseDelete = resolve; });
    mockDeleteDelay = () => gate;
    const signOut = provider.value.clearAuth({ clearLocalUserId: 'acct_A' });
    await settleMicrotasks();
    const endLogin = beginAuthTransition();
    setInMemorySession('tok_2', 'someone');
    setActiveAuthUserId(nextAccount);
    endLogin();
    releaseDelete();
    await signOut;
    await settleMicrotasks();
    const removed = (AsyncStorage.removeItem as jest.Mock).mock.calls.map(([k]) => String(k));
    expect(removed.includes('learningSession:acct_A')).toBe(cleared);
    expect(getActiveAuthUserId()).toBe(nextAccount);
  });

  it('账号页退出、删凭证期间开始登录别的账号（凭证还在写、生效身份还没换）：原账号在本机的学习位置照样清', async () => {
    mockSecureStoreMap.set('session_token', 'tok_A');
    mockSecureStoreMap.set('user_id', 'acct_A');
    globalThis.fetch = jest.fn(async () => ({
      ok: true, status: 200, json: async () => ({ success: true, valid: true, user_id: 'acct_A' }),
    })) as any;
    const provider = renderLearningProvider();
    await settleMicrotasks();
    let releaseDelete!: () => void;
    const gate = new Promise<void>(resolve => { releaseDelete = resolve; });
    mockDeleteDelay = () => gate;
    const signOut = provider.value.clearAuth({ clearLocalUserId: 'acct_A' });
    await settleMicrotasks();
    // 同登录页：开始写凭证（persistSignIn 第一步），还没换身份
    const endLogin = beginAuthTransition();
    noteSignIn('acct_B');
    releaseDelete();
    await signOut;
    await settleMicrotasks();
    const removed = (AsyncStorage.removeItem as jest.Mock).mock.calls.map(([k]) => String(k));
    expect(removed).toContain('learningSession:acct_A');
    setActiveAuthUserId('acct_B');
    endLogin();
  });

  it('排队的退出轮到时别的账号还在写凭证（生效身份还没换）：退出不做，原账号在本机的学习位置照样清', async () => {
    mockSecureStoreMap.set('session_token', 'tok_A');
    mockSecureStoreMap.set('user_id', 'acct_A');
    globalThis.fetch = jest.fn(async () => ({
      ok: true, status: 200, json: async () => ({ success: true, valid: true, user_id: 'acct_A' }),
    })) as any;
    const provider = renderLearningProvider();
    await settleMicrotasks();
    const releaseGuest = holdNextGuestRead();
    const autoClear = provider.value.clearAuth();
    await settleMicrotasks();
    const signOut = provider.value.clearAuth({ clearLocalUserId: 'acct_A' });
    const endLogin = beginAuthTransition();
    noteSignIn('acct_B');
    releaseGuest('guest_G12345678901234');
    await autoClear;
    await signOut;
    await settleMicrotasks();
    const removed = (AsyncStorage.removeItem as jest.Mock).mock.calls.map(([k]) => String(k));
    expect(removed).toContain('learningSession:acct_A');
    expect(getActiveAuthUserId()).toBe('acct_A');
    setActiveAuthUserId('acct_B');
    endLogin();
  });

  it('排队的退出因为新登录没做、正在清原账号本机位置时：新账号的清理不并进它（让出了队列）', async () => {
    mockSecureStoreMap.set('session_token', 'tok_A');
    mockSecureStoreMap.set('user_id', 'acct_A');
    mockSecureStoreMap.set('username', 'alice');
    globalThis.fetch = jest.fn(async () => ({
      ok: true, status: 200, json: async () => ({ success: true, valid: true, user_id: 'acct_A' }),
    })) as any;
    const provider = renderLearningProvider();
    await settleMicrotasks();
    const releaseGuest = holdNextGuestRead();
    const autoClear = provider.value.clearAuth();
    await settleMicrotasks();
    const signOut = provider.value.clearAuth({ clearLocalUserId: 'acct_A' });
    const endLogin = beginAuthTransition();
    expect(await persistSignIn({ session_token: 'tok_B', user_id: 'acct_B', username: 'bob' }, true)).toBe(true);
    setActiveAuthUserId('acct_B');
    endLogin();
    // 清原账号本机位置卡住
    let releaseRemove!: () => void;
    (AsyncStorage.removeItem as jest.Mock).mockImplementationOnce(() => new Promise<void>(resolve => { releaseRemove = resolve; }));
    releaseGuest('guest_G12345678901234');
    await autoClear;
    await settleMicrotasks();
    const next = provider.value.clearAuth();
    expect(next).not.toBe(signOut);
    releaseRemove();
    await signOut;
    await next;
    await settleMicrotasks();
    expect(isAuthTransitioning()).toBe(false);
  });

  it('退出时删钥匙串里的凭证一直不返回：过了时限照样退回访客、结束切换，记下待清理，不再接着删后面几项', async () => {
    jest.useFakeTimers();
    try {
      mockSecureStoreMap.set('session_token', 'tok_A');
      mockSecureStoreMap.set('user_id', 'acct_A');
      globalThis.fetch = jest.fn(async () => ({
        ok: true, status: 200, json: async () => ({ success: true, valid: true, user_id: 'acct_A' }),
      })) as any;
      const provider = renderLearningProvider();
      await settleMicrotasks();
      expect(provider.value.userId).toBe('acct_A');
      let releaseDelete!: () => void;
      const stuckDelete = new Promise<void>(resolve => { releaseDelete = resolve; });
      mockDeleteDelay = () => stuckDelete;
      const releaseGuest = holdNextGuestRead();
      const signOut = provider.value.clearAuth({ clearLocalUserId: 'acct_A' });
      await jest.advanceTimersByTimeAsync(8_000);
      // 过了时限、清理接着往下做，还卡在读访客 ID（认证代次没变）时，卡住的那次删除迟到完成：不再接着删后两项
      expect(isAuthTransitioning()).toBe(true);
      releaseDelete();
      await settleMicrotasks();
      expect(mockDeleteCalls).toEqual(['session_token']);
      releaseGuest('guest_G12345678901234');
      await signOut;
      await settleMicrotasks();
      expect(getActiveAuthUserId()).toBe('guest_G12345678901234');
      expect(provider.value.userId).toBe('guest_G12345678901234');
      expect(isAuthTransitioning()).toBe(false);
      expect((AsyncStorage.setItem as jest.Mock).mock.calls).toContainEqual(['auth.clearPending', '1']);
      expect(mockDeleteCalls).toEqual(['session_token']);
    } finally {
      jest.useRealTimers();
    }
  });

  it('退出时凭证没删掉、写待清理记号时本机存储一直不返回：过了时限照样退回访客、结束切换，不再重试', async () => {
    jest.useFakeTimers();
    try {
      mockSecureStoreMap.set('session_token', 'tok_A');
      mockSecureStoreMap.set('user_id', 'acct_A');
      globalThis.fetch = jest.fn(async () => ({
        ok: true, status: 200, json: async () => ({ success: true, valid: true, user_id: 'acct_A' }),
      })) as any;
      const provider = renderLearningProvider();
      await settleMicrotasks();
      expect(provider.value.userId).toBe('acct_A');
      mockDeleteDelay = () => Promise.reject(new Error('keychain'));
      (AsyncStorage.setItem as jest.Mock).mockImplementation((key: string) =>
        key === 'auth.clearPending' ? new Promise<void>(() => undefined) : Promise.resolve());
      const signOut = provider.value.clearAuth({ clearLocalUserId: 'acct_A' });
      await jest.advanceTimersByTimeAsync(8_000);
      await signOut;
      await settleMicrotasks();
      expect(getActiveAuthUserId()).toBe('guest_G12345678901234');
      expect(provider.value.userId).toBe('guest_G12345678901234');
      expect(isAuthTransitioning()).toBe(false);
      expect((AsyncStorage.setItem as jest.Mock).mock.calls.filter(([k]) => k === 'auth.clearPending')).toHaveLength(1);
    } finally {
      (AsyncStorage.setItem as jest.Mock).mockImplementation(async () => undefined);
      jest.useRealTimers();
    }
  });

  it.each([
    ['之后没有新登录：写入接着重试、写上了', false, 2],
    ['之后开始了新登录：不再重试（迟到写上的记号会让下次启动删掉新登录的凭证）', true, 1],
  ])('退出时凭证没删掉、写待清理记号先卡住后出错：过了时限照样退回访客并提示没退干净；%s', async (_name, signInAfter, expectedWrites) => {
    jest.useFakeTimers();
    try {
      mockSecureStoreMap.set('session_token', 'tok_A');
      mockSecureStoreMap.set('user_id', 'acct_A');
      globalThis.fetch = jest.fn(async () => ({
        ok: true, status: 200, json: async () => ({ success: true, valid: true, user_id: 'acct_A' }),
      })) as any;
      const provider = renderLearningProvider();
      await settleMicrotasks();
      expect(provider.value.userId).toBe('acct_A');
      mockDeleteDelay = () => Promise.reject(new Error('keychain'));
      let markWrites = 0;
      let failFirst!: () => void;
      (AsyncStorage.setItem as jest.Mock).mockImplementation((key: string) => {
        if (key !== 'auth.clearPending') return Promise.resolve();
        markWrites += 1;
        if (markWrites > 1) return Promise.resolve();
        return new Promise<void>((_, reject) => {
          failFirst = () => reject(new Error('storage'));
        });
      });
      const signOut = provider.value.clearAuth({ clearLocalUserId: 'acct_A' });
      await jest.advanceTimersByTimeAsync(8_000);
      await signOut;
      await settleMicrotasks();
      expect(getActiveAuthUserId()).toBe('guest_G12345678901234');
      expect(isAuthTransitioning()).toBe(false);
      expect(noticesPublished).toEqual(['sign-out-not-saved']);
      if (signInAfter) noteSignIn('acct_B');
      failFirst();
      await jest.advanceTimersByTimeAsync(1_000);
      expect(markWrites).toBe(expectedWrites);
    } finally {
      (AsyncStorage.setItem as jest.Mock).mockImplementation(async () => undefined);
      jest.useRealTimers();
    }
  });

  it('退出时凭证没删掉、记号没写上，退回的访客 ID 也没存住：两件事合成一条提示（提示层同一时间只显示一条）', async () => {
    jest.useFakeTimers();
    try {
      mockSecureStoreMap.set('session_token', 'tok_A');
      mockSecureStoreMap.set('user_id', 'acct_A');
      globalThis.fetch = jest.fn(async () => ({
        ok: true, status: 200, json: async () => ({ success: true, valid: true, user_id: 'acct_A' }),
      })) as any;
      const provider = renderLearningProvider();
      await settleMicrotasks();
      expect(provider.value.userId).toBe('acct_A');
      mockDeleteDelay = () => Promise.reject(new Error('keychain'));
      (AsyncStorage.setItem as jest.Mock).mockImplementation((key: string) =>
        key === 'auth.clearPending' ? new Promise<void>(() => undefined) : Promise.resolve());
      (isGuestIdSaved as jest.Mock).mockReturnValue(false);
      (ensureGuestId as jest.Mock).mockImplementation(async () => 'guest_P2800000000000');
      const signOut = provider.value.clearAuth({ clearLocalUserId: 'acct_A' });
      await jest.advanceTimersByTimeAsync(8_000);
      await signOut;
      await settleMicrotasks();
      expect(getActiveAuthUserId()).toBe('guest_P2800000000000');
      expect(noticesPublished).toEqual(['sign-out-and-progress']);
    } finally {
      (AsyncStorage.setItem as jest.Mock).mockImplementation(async () => undefined);
      (isGuestIdSaved as jest.Mock).mockReturnValue(true);
      (ensureGuestId as jest.Mock).mockImplementation(async () => 'guest_G12345678901234');
      jest.useRealTimers();
    }
  });

  it.each([
    ['访客 ID 存住了：什么都不弹', true, 'guest_G12345678901234', []],
    ['退回的访客 ID 没存住：只说进度可能保不住', false, 'guest_P2700000000000', ['progress-not-kept']],
  ])('退出时只删掉了 token（后两项删不掉）、记号也没写上：恢复不了登录，不弹没退干净的提示（%s）', async (_name, guestSaved, guestId, expected) => {
    jest.useFakeTimers();
    try {
      mockSecureStoreMap.set('session_token', 'tok_A');
      mockSecureStoreMap.set('user_id', 'acct_A');
      globalThis.fetch = jest.fn(async () => ({
        ok: true, status: 200, json: async () => ({ success: true, valid: true, user_id: 'acct_A' }),
      })) as any;
      const provider = renderLearningProvider();
      await settleMicrotasks();
      expect(provider.value.userId).toBe('acct_A');
      mockDeleteDelay = () => (mockDeleteCalls.length === 1 ? Promise.resolve() : Promise.reject(new Error('keychain')));
      (AsyncStorage.setItem as jest.Mock).mockImplementation((key: string) =>
        key === 'auth.clearPending' ? new Promise<void>(() => undefined) : Promise.resolve());
      (isGuestIdSaved as jest.Mock).mockReturnValue(guestSaved);
      (ensureGuestId as jest.Mock).mockImplementation(async () => guestId);
      const signOut = provider.value.clearAuth({ clearLocalUserId: 'acct_A' });
      await jest.advanceTimersByTimeAsync(8_000);
      await signOut;
      await settleMicrotasks();
      expect(getActiveAuthUserId()).toBe(guestId);
      expect(mockSecureStoreMap.has('session_token')).toBe(false);
      expect(noticesPublished).toEqual(expected);
      expect(getSignInNotice()?.kind ?? null).toBe(expected[0] ?? null);
    } finally {
      (AsyncStorage.setItem as jest.Mock).mockImplementation(async () => undefined);
      (isGuestIdSaved as jest.Mock).mockReturnValue(true);
      (ensureGuestId as jest.Mock).mockImplementation(async () => 'guest_G12345678901234');
      jest.useRealTimers();
    }
  });

  it.each([
    ['学习者点了「OK」：进度那句不再说，只说没退干净', true, 'guest_P2300000000000', 'sign-out-not-saved'],
    ['还没关掉就又清理了一次（提示被换掉、学习者可能没读到）：进度那句照样说', false, 'guest_P2400000000000', 'sign-out-and-progress'],
  ])('合成提示里「进度可能保不住」那句，同一个访客 ID 学习者看过才不再说（%s）', async (_name, acknowledged, guestId, expected) => {
    jest.useFakeTimers();
    try {
      mockSecureStoreMap.set('session_token', 'tok_A');
      mockSecureStoreMap.set('user_id', 'acct_A');
      globalThis.fetch = jest.fn(async () => ({
        ok: true, status: 200, json: async () => ({ success: true, valid: true, user_id: 'acct_A' }),
      })) as any;
      const provider = renderLearningProvider();
      await settleMicrotasks();
      (isGuestIdSaved as jest.Mock).mockReturnValue(false);
      (ensureGuestId as jest.Mock).mockImplementation(async () => guestId);
      // 第一次退出：钥匙串正常，只说进度
      await provider.value.clearAuth({ clearLocalUserId: 'acct_A' });
      await settleMicrotasks();
      expect(noticesPublished).toEqual(['progress-not-kept']);
      if (acknowledged) acknowledgeSignInNotice(getSignInNotice()!.id);
      // 又清理一次（钥匙串删不掉、记号卡住）
      mockDeleteDelay = () => Promise.reject(new Error('keychain'));
      (AsyncStorage.setItem as jest.Mock).mockImplementation((key: string) =>
        key === 'auth.clearPending' ? new Promise<void>(() => undefined) : Promise.resolve());
      const again = provider.value.clearAuth({ clearLocalUserId: 'acct_A' });
      await jest.advanceTimersByTimeAsync(8_000);
      await again;
      await settleMicrotasks();
      expect(noticesPublished).toEqual(['progress-not-kept', expected]);
      expect(getSignInNotice()?.kind).toBe(expected);
    } finally {
      (AsyncStorage.setItem as jest.Mock).mockImplementation(async () => undefined);
      (isGuestIdSaved as jest.Mock).mockReturnValue(true);
      (ensureGuestId as jest.Mock).mockImplementation(async () => 'guest_G12345678901234');
      jest.useRealTimers();
    }
  });

  it.each([
    ['学习者点了「OK」：不再说', true, 'guest_P2500000000000', null],
    ['还没关掉：退回访客时先收起、再照样说（不能闪一下就没了）', false, 'guest_P2600000000000', 'progress-not-kept'],
  ])('连着两次退回同一个没存住的访客 ID（自动清理后面排着账号页的退出）：%s', async (_name, acknowledged, guestId, expected) => {
    mockSecureStoreMap.set('session_token', 'tok_A');
    mockSecureStoreMap.set('user_id', 'acct_A');
    globalThis.fetch = jest.fn(async () => ({
      ok: true, status: 200, json: async () => ({ success: true, valid: true, user_id: 'acct_A' }),
    })) as any;
    const provider = renderLearningProvider();
    await settleMicrotasks();
    (isGuestIdSaved as jest.Mock).mockReturnValue(false);
    (ensureGuestId as jest.Mock).mockImplementation(async () => guestId);
    try {
      await provider.value.clearAuth();
      await settleMicrotasks();
      expect(getSignInNotice()?.kind).toBe('progress-not-kept');
      if (acknowledged) acknowledgeSignInNotice();
      await provider.value.clearAuth({ clearLocalUserId: 'acct_A' });
      await settleMicrotasks();
      expect(getActiveAuthUserId()).toBe(guestId);
      expect(getSignInNotice()?.kind ?? null).toBe(expected);
    } finally {
      (isGuestIdSaved as jest.Mock).mockReturnValue(true);
      (ensureGuestId as jest.Mock).mockImplementation(async () => 'guest_G12345678901234');
    }
  });

  it.each([
    ['学习者点了「OK」：同一个访客 ID 的进度那句不再说', 'ack', 'guest_S4000000000000000', null],
    ['被程序收起（如登录成功时）：学习者可能没读到，退回这个访客时照样说', 'dismiss', 'guest_S5000000000000000', 'progress-not-kept'],
  ])('启动时登录没读出来、访客 ID 也没存住（合成一条），之后又退回这个访客：%s', async (_name, closedBy, guestId, expected) => {
    jest.spyOn(startupIdentityModule, 'resolveStartupIdentity')
      .mockResolvedValueOnce({ kind: 'guest', id: guestId, notice: 'sign-in-and-progress' });
    (isGuestIdSaved as jest.Mock).mockReturnValue(false);
    (ensureGuestId as jest.Mock).mockImplementation(async () => guestId);
    try {
      const provider = renderLearningProvider();
      await settleMicrotasks();
      expect(getSignInNotice()?.kind).toBe('data-not-loaded');
      if (closedBy === 'ack') acknowledgeSignInNotice();
      else dismissSignInNotice();
      await provider.value.clearAuth();
      await settleMicrotasks();
      expect(getActiveAuthUserId()).toBe(guestId);
      expect(getSignInNotice()?.kind ?? null).toBe(expected);
    } finally {
      (isGuestIdSaved as jest.Mock).mockReturnValue(true);
      (ensureGuestId as jest.Mock).mockImplementation(async () => 'guest_G12345678901234');
    }
  });

  it.each([
    ['学习者点了「OK」，又退回同一个访客：进度那句不再说', 'ack', 'guest_P2900000000000', 'guest_P2900000000000', null],
    ['被程序收起（学习者可能没读到），又退回同一个访客：照样说', 'dismiss', 'guest_P3000000000000', 'guest_P3000000000000', 'progress-not-kept'],
    ['学习者点了「OK」，退回的是另一个没存住的访客：照样说', 'ack', 'guest_P3100000000000', 'guest_P3200000000000', 'progress-not-kept'],
  ])('退出合成提示（没退干净 + 进度）之后排着的第二次清理退得干净、访客 ID 还是没存住：%s', async (_name, closedBy, firstGuest, secondGuest, expected) => {
    jest.useFakeTimers();
    try {
      mockSecureStoreMap.set('session_token', 'tok_A');
      mockSecureStoreMap.set('user_id', 'acct_A');
      globalThis.fetch = jest.fn(async () => ({
        ok: true, status: 200, json: async () => ({ success: true, valid: true, user_id: 'acct_A' }),
      })) as any;
      const provider = renderLearningProvider();
      await settleMicrotasks();
      expect(provider.value.userId).toBe('acct_A');
      (isGuestIdSaved as jest.Mock).mockReturnValue(false);
      // 第一次清理：钥匙串删不掉、记号卡住；第二次（账号页的退出，排在后面）：钥匙串正常
      mockDeleteDelay = () => Promise.reject(new Error('keychain'));
      (AsyncStorage.setItem as jest.Mock).mockImplementation((key: string) =>
        key === 'auth.clearPending' ? new Promise<void>(() => undefined) : Promise.resolve());
      const releaseFirst = holdNextGuestRead();
      const releaseSecond = holdNextGuestRead();
      const first = provider.value.clearAuth();
      const second = provider.value.clearAuth({ clearLocalUserId: 'acct_A' });
      await jest.advanceTimersByTimeAsync(8_000);
      mockDeleteDelay = null;
      releaseFirst(firstGuest);
      await first;
      await settleMicrotasks();
      expect(getSignInNotice()?.kind).toBe('sign-out-and-progress');
      if (closedBy === 'ack') acknowledgeSignInNotice(getSignInNotice()!.id);
      else dismissSignInNotice();
      releaseSecond(secondGuest);
      await second;
      await settleMicrotasks();
      expect(getActiveAuthUserId()).toBe(secondGuest);
      expect(mockSecureStoreMap.has('session_token')).toBe(false);
      expect(noticesPublished).toEqual(expected ? ['sign-out-and-progress', expected] : ['sign-out-and-progress']);
      expect(getSignInNotice()?.kind ?? null).toBe(expected);
    } finally {
      (AsyncStorage.setItem as jest.Mock).mockImplementation(async () => undefined);
      (isGuestIdSaved as jest.Mock).mockReturnValue(true);
      (ensureGuestId as jest.Mock).mockImplementation(async () => 'guest_G12345678901234');
      jest.useRealTimers();
    }
  });

  it('运行中发现登录失效、要问学习者时：说「这次已经登录」的提示收起（不等学习者选，免得跳到登录页时露出来）', async () => {
    jest.useFakeTimers();
    try {
      mockSecureStoreMap.set('session_token', 'tok_A');
      mockSecureStoreMap.set('user_id', 'acct_A');
      let valid = true;
      globalThis.fetch = jest.fn(async () => ({
        ok: true, status: 200, json: async () => ({ success: true, valid, user_id: 'acct_A' }),
      })) as any;
      const provider = renderLearningProvider();
      await settleMicrotasks();
      expect(provider.value.userId).toBe('acct_A');
      showSignInNotice('uncertain');
      // 过了启动时静默退出的时间窗、也过了回前台复验的节流：回到前台时校验，服务器说凭证无效
      await jest.advanceTimersByTimeAsync(61_000);
      valid = false;
      for (const [event, handler] of (AppState.addEventListener as jest.Mock).mock.calls) {
        if (event === 'change') handler('active');
      }
      await settleMicrotasks();
      await jest.advanceTimersByTimeAsync(0);
      expect(provider.value.expiredToken).toBe('tok_A');
      expect(getActiveAuthUserId()).toBe('acct_A');
      expect(getSignInNotice()).toBeNull();
    } finally {
      jest.useRealTimers();
    }
  });

  it('启动后学习者还没碰屏幕就发现登录失效（静默退回访客）：说「这次已经登录」的提示不等清理做完就收起', async () => {
    jest.useFakeTimers();
    let releaseDelete: (() => void) | undefined;
    try {
      mockSecureStoreMap.set('session_token', 'tok_A');
      mockSecureStoreMap.set('user_id', 'acct_A');
      globalThis.fetch = jest.fn(async () => ({
        ok: true, status: 200, json: async () => ({ success: true, valid: false }),
      })) as any;
      // 清理卡在删钥匙串上
      mockDeleteDelay = () => new Promise<void>(resolve => { releaseDelete = resolve; });
      const provider = renderLearningProvider();
      showSignInNotice('uncertain');
      for (let i = 0; i < 5 && mockDeleteCalls.length === 0; i += 1) {
        await settleMicrotasks();
        await jest.advanceTimersByTimeAsync(0);
      }
      expect(mockDeleteCalls.length).toBeGreaterThan(0);
      expect(getActiveAuthUserId()).toBe('acct_A');
      expect(provider.value.expiredToken).toBeNull();
      expect(getSignInNotice()).toBeNull();
      mockDeleteDelay = null;
      releaseDelete?.();
      await settleMicrotasks();
      await jest.advanceTimersByTimeAsync(0);
      expect(getActiveAuthUserId()).toBe('guest_G12345678901234');
    } finally {
      // 断言没过时也把卡住的删除放开、让清理做完：不然切换一直没结束，连带后面的用例
      mockDeleteDelay = null;
      releaseDelete?.();
      await settleMicrotasks();
      await jest.advanceTimersByTimeAsync(10_000);
      jest.useRealTimers();
    }
  });

  it('退回访客以后，登录没保存好的提示（「这次已经登录」）收起', async () => {
    mockSecureStoreMap.set('session_token', 'tok_A');
    mockSecureStoreMap.set('user_id', 'acct_A');
    globalThis.fetch = jest.fn(async () => ({
      ok: true, status: 200, json: async () => ({ success: true, valid: true, user_id: 'acct_A' }),
    })) as any;
    const provider = renderLearningProvider();
    await settleMicrotasks();
    expect(provider.value.userId).toBe('acct_A');
    showSignInNotice('uncertain');
    await provider.value.clearAuth({ clearLocalUserId: 'acct_A' });
    await settleMicrotasks();
    expect(getActiveAuthUserId()).toBe('guest_G12345678901234');
    expect(getSignInNotice()).toBeNull();
  });

  it('退出时凭证没删掉、写待清理记号过了时限，但退回访客之前写上了：不弹没退干净的提示', async () => {
    jest.useFakeTimers();
    try {
      mockSecureStoreMap.set('session_token', 'tok_A');
      mockSecureStoreMap.set('user_id', 'acct_A');
      globalThis.fetch = jest.fn(async () => ({
        ok: true, status: 200, json: async () => ({ success: true, valid: true, user_id: 'acct_A' }),
      })) as any;
      const provider = renderLearningProvider();
      await settleMicrotasks();
      expect(provider.value.userId).toBe('acct_A');
      mockDeleteDelay = () => Promise.reject(new Error('keychain'));
      let finishMark!: () => void;
      (AsyncStorage.setItem as jest.Mock).mockImplementation((key: string) =>
        key === 'auth.clearPending' ? new Promise<void>(resolve => { finishMark = resolve; }) : Promise.resolve());
      const releaseGuest = holdNextGuestRead();
      const signOut = provider.value.clearAuth({ clearLocalUserId: 'acct_A' });
      await jest.advanceTimersByTimeAsync(8_000);
      // 过了时限、还在读访客 ID 时记号写上了
      finishMark();
      await settleMicrotasks();
      releaseGuest('guest_G12345678901234');
      await signOut;
      await settleMicrotasks();
      expect(getActiveAuthUserId()).toBe('guest_G12345678901234');
      expect(signOutNotices()).toEqual([]);
      expect(getSignInNotice()).toBeNull();
    } finally {
      (AsyncStorage.setItem as jest.Mock).mockImplementation(async () => undefined);
      jest.useRealTimers();
    }
  });

  it('登录失效记下以后、新登录正在写凭证时，失效提示的清理才开始：先等登录做完，期间登录过就不清（新凭证不能删）', async () => {
    mockSecureStoreMap.set('session_token', 'tok_X');
    mockSecureStoreMap.set('user_id', 'acct_X');
    globalThis.fetch = jest.fn(async () => ({
      ok: true, status: 200, json: async () => ({ success: true, valid: true, user_id: 'acct_X' }),
    })) as any;
    const provider = renderLearningProvider();
    await settleMicrotasks();
    expect(provider.value.userId).toBe('acct_X');
    // 失效时记下的登录次数（之后才开始新登录）
    const signInsAtExpiry = getSignInCount();
    // 新登录写 token 卡住；原生那边按先后执行，之后的删除排在这次写入后面
    let releaseWrite!: () => void;
    const writeHeld = new Promise<void>(resolve => { releaseWrite = resolve; });
    (SecureStore.setItemAsync as jest.Mock).mockImplementationOnce(async (key: string, value: string) => {
      await writeHeld;
      mockSecureStoreMap.set(key, value);
    });
    mockDeleteDelay = () => writeHeld;
    const signIn = commitSignIn({ session_token: 'tok_A', user_id: 'acct_A', username: 'anna' }, true, () => setActiveAuthUserId('acct_A'));
    await settleMicrotasks();
    const clearing = provider.value.clearAuth({ ifNoSignInSince: signInsAtExpiry });
    await settleMicrotasks();
    releaseWrite();
    await signIn;
    await clearing;
    await settleMicrotasks();
    expect(mockDeleteCalls).toEqual([]);
    expect(Object.fromEntries(mockSecureStoreMap)).toEqual({ session_token: 'tok_A', user_id: 'acct_A', username: 'anna' });
    expect(getActiveAuthUserId()).toBe('acct_A');
    expect(isAuthTransitioning()).toBe(false);
  });

  it('新登录正在写凭证时又点了退出：等登录做完再退出，身份和钥匙串一致（访客、凭证都删了），不交错成「新账号、凭证删了一半」', async () => {
    mockSecureStoreMap.set('session_token', 'tok_X');
    mockSecureStoreMap.set('user_id', 'acct_X');
    globalThis.fetch = jest.fn(async () => ({
      ok: true, status: 200, json: async () => ({ success: true, valid: true, user_id: 'acct_X' }),
    })) as any;
    const provider = renderLearningProvider();
    await settleMicrotasks();
    let releaseWrite!: () => void;
    const writeHeld = new Promise<void>(resolve => { releaseWrite = resolve; });
    (SecureStore.setItemAsync as jest.Mock).mockImplementationOnce(async (key: string, value: string) => {
      await writeHeld;
      mockSecureStoreMap.set(key, value);
    });
    mockDeleteDelay = () => writeHeld;
    const signIn = commitSignIn({ session_token: 'tok_A', user_id: 'acct_A', username: 'anna' }, true, () => setActiveAuthUserId('acct_A'));
    await settleMicrotasks();
    const signOut = provider.value.clearAuth({ clearLocalUserId: 'acct_X' });
    await settleMicrotasks();
    releaseWrite();
    await signIn;
    await signOut;
    await settleMicrotasks();
    expect(getActiveAuthUserId()).toBe('guest_G12345678901234');
    expect(Object.fromEntries(mockSecureStoreMap)).toEqual({});
    expect(isAuthTransitioning()).toBe(false);
  });

  it('退出清理卡在读访客 ID、期间登录了别的账号：到时限也不定临时访客 ID，身份留在新账号', async () => {
    jest.useFakeTimers();
    try {
      mockSecureStoreMap.set('session_token', 'tok_A');
      mockSecureStoreMap.set('user_id', 'acct_A');
      globalThis.fetch = jest.fn(async () => ({
        ok: true, status: 200, json: async () => ({ success: true, valid: true, user_id: 'acct_A' }),
      })) as any;
      const provider = renderLearningProvider();
      await settleMicrotasks();
      expect(provider.value.userId).toBe('acct_A');
      holdNextGuestRead();
      const clearing = provider.value.clearAuth();
      await settleMicrotasks();
      expect(ensureGuestId).toHaveBeenCalledTimes(1);
      const endLogin = beginAuthTransition();
      setInMemorySession('tok_B', 'bob');
      setActiveAuthUserId('acct_B');
      endLogin();
      await jest.advanceTimersByTimeAsync(8_000);
      await clearing;
      expect(takeTemporaryGuestIdThisRun).not.toHaveBeenCalled();
      expect(getActiveAuthUserId()).toBe('acct_B');
      expect(isAuthTransitioning()).toBe(false);
    } finally {
      jest.useRealTimers();
    }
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
