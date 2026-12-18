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
}));

import * as SecureStore from 'expo-secure-store';
import { getAuthHeaders, setInMemorySession, setStoredTokenIgnored } from '../authHeaders';
import { fetchWithTimeout } from '../fetchWithTimeout';
import { storedGuestId } from '../guestIdentity';
import { removeAuthKeys, setSecure } from '../storage';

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

  it('有一项删不掉时 removeAuthKeys 返回 false，其余照删', async () => {
    (SecureStore.deleteItemAsync as jest.Mock)
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('keychain'))
      .mockResolvedValueOnce(undefined);
    await expect(removeAuthKeys()).resolves.toBe(false);
    expect(SecureStore.deleteItemAsync).toHaveBeenCalledTimes(3);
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
