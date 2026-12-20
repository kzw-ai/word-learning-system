/* eslint-disable import/first -- jest.mock 必须在 import 之前 */
jest.mock('expo-crypto', () => ({
  getRandomValues: (arr: Uint8Array) => arr,
}));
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

import { buildApiUrl, setApiBaseUrl, getApiBaseUrl, resolveDefaultBase, saveLearningState, fetchLearningState } from '../apiClient';
import * as authHeaders from '../authHeaders';

describe('buildApiUrl', () => {
  it('拼接相对路径（带 / 与不带 /）', () => {
    setApiBaseUrl('http://127.0.0.1:5014');
    expect(buildApiUrl('/word/1')).toBe('http://127.0.0.1:5014/word/1');
    expect(buildApiUrl('word/1')).toBe('http://127.0.0.1:5014/word/1');
  });

  it('绝对 URL 原样透传', () => {
    expect(buildApiUrl('http://example.com/x')).toBe('http://example.com/x');
    expect(buildApiUrl('https://example.com/x')).toBe('https://example.com/x');
  });

  it('base URL 去尾部斜杠', () => {
    setApiBaseUrl('http://127.0.0.1:5014/');
    expect(buildApiUrl('/word/1')).toBe('http://127.0.0.1:5014/word/1');
  });

  it('空路径返回 base URL', () => {
    setApiBaseUrl('http://127.0.0.1:5014');
    expect(buildApiUrl('')).toBe('http://127.0.0.1:5014');
  });

  it('默认 base URL 是本地后端 5014', () => {
    setApiBaseUrl(null);
    expect(getApiBaseUrl()).toBe('http://127.0.0.1:5014');
  });
});

describe('resolveDefaultBase', () => {
  it('开发包默认本地后端', () => {
    expect(resolveDefaultBase(true)).toBe('http://127.0.0.1:5014');
  });

  it('正式包默认线上地址', () => {
    expect(resolveDefaultBase(false)).toBe('https://learnchinese.kzwbelieve.top');
  });

  it('环境变量优先', () => {
    expect(resolveDefaultBase(true, 'http://192.168.1.10:5014')).toBe('http://192.168.1.10:5014');
    expect(resolveDefaultBase(false, 'http://192.168.1.10:5014/')).toBe('http://192.168.1.10:5014');
  });
});

describe('saveLearningState', () => {
  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('拿到请求头以后才算「多久以前」：读凭证时被挂起一分钟，这一分钟也算上', async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-12-18T10:00:00.000Z'));
    let release!: (headers: Record<string, string>) => void;
    jest.spyOn(authHeaders, 'getAuthHeaders').mockImplementation(() => new Promise(resolve => { release = resolve; }));
    const fetchMock = jest.fn(async (_url: string, _init: RequestInit) => ({
      ok: true, status: 200, json: async () => ({ success: true, applied: true }),
    }));
    (globalThis as any).fetch = fetchMock;
    const recordedAt = Date.now();
    const saving = saveLearningState('guest_1', { wordId: 1, module: 'word' }, { recordedAt, clientId: 'c1', seq: 3 });
    jest.setSystemTime(recordedAt + 60_000); // 读安全存储时被挂起
    release({ 'X-Guest-Id': 'guest_1' });
    await saving;
    const body = JSON.parse(fetchMock.mock.calls[0][1].body as string);
    expect(body).toMatchObject({ wordId: 1, module: 'word', clientId: 'c1', seq: 3 });
    expect(body.ageMs).toBe(60_000);
  });

  it('不给来历（清空学习位置）：只发位置本身', async () => {
    jest.spyOn(authHeaders, 'getAuthHeaders').mockResolvedValue({ 'X-Guest-Id': 'guest_1' });
    const fetchMock = jest.fn(async (_url: string, _init: RequestInit) => ({
      ok: true, status: 200, json: async () => ({ success: true, applied: true }),
    }));
    (globalThis as any).fetch = fetchMock;
    await saveLearningState('guest_1', { wordId: null, module: null });
    expect(JSON.parse(fetchMock.mock.calls[0][1].body as string)).toEqual({ wordId: null, module: null });
  });

  it('说不清写没写入（没有 applied）：不算确认，报错（这次保存留着再发）', async () => {
    jest.spyOn(authHeaders, 'getAuthHeaders').mockResolvedValue({ 'X-Guest-Id': 'guest_1' });
    (globalThis as any).fetch = jest.fn(async () => ({ ok: true, status: 200, json: async () => ({ success: true }) }));
    await expect(saveLearningState('guest_1', { wordId: 1, module: 'word' }, { recordedAt: Date.now(), clientId: 'c1', seq: 1 }))
      .rejects.toThrow();
  });

  it('判输了却没带服务器那份：不算确认，报错（再发一次，服务器会带回它的那份）', async () => {
    jest.spyOn(authHeaders, 'getAuthHeaders').mockResolvedValue({ 'X-Guest-Id': 'guest_1' });
    (globalThis as any).fetch = jest.fn(async () => ({
      ok: true, status: 200, json: async () => ({ success: true, applied: false, conflict: true, state: {} }),
    }));
    await expect(saveLearningState('guest_1', { wordId: 1, module: 'word' }, { recordedAt: Date.now(), clientId: 'c1', seq: 1 }))
      .rejects.toThrow();
  });

  it('早就判过（没写入、不算判输）却没带服务器那份：同样报错，不当确认', async () => {
    jest.spyOn(authHeaders, 'getAuthHeaders').mockResolvedValue({ 'X-Guest-Id': 'guest_1' });
    (globalThis as any).fetch = jest.fn(async () => ({
      ok: true, status: 200, json: async () => ({ success: true, applied: false, conflict: false, state: {} }),
    }));
    await expect(saveLearningState('guest_1', { wordId: 1, module: 'word' }, { recordedAt: Date.now(), clientId: 'c1', seq: 1 }))
      .rejects.toThrow();
  });

  it('旧后端判输只回 applied:false（没有新协议的字段）：照旧当作判过了，不报错', async () => {
    jest.spyOn(authHeaders, 'getAuthHeaders').mockResolvedValue({ 'X-Guest-Id': 'guest_1' });
    (globalThis as any).fetch = jest.fn(async () => ({
      ok: true, status: 200, json: async () => ({ success: true, applied: false, message: 'A newer learning position is already saved' }),
    }));
    await expect(saveLearningState('guest_1', { wordId: 1, module: 'word' }, { recordedAt: Date.now(), clientId: 'c1', seq: 1 }))
      .resolves.toEqual(expect.objectContaining({ applied: false, conflict: false }));
  });

  it('拿请求头的时候身份变了（退出、换号）：根本不发出去', async () => {
    let release!: (headers: Record<string, string>) => void;
    const headers = new Promise<Record<string, string>>(resolve => { release = resolve; });
    jest.spyOn(authHeaders, 'getAuthHeaders').mockImplementation(() => headers);
    const fetchMock = jest.fn();
    (globalThis as any).fetch = fetchMock;
    let current = true;
    const saving = saveLearningState('guest_1', { wordId: 1, module: 'word' }, { recordedAt: Date.now(), clientId: 'c1', seq: 1 },
      () => current);
    const reading = fetchLearningState('guest_1', () => current);
    current = false; // 读凭证期间退出了
    release({ 'X-Guest-Id': 'guest_2' });
    await expect(saving).rejects.toThrow();
    await expect(reading).rejects.toThrow();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('fetchLearningState', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('GET 不带请求体；带回服务器此刻的时间', async () => {
    jest.spyOn(authHeaders, 'getAuthHeaders').mockResolvedValue({ 'X-Guest-Id': 'guest_1' });
    const fetchMock = jest.fn(async (_url: string, _init: RequestInit) => ({
      ok: true, status: 200, json: async () => ({ success: true, data: { wordId: 3, module: null, version: 7 }, serverNow: 123 }),
    }));
    (globalThis as any).fetch = fetchMock;
    const got = await fetchLearningState('guest_1', () => true);
    expect(got).toEqual({ state: { wordId: 3, module: null, version: 7 }, serverNow: 123 });
    expect('body' in fetchMock.mock.calls[0][1]).toBe(false);
  });

  it('没有位置对象（部署切换中、中间层出错）：不算取到，报错', async () => {
    jest.spyOn(authHeaders, 'getAuthHeaders').mockResolvedValue({ 'X-Guest-Id': 'guest_1' });
    for (const body of [{ success: true }, { success: true, data: [] }, { success: true, data: {} }]) {
      (globalThis as any).fetch = jest.fn(async () => ({ ok: true, status: 200, json: async () => body }));
      await expect(fetchLearningState('guest_1')).rejects.toThrow();
    }
  });

  it('读凭证卡住不回来：按出错处理，不一直挂着', async () => {
    jest.useFakeTimers();
    try {
      jest.spyOn(authHeaders, 'getAuthHeaders').mockReturnValue(new Promise(() => undefined));
      (globalThis as any).fetch = jest.fn();
      const pending = fetchLearningState('guest_1');
      const settled = expect(pending).rejects.toThrow('timed out');
      jest.advanceTimersByTime(10_000);
      await settled;
      expect((globalThis as any).fetch).not.toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });
});
