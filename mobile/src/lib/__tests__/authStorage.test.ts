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
import { getAuthHeaders, setActiveAuthUserId, setInMemorySession, setStoredTokenIgnored } from '../authHeaders';
import { fetchWithTimeout } from '../fetchWithTimeout';
import { storedGuestId } from '../guestIdentity';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  AUTH_CLEAR_PENDING_KEY,
  INSTALL_MARKER_KEY,
  readSecureWithRetry,
  removeAuthKeys,
  removeLocalWithRetry,
  setLocalWithRetry,
  setSecure,
  setSecureWithRetry,
} from '../storage';

describe('凭证存取的成败', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    setInMemorySession(null, null);
    setStoredTokenIgnored(false);
  });

  it('钥匙串写不进去时 setSecure 返回 false', async () => {
    (SecureStore.setItemAsync as jest.Mock).mockRejectedValueOnce(new Error('keychain'));
    await expect(setSecure('session_token', 't')).resolves.toBe(false);
  });

  it('登录保存凭证偶发写错一次：重试写上；一直写错才返回 false', async () => {
    (SecureStore.setItemAsync as jest.Mock).mockRejectedValueOnce(new Error('keychain busy'));
    await expect(setSecureWithRetry('session_token', 't')).resolves.toBe(true);
    expect(SecureStore.setItemAsync).toHaveBeenCalledTimes(2);
    for (let i = 0; i < 3; i += 1) (SecureStore.setItemAsync as jest.Mock).mockRejectedValueOnce(new Error('locked'));
    await expect(setSecureWithRetry('session_token', 't')).resolves.toBe(false);
    expect(SecureStore.setItemAsync).toHaveBeenCalledTimes(5);
  });

  it('待清理记号、安装标记的写删：偶发出错重试成功返回 true，一直出错返回 false（登录时据此判断保没保持住）', async () => {
    (AsyncStorage.removeItem as jest.Mock).mockRejectedValueOnce(new Error('busy'));
    await expect(removeLocalWithRetry(AUTH_CLEAR_PENDING_KEY)).resolves.toBe(true);
    expect(AsyncStorage.removeItem).toHaveBeenCalledTimes(2);
    for (let i = 0; i < 3; i += 1) (AsyncStorage.removeItem as jest.Mock).mockRejectedValueOnce(new Error('full'));
    await expect(removeLocalWithRetry(AUTH_CLEAR_PENDING_KEY)).resolves.toBe(false);
    expect(AsyncStorage.removeItem).toHaveBeenCalledTimes(5);
    (AsyncStorage.setItem as jest.Mock).mockRejectedValueOnce(new Error('busy'));
    await expect(setLocalWithRetry(INSTALL_MARKER_KEY, '1')).resolves.toBe(true);
    expect(AsyncStorage.setItem).toHaveBeenCalledTimes(2);
    for (let i = 0; i < 3; i += 1) (AsyncStorage.setItem as jest.Mock).mockRejectedValueOnce(new Error('full'));
    await expect(setLocalWithRetry(INSTALL_MARKER_KEY, '1')).resolves.toBe(false);
    expect(AsyncStorage.setItem).toHaveBeenCalledTimes(5);
  });

  it('有一项删不掉时 removeAuthKeys 返回 false，其余照删', async () => {
    (SecureStore.deleteItemAsync as jest.Mock)
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('keychain'))
      .mockResolvedValueOnce(undefined);
    await expect(removeAuthKeys()).resolves.toBe(false);
    expect(SecureStore.deleteItemAsync).toHaveBeenCalledTimes(3);
  });

  it('启动读凭证偶发出错一次：重试读到；一直出错返回 undefined（不当成没有）', async () => {
    (SecureStore.getItemAsync as jest.Mock).mockRejectedValueOnce(new Error('keychain busy')).mockResolvedValueOnce('tok');
    await expect(readSecureWithRetry('session_token')).resolves.toBe('tok');
    for (let i = 0; i < 3; i += 1) (SecureStore.getItemAsync as jest.Mock).mockRejectedValueOnce(new Error('locked'));
    await expect(readSecureWithRetry('session_token')).resolves.toBeUndefined();
  });

  it('当前身份是访客：不读钥匙串，钥匙串读错也照常按访客发请求', async () => {
    (SecureStore.getItemAsync as jest.Mock).mockClear();
    (SecureStore.getItemAsync as jest.Mock).mockRejectedValueOnce(new Error('keychain busy'));
    (storedGuestId as jest.Mock).mockResolvedValue('guest_abc123');
    setActiveAuthUserId('guest_abc123');
    try {
      await expect(getAuthHeaders()).resolves.toEqual({ 'X-Guest-Id': 'guest_abc123' });
      expect(SecureStore.getItemAsync).not.toHaveBeenCalled();
    } finally {
      setActiveAuthUserId(null);
      (SecureStore.getItemAsync as jest.Mock).mockReset();
      (SecureStore.getItemAsync as jest.Mock).mockResolvedValue(null);
    }
  });

  it('全删掉时返回 true', async () => {
    await expect(removeAuthKeys()).resolves.toBe(true);
  });

  it('退出时旧凭证没删掉：忽略钥匙串里的 token，请求按访客发', async () => {
    (SecureStore.getItemAsync as jest.Mock).mockResolvedValue('old-token');
    (storedGuestId as jest.Mock).mockResolvedValue('guest_abc123');
    setStoredTokenIgnored(true);
    await expect(getAuthHeaders()).resolves.toEqual({ 'X-Guest-Id': 'guest_abc123' });
    setStoredTokenIgnored(false);
    await expect(getAuthHeaders()).resolves.toEqual({ 'X-Session-Token': 'old-token' });
  });

  it('内存里的新登录凭证不受屏蔽影响', async () => {
    setStoredTokenIgnored(true);
    setInMemorySession('fresh-token', 'me');
    await expect(getAuthHeaders()).resolves.toEqual({ 'X-Session-Token': 'fresh-token' });
  });
});

describe('fetchWithTimeout', () => {
  const realFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = realFetch;
    jest.useRealTimers();
  });

  it('超时就中止请求', async () => {
    jest.useFakeTimers();
    globalThis.fetch = jest.fn((_url: unknown, init?: RequestInit) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
      })) as unknown as typeof fetch;
    const pending = fetchWithTimeout('https://example.test/x', {}, 1000);
    jest.advanceTimersByTime(1000);
    await expect(pending).rejects.toThrow('aborted');
  });

  it('按时返回的请求照常拿到响应', async () => {
    const response = { ok: true, json: () => Promise.resolve({ success: true }) } as unknown as Response;
    globalThis.fetch = jest.fn(() => Promise.resolve(response)) as unknown as typeof fetch;
    const got = await fetchWithTimeout('https://example.test/x');
    expect(got).toBe(response);
    await expect(got.json()).resolves.toEqual({ success: true });
  });

  it('响应头到了、响应体挂住：读响应体也在时限到了被中止', async () => {
    jest.useFakeTimers();
    let signal: AbortSignal | undefined;
    const response = {
      ok: true,
      json: () => new Promise((_resolve, reject) => {
        signal?.addEventListener('abort', () => reject(new Error('aborted')));
      }),
    } as unknown as Response;
    globalThis.fetch = jest.fn((_url: unknown, init?: RequestInit) => {
      signal = init?.signal ?? undefined;
      return Promise.resolve(response);
    }) as unknown as typeof fetch;
    const got = await fetchWithTimeout('https://example.test/x', {}, 1000);
    const body = got.json();
    jest.advanceTimersByTime(1000);
    await expect(body).rejects.toThrow('aborted');
  });

  it('调用方自己带了 signal 就不另加', async () => {
    const controller = new AbortController();
    const fetchMock = jest.fn(() => Promise.resolve({ ok: true } as Response));
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    await fetchWithTimeout('https://example.test/x', { signal: controller.signal });
    expect((fetchMock.mock.calls[0] as unknown[])[1]).toEqual({ signal: controller.signal });
  });
});

describe('本机存储重试：调用方已经不要这次结果时不再重试', () => {
  it('第一次写出错时调用方已经放弃（排队时限过了）：不再用旧内容重试，也不等重试间隔', async () => {
    jest.useFakeTimers();
    try {
      (AsyncStorage.setItem as jest.Mock).mockClear().mockRejectedValueOnce(new Error('io'));
      let alive = true;
      let result: boolean | null = null;
      setLocalWithRetry('k', 'old', () => alive).then(ok => { result = ok; });
      alive = false;
      for (let i = 0; i < 10; i += 1) await Promise.resolve(); // 不推进定时器
      expect(result).toBe(false);
      expect(AsyncStorage.setItem).toHaveBeenCalledTimes(1);
    } finally {
      jest.useRealTimers();
    }
  });

  it('调用方还在等：照常重试', async () => {
    (AsyncStorage.removeItem as jest.Mock).mockClear().mockRejectedValueOnce(new Error('io'));
    expect(await removeLocalWithRetry('k', () => true)).toBe(true);
    expect(AsyncStorage.removeItem).toHaveBeenCalledTimes(2);
  });
});
