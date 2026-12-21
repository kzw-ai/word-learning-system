/* eslint-disable import/first -- jest.mock 必须在 import 之前 */
jest.mock('expo-secure-store', () => ({
  getItemAsync: jest.fn(() => Promise.resolve(null)),
  setItemAsync: jest.fn(() => Promise.resolve()),
  deleteItemAsync: jest.fn(() => Promise.resolve()),
}));
jest.mock('@react-native-async-storage/async-storage', () => ({
  getItem: jest.fn(() => Promise.resolve(null)),
  setItem: jest.fn(() => Promise.resolve()),
  removeItem: jest.fn(() => Promise.resolve()),
}));
jest.mock('../guestIdentity', () => ({
  storedGuestId: jest.fn(() => Promise.resolve(null)),
  isGuestId: (id: string | null | undefined) => typeof id === 'string' && id.startsWith('guest_'),
}));

import * as SecureStore from 'expo-secure-store';
import {
  beginAuthTransition,
  bumpAuthEpoch,
  getAuthEpoch,
  getAuthHeaders,
  getAuthStateSnapshot,
  getInMemoryUsername,
  isAuthTransitioning,
  noteSignIn,
  setActiveAuthUserId,
  setInMemorySession,
  snapshotSignIn,
  setStoredTokenIgnored,
  subscribeAuthState,
} from '../authHeaders';
import { authenticatedFetch, registerUnauthorizedHandler } from '../authClient';
import { fetchJson } from '../apiClient';
import { storedGuestId } from '../guestIdentity';

describe('getAuthHeaders', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    setInMemorySession(null, null);
    registerUnauthorizedHandler(null);
  });

  it('有 token 时带 X-Session-Token', async () => {
    (SecureStore.getItemAsync as jest.Mock).mockResolvedValue('token123');
    await expect(getAuthHeaders()).resolves.toEqual({ 'X-Session-Token': 'token123' });
  });

  it('无 token 有 guest id 时带 X-Guest-Id', async () => {
    (SecureStore.getItemAsync as jest.Mock).mockResolvedValue(null);
    (storedGuestId as jest.Mock).mockResolvedValue('guest_abc123');
    await expect(getAuthHeaders()).resolves.toEqual({ 'X-Guest-Id': 'guest_abc123' });
  });

  it('两者都没有时为空对象', async () => {
    (SecureStore.getItemAsync as jest.Mock).mockResolvedValue(null);
    (storedGuestId as jest.Mock).mockResolvedValue(null);
    await expect(getAuthHeaders()).resolves.toEqual({});
  });

  it('token 优先于 guest id', async () => {
    (SecureStore.getItemAsync as jest.Mock).mockResolvedValue('token123');
    (storedGuestId as jest.Mock).mockResolvedValue('guest_abc123');
    await expect(getAuthHeaders()).resolves.toEqual({ 'X-Session-Token': 'token123' });
  });

  it('这次不用钥匙串里的凭证、身份却是登录账号：请求失败，不改按访客发（访客身份照常带 X-Guest-Id）', async () => {
    (SecureStore.getItemAsync as jest.Mock).mockResolvedValue('token123');
    (storedGuestId as jest.Mock).mockResolvedValue('guest_abc123');
    setStoredTokenIgnored(true);
    try {
      setActiveAuthUserId('acct_A');
      await expect(getAuthHeaders()).rejects.toThrow('Couldn’t read the saved sign-in');
      setActiveAuthUserId('guest_abc123');
      await expect(getAuthHeaders()).resolves.toEqual({ 'X-Guest-Id': 'guest_abc123' });
    } finally {
      setStoredTokenIgnored(false);
      setActiveAuthUserId(null);
    }
  });

  it('身份切换中（退出时凭证没删掉、正退回访客）不按上一条抛错：登录请求不需要账号凭证', async () => {
    (SecureStore.getItemAsync as jest.Mock).mockResolvedValue('token123');
    (storedGuestId as jest.Mock).mockResolvedValue('guest_abc123');
    setStoredTokenIgnored(true);
    setActiveAuthUserId('acct_A');
    const endTransition = beginAuthTransition();
    try {
      await expect(getAuthHeaders()).resolves.toEqual({ 'X-Guest-Id': 'guest_abc123' });
    } finally {
      endTransition();
      setStoredTokenIgnored(false);
      setActiveAuthUserId(null);
    }
  });

  it('读凭证一直不回来：authenticatedFetch 到时限按出错结束，不一直等', async () => {
    jest.useFakeTimers();
    (SecureStore.getItemAsync as jest.Mock).mockImplementation(() => new Promise(() => undefined));
    const fetchMock = jest.fn();
    const origFetch = globalThis.fetch;
    globalThis.fetch = fetchMock as any;
    try {
      const request = authenticatedFetch('/api/stats');
      const settled = expect(request).rejects.toThrow('Reading the sign-in timed out');
      await jest.advanceTimersByTimeAsync(10_000);
      await settled;
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      (SecureStore.getItemAsync as jest.Mock).mockImplementation(() => Promise.resolve(null));
      globalThis.fetch = origFetch;
      jest.useRealTimers();
    }
  });

  it('仅内存登录态（未勾选 7 天）优先使用内存 token 与用户名', async () => {
    (SecureStore.getItemAsync as jest.Mock).mockResolvedValue(null);
    setInMemorySession('mem_tok', 'alice');
    await expect(getAuthHeaders()).resolves.toEqual({ 'X-Session-Token': 'mem_tok' });
    expect(getInMemoryUsername()).toBe('alice');
  });

  it('业务请求收到 401 时触发过期登录态清理回调', async () => {
    setInMemorySession('expired_tok', 'alice');
    const onExpired = jest.fn();
    registerUnauthorizedHandler(onExpired);
    const origFetch = globalThis.fetch;
    globalThis.fetch = jest.fn().mockResolvedValue({ status: 401 }) as any;
    try {
      await authenticatedFetch('/api/review/user/u1/due');
      expect(onExpired).toHaveBeenCalledWith('expired_tok');
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('请求在路上时退出、换号（认证代次变了）：回来的 401 是上一个身份的，不通知（第十八轮 P2）', async () => {
    setInMemorySession('old_tok', 'alice');
    const onExpired = jest.fn();
    registerUnauthorizedHandler(onExpired);
    const origFetch = globalThis.fetch;
    globalThis.fetch = jest.fn().mockImplementation(async () => {
      bumpAuthEpoch();
      return { status: 401 };
    }) as any;
    try {
      await authenticatedFetch('/api/review/user/u1/due');
      await expect(fetchJson('/words')).rejects.toThrow('401');
      expect(onExpired).not.toHaveBeenCalled();
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('apiClient.fetchJson 收到 401 同样触发过期登录态清理回调', async () => {
    setInMemorySession('expired_tok2', 'bob');
    const onExpired = jest.fn();
    registerUnauthorizedHandler(onExpired);
    const origFetch = globalThis.fetch;
    globalThis.fetch = jest.fn().mockResolvedValue({ ok: false, status: 401 }) as any;
    try {
      await expect(fetchJson('/words')).rejects.toThrow('401');
      expect(onExpired).toHaveBeenCalledWith('expired_tok2');
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('authenticatedFetch 在读取凭证中途发生 clearAuth（authEpoch 变更）时立即中止且不发 fetch', async () => {
    let resolveToken!: (v: string | null) => void;
    (SecureStore.getItemAsync as jest.Mock).mockImplementationOnce(
      () =>
        new Promise<string | null>(resolve => {
          resolveToken = resolve;
        })
    );
    (storedGuestId as jest.Mock).mockResolvedValue('guest_G12345678901234');

    const startEpoch = getAuthEpoch();
    const origFetch = globalThis.fetch;
    const fetchSpy = jest.fn();
    globalThis.fetch = fetchSpy as any;

    try {
      const reqPromise = authenticatedFetch('/api/learning/exercise/record', {
        method: 'POST',
        expectedAuthEpoch: startEpoch,
        body: JSON.stringify({ userId: 'account_A' }),
      });

      // clearAuth() 在读取凭证中途执行：同步递增 authEpoch 并删除了 token，此时 getAuthHeaders 会回退到 guest_G
      bumpAuthEpoch();
      resolveToken(null);

      await expect(reqPromise).rejects.toThrow('Auth session changed');
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('beginAuthTransition 期间即使携带当前 authEpoch 也会拒绝发请求，且过渡结束后不复活', async () => {
    (SecureStore.getItemAsync as jest.Mock).mockResolvedValue(null);
    (storedGuestId as jest.Mock).mockResolvedValue('guest_G12345678901234');
    const origFetch = globalThis.fetch;
    const fetchSpy = jest.fn().mockResolvedValue({ status: 200, ok: true });
    globalThis.fetch = fetchSpy as any;

    const endTransition = beginAuthTransition();
    try {
      expect(isAuthTransitioning()).toBe(true);
      const midEpoch = getAuthEpoch();

      // 过渡期内新建任务即使捕获到递增后的 midEpoch，也必须被拒绝且不发 fetch
      await expect(
        authenticatedFetch('/api/learning/session/start', {
          method: 'POST',
          expectedAuthEpoch: midEpoch,
          body: JSON.stringify({ userId: 'account_A' }),
        })
      ).rejects.toThrow('Auth session changed');
      expect(fetchSpy).not.toHaveBeenCalled();

      // 过渡结束（幂等调用多次也不出现负计数）
      endTransition();
      endTransition();
      expect(isAuthTransitioning()).toBe(false);

      // 过渡期捕获的 midEpoch 在过渡结束后依然作废
      await expect(
        authenticatedFetch('/api/learning/session/start', {
          method: 'POST',
          expectedAuthEpoch: midEpoch,
          body: JSON.stringify({ userId: 'account_A' }),
        })
      ).rejects.toThrow('Auth session changed');
      expect(fetchSpy).not.toHaveBeenCalled();

      // 过渡结束后以新代次发起的正常访客请求放行
      const postEpoch = getAuthEpoch();
      await authenticatedFetch('/api/learning/session/start', {
        method: 'POST',
        expectedAuthEpoch: postEpoch,
        body: JSON.stringify({ userId: 'guest_G12345678901234' }),
      });
      expect(fetchSpy).toHaveBeenCalledTimes(1);
    } finally {
      endTransition();
      globalThis.fetch = origFetch;
    }
  });

  it('subscribeAuthState 与 getAuthStateSnapshot 在重叠过渡及 epoch 递增时返回稳定快照', () => {
    const snapshots: { authEpoch: number; transitioning: boolean }[] = [];
    const before = getAuthStateSnapshot();
    expect(getAuthStateSnapshot()).toBe(before);

    const unsubscribe = subscribeAuthState(() => {
      snapshots.push(getAuthStateSnapshot());
    });

    const end1 = beginAuthTransition();
    const end2 = beginAuthTransition();
    expect(isAuthTransitioning()).toBe(true);
    expect(snapshots).toHaveLength(2);
    expect(snapshots[0].transitioning).toBe(true);
    expect(snapshots[1].transitioning).toBe(true);
    expect(snapshots[1].authEpoch).toBe(snapshots[0].authEpoch + 1);

    // 第一段结束时第二段仍在进行，transitioning 仍为 true，但 epoch 递增
    end1();
    expect(isAuthTransitioning()).toBe(true);
    expect(snapshots[snapshots.length - 1].transitioning).toBe(true);

    // 全部过渡结束后 transitioning 变回 false，重复调用幂等不额外通知
    end2();
    const countAfterEnd2 = snapshots.length;
    end2();
    expect(isAuthTransitioning()).toBe(false);
    expect(snapshots).toHaveLength(countAfterEnd2);
    expect(snapshots[snapshots.length - 1].transitioning).toBe(false);

    // 未变更时连续读取快照保持引用一致（符合 useSyncExternalStore 契约）
    const stable = getAuthStateSnapshot();
    expect(getAuthStateSnapshot()).toBe(stable);

    unsubscribe();
    const end3 = beginAuthTransition();
    end3();
    expect(snapshots).toHaveLength(countAfterEnd2);
  });
});

describe('snapshotSignIn：账号页判断还是不是同一次登录', () => {
  it('前一个账号的清理在点退出之后才做完（结束过渡改了代次）：仍算同一次登录，退出照常做', () => {
    setActiveAuthUserId('acct_A');
    // A 登录失效，清理卡在读访客 ID（占着一层过渡）
    const endOldClear = beginAuthTransition();
    // 这期间登录了 B
    const endLogin = beginAuthTransition();
    noteSignIn('acct_B');
    setActiveAuthUserId('acct_B');
    endLogin();
    // 进账号页点退出
    const stillSame = snapshotSignIn();
    endOldClear();
    expect(stillSame()).toBe(true);
  });

  it('期间重新登录了（同一个账号也算）、退回了访客：都不算同一次', () => {
    setActiveAuthUserId('acct_B');
    const afterRelogin = snapshotSignIn();
    noteSignIn('acct_B');
    expect(afterRelogin()).toBe(false);
    const afterGuest = snapshotSignIn();
    setActiveAuthUserId('guest_G12345678901234');
    expect(afterGuest()).toBe(false);
  });
});

describe('authenticatedFetch withoutIdentity（登录着注册另一个账号）', () => {
  it('不读钥匙串、访客 ID，不带身份请求头：读凭证期间退回了访客，也不会带上访客 ID 让服务器并进新账号', async () => {
    setActiveAuthUserId('user_A');
    setInMemorySession(null, null);
    (SecureStore.getItemAsync as jest.Mock).mockClear();
    (storedGuestId as jest.Mock).mockClear();
    (storedGuestId as jest.Mock).mockResolvedValue('guest_G12345678901234');
    const origFetch = globalThis.fetch;
    const fetchSpy = jest.fn().mockResolvedValue({ status: 200, ok: true });
    globalThis.fetch = fetchSpy as any;
    try {
      await authenticatedFetch('/api/auth/register', { method: 'POST', body: '{}', withoutIdentity: true });
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      const headers = fetchSpy.mock.calls[0][1].headers as Record<string, string>;
      expect(headers['X-Session-Token']).toBeUndefined();
      expect(headers['X-Guest-Id']).toBeUndefined();
      expect(SecureStore.getItemAsync).not.toHaveBeenCalled();
      expect(storedGuestId).not.toHaveBeenCalled();
    } finally {
      globalThis.fetch = origFetch;
      setActiveAuthUserId(null);
    }
  });
});
