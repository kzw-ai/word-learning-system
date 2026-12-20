/* eslint-disable import/first -- jest.mock 必须在 import 之前 */
// 学习位置的本机存储：没传上的保存按来源各留最新一次；读不出时不当作空的写回去；切换身份中不写；
// 清理排在前面还没写完的之后，清掉以后不会被写回来

const mockStore: Record<string, string> = {};
let mockReadFails = false;
jest.mock('../storage', () => ({
  getLocalWithRetry: jest.fn(async (key: string) => mockStore[key] ?? null),
  readLocalOrThrow: jest.fn(async (key: string) => {
    if (mockReadFails) throw new Error('storage unavailable');
    return mockStore[key] ?? null;
  }),
  setLocal: jest.fn(async (key: string, value: string) => { mockStore[key] = value; }),
  setLocalWithRetry: jest.fn(async (key: string, value: string) => { mockStore[key] = value; return true; }),
  removeLocalWithRetry: jest.fn(async (key: string) => { delete mockStore[key]; return true; }),
}));

let mockActive: string | null = 'guest_1';
let mockTransitioning = false;
jest.mock('../authHeaders', () => ({
  getActiveAuthUserId: () => mockActive,
  isAuthTransitioning: () => mockTransitioning,
}));

import {
  clearLocalPosition, dropUnsynced, keepUnsynced, loadUnsynced, readLocalSession, setUnsyncedActionAt, UNSYNCED_MAX_AGE_MS,
  writeLocalSession,
} from '../learningPositionStore';
import type { StoredSave } from '../learningPositionStore';

const KEY = 'learningStateUnsynced:guest_1';
const save = (clientId: string, seq: number, wordId = 20, recordedAt = Date.now()): StoredSave => ({
  state: { wordId, word: null, module: 'word', vksLevel: null, recommendationId: null },
  localUpdated: null,
  origin: { recordedAt, clientId, seq },
});
const stored = () => JSON.parse(mockStore[KEY] || '[]') as StoredSave[];

beforeEach(() => {
  for (const key of Object.keys(mockStore)) delete mockStore[key];
  mockReadFails = false;
  mockActive = 'guest_1';
  mockTransitioning = false;
});

it('每个来源只留最新的一次；确认了只删它自己', async () => {
  await keepUnsynced('guest_1', save('a', 1));
  await keepUnsynced('guest_1', save('b', 4));
  await keepUnsynced('guest_1', save('a', 2));
  expect(stored().map(s => `${s.origin.clientId}:${s.origin.seq}`)).toEqual(['b:4', 'a:2']);
  await dropUnsynced('guest_1', 'a', 1); // 早就被取代的那次：没有它，什么也不动
  expect(stored()).toHaveLength(2);
  await dropUnsynced('guest_1', 'a', 2);
  expect(stored().map(s => s.origin.clientId)).toEqual(['b']);
  await dropUnsynced('guest_1', 'b', 4);
  expect(mockStore[KEY]).toBeUndefined();
});

it('读不出原有的：不当作空的写回去（这次只留在内存里），原有的不丢', async () => {
  await keepUnsynced('guest_1', save('a', 1));
  mockReadFails = true;
  await expect(keepUnsynced('guest_1', save('b', 1))).rejects.toThrow();
  await expect(dropUnsynced('guest_1', 'a', 1)).rejects.toThrow();
  expect(await loadUnsynced('guest_1')).toBeNull(); // 打开时读不出：先不发，回前台再读
  mockReadFails = false;
  expect(stored().map(s => s.origin.clientId)).toEqual(['a']);
});

it('切换身份中、或已经不是当前身份：不写', async () => {
  mockTransitioning = true;
  await keepUnsynced('guest_1', save('a', 1));
  await writeLocalSession('guest_1', '{"wordId":20}');
  mockTransitioning = false;
  mockActive = 'account_A';
  await keepUnsynced('guest_1', save('a', 2));
  await writeLocalSession('guest_1', '{"wordId":20}');
  expect(mockStore).toEqual({});
});

it('清理排在前面还没写完的之后：清掉的不会被写回来', async () => {
  const pending = [keepUnsynced('guest_1', save('a', 1)), writeLocalSession('guest_1', '{"wordId":20}')];
  // 退出：进入切换，清理
  mockTransitioning = true;
  const cleared = clearLocalPosition('guest_1');
  const late = keepUnsynced('guest_1', save('a', 2)); // 清理之后才排上的（还是旧身份的页面记下的）
  await Promise.all([...pending, cleared, late]);
  expect(await cleared).toBe(true);
  expect(mockStore).toEqual({});
  expect(await readLocalSession('guest_1')).toBeNull();
});

it('读出时丢掉过期的和读不懂的，按记下的先后排', async () => {
  const now = Date.now();
  mockStore[KEY] = JSON.stringify([
    save('new', 1, 21, now - 1000),
    save('old', 1, 22, now - UNSYNCED_MAX_AGE_MS - 1000),
    { origin: { clientId: 'broken' } },
    save('mid', 3, 23, now - 5000),
    save('mid', 2, 24, now - 6000),
  ]);
  const loaded = await loadUnsynced('guest_1');
  expect((loaded ?? []).map(s => `${s.origin.clientId}:${s.origin.seq}`)).toEqual(['mid:3', 'new:1']);
});

it('第一次发出时补上操作时刻：只补它自己；已经有的不改；确认删掉了的不写回来；切换身份中不写', async () => {
  await keepUnsynced('guest_1', save('a', 1));
  await keepUnsynced('guest_1', save('b', 1));
  await setUnsyncedActionAt('guest_1', 'a', 1, 111);
  expect(stored().map(s => [s.origin.clientId, s.origin.actionAt])).toEqual([['a', 111], ['b', undefined]]);
  await setUnsyncedActionAt('guest_1', 'a', 1, 222); // 已经补过：不改
  expect(stored()[0].origin.actionAt).toBe(111);
  await dropUnsynced('guest_1', 'b', 1);
  await setUnsyncedActionAt('guest_1', 'b', 1, 333); // 已经确认删掉：不写回来
  expect(stored().map(s => s.origin.clientId)).toEqual(['a']);
  await keepUnsynced('guest_1', save('c', 1));
  mockTransitioning = true;
  await setUnsyncedActionAt('guest_1', 'c', 1, 444);
  mockTransitioning = false;
  expect(stored().find(s => s.origin.clientId === 'c')?.origin.actionAt).toBeUndefined();
});

it('写不进去（存储出错）：只是没存上，不抛到调用的地方', async () => {
  const storage = jest.requireMock('../storage');
  (storage.setLocalWithRetry as jest.Mock).mockImplementationOnce(async () => false);
  await expect(keepUnsynced('guest_1', save('a', 1))).resolves.toBeUndefined();
  expect(mockStore[KEY]).toBeUndefined();
});

it('取代另一个来源的那次：在同一次写入里删旧的、加新的', async () => {
  await keepUnsynced('guest_1', save('last-run', 3));
  await keepUnsynced('guest_1', save('other', 1));
  const storage = jest.requireMock('../storage');
  (storage.setLocalWithRetry as jest.Mock).mockClear();
  await keepUnsynced('guest_1', save('this-run', 1), { clientId: 'last-run', seq: 3 });
  expect(storage.setLocalWithRetry).toHaveBeenCalledTimes(1);
  expect(stored().map(s => `${s.origin.clientId}:${s.origin.seq}`)).toEqual(['other:1', 'this-run:1']);
});

it('一次读取卡住不回来：8 秒后按出错处理，后面排着的写入、清理照常做完', async () => {
  jest.useFakeTimers();
  try {
    const storage = jest.requireMock('../storage');
    (storage.getLocalWithRetry as jest.Mock).mockImplementationOnce(() => new Promise(() => undefined));
    const stuck = readLocalSession('guest_1');
    const kept = keepUnsynced('guest_1', save('a', 1));
    const cleared = clearLocalPosition('guest_1');
    const stuckFails = expect(stuck).rejects.toThrow();
    await jest.advanceTimersByTimeAsync(8000);
    await stuckFails;
    await kept;
    expect(await cleared).toBe(true);
    expect(mockStore).toEqual({});
  } finally {
    jest.useRealTimers();
  }
});

it('读改写里的读卡过了 8 秒、之后才回来：不再写（不盖掉放行以后排在后面的新保存、清理）', async () => {
  jest.useFakeTimers();
  try {
    const storage = jest.requireMock('../storage');
    let release!: (raw: string | null) => void;
    (storage.readLocalOrThrow as jest.Mock).mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
    const stale = keepUnsynced('guest_1', save('a', 1, 7));
    const staleFails = expect(stale).rejects.toThrow();
    const fresh = keepUnsynced('guest_1', save('b', 1, 9));
    await jest.advanceTimersByTimeAsync(8000);
    await staleFails;
    await fresh;
    expect(stored().map(item => item.origin.clientId)).toEqual(['b']);
    release(null); // 卡住的那次读这时才回来
    await jest.advanceTimersByTimeAsync(0);
    expect(stored().map(item => item.origin.clientId)).toEqual(['b']);
    // 清理也一样：先删待传，这一步卡过了时限，第二步（位置镜像）不再接着删
    mockStore['learningSession:guest_1'] = '{"wordId":20}';
    let releaseRemove!: (ok: boolean) => void;
    (storage.removeLocalWithRetry as jest.Mock).mockClear()
      .mockImplementationOnce(() => new Promise(resolve => { releaseRemove = resolve; }));
    const cleared = clearLocalPosition('guest_1');
    const later = keepUnsynced('guest_1', save('c', 1, 11));
    await jest.advanceTimersByTimeAsync(8000);
    expect(await cleared).toBe(false);
    await later;
    releaseRemove(true);
    await jest.advanceTimersByTimeAsync(0);
    expect((storage.removeLocalWithRetry as jest.Mock).mock.calls.map(call => call[0])).toEqual([KEY]);
    expect(mockStore['learningSession:guest_1']).toBe('{"wordId":20}');
    expect(stored().map(item => item.origin.clientId)).toEqual(['b', 'c']);
  } finally {
    jest.useRealTimers();
  }
});

it('读的期间开始了换号（普通登录不清这个身份的记录）：这次保存照样存上', async () => {
  const storage = jest.requireMock('../storage');
  let release!: (raw: string | null) => void;
  (storage.readLocalOrThrow as jest.Mock).mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
  const kept = keepUnsynced('guest_1', save('a', 1, 7));
  await Promise.resolve();
  mockTransitioning = true; // 登录已有账号的请求成功，进入切换
  release(null);
  await kept;
  mockTransitioning = false;
  expect(stored().map(item => item.origin.clientId)).toEqual(['a']);
});
