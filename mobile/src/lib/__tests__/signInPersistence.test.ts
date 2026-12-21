/* eslint-disable import/first -- jest.mock 必须在 import 之前 */
// 登录保存凭证 + 下一次冷启动：两段接起来看，「告诉学习者保没保持住」和冷启动的实际结果要一致
const local: Record<string, string> = {};
const secure: Record<string, string> = {};
jest.mock('@react-native-async-storage/async-storage', () => ({
  getItem: jest.fn((k: string) => Promise.resolve(k in local ? local[k] : null)),
  setItem: jest.fn((k: string, v: string) => {
    local[k] = v;
    return Promise.resolve();
  }),
  removeItem: jest.fn((k: string) => {
    delete local[k];
    return Promise.resolve();
  }),
}));
jest.mock('expo-secure-store', () => ({
  getItemAsync: jest.fn((k: string) => Promise.resolve(k in secure ? secure[k] : null)),
  setItemAsync: jest.fn((k: string, v: string) => {
    secure[k] = v;
    return Promise.resolve();
  }),
  deleteItemAsync: jest.fn((k: string) => {
    delete secure[k];
    return Promise.resolve();
  }),
}));
jest.mock('../guestIdentity', () => ({
  storedGuestId: jest.fn(() => Promise.resolve('guest_abc123')),
  probeStoredGuestId: jest.fn(() => Promise.resolve('present')),
  isGuestId: (id: string | null | undefined) => typeof id === 'string' && id.startsWith('guest_'),
  keepNewGuestIdInMemoryThisRun: jest.fn(),
  allowGuestIdPersistenceNow: jest.fn(),
}));

import AsyncStorage from '@react-native-async-storage/async-storage';
import * as SecureStore from 'expo-secure-store';
import { getSessionToken, setInMemorySession, setStoredTokenIgnored } from '../authHeaders';
import { persistSignIn } from '../signInPersistence';
import { prepareStoredAuth } from '../startupAuth';
import { AUTH_CLEAR_PENDING_KEY, INSTALL_MARKER_KEY } from '../storage';

const NEW = { session_token: 'new-token', user_id: 'user_new', username: 'newbie' };

/** 让 mock 对某个键一直出错（存储读写会重试 3 次，一直出错才算失败） */
const failFor = (fn: unknown, key: string) => {
  const mock = fn as jest.Mock;
  const real = mock.getMockImplementation()!;
  mock.mockImplementation((k: string, ...rest: unknown[]) => (k === key ? Promise.reject(new Error('storage')) : real(k, ...rest)));
};

/** 某个键第一次写成功、之后一直出错（存储在第一步之后才坏） */
const failAfterFirst = (fn: unknown, key: string) => {
  const mock = fn as jest.Mock;
  const real = mock.getMockImplementation()!;
  let first = true;
  mock.mockImplementation((k: string, ...rest: unknown[]) => {
    if (k !== key) return real(k, ...rest);
    if (first) {
      first = false;
      return real(k, ...rest);
    }
    return Promise.reject(new Error('storage'));
  });
};

/** 模拟下一次冷启动：新进程，内存里什么都没有，存储恢复正常；返回启动时用不用得上钥匙串里的凭证 */
const coldStart = async () => {
  for (const fn of [AsyncStorage.getItem, AsyncStorage.setItem, AsyncStorage.removeItem,
    SecureStore.getItemAsync, SecureStore.setItemAsync, SecureStore.deleteItemAsync]) {
    (fn as jest.Mock).mockImplementation(originals.get(fn)!);
  }
  setInMemorySession(null, null);
  setStoredTokenIgnored(false);
  const result = await prepareStoredAuth();
  // 冷启动按钥匙串里的 token 和账号 ID 恢复身份（见 LearningContext），用户名只用于显示
  return result === 'ok' && secure.user_id ? `${await getSessionToken()}|${secure.user_id}|${secure.username}` : null;
};
const NEW_IDENTITY = 'new-token|user_new|newbie';

const originals = new Map<unknown, (...args: never[]) => unknown>();

describe('persistSignIn + 下一次冷启动', () => {
  beforeAll(() => {
    for (const fn of [AsyncStorage.getItem, AsyncStorage.setItem, AsyncStorage.removeItem,
      SecureStore.getItemAsync, SecureStore.setItemAsync, SecureStore.deleteItemAsync]) {
      originals.set(fn, (fn as jest.Mock).getMockImplementation()!);
    }
  });

  beforeEach(() => {
    jest.clearAllMocks();
    for (const [fn, impl] of originals) (fn as jest.Mock).mockImplementation(impl);
    Object.keys(local).forEach(k => delete local[k]);
    Object.keys(secure).forEach(k => delete secure[k]);
    // 已经装过（有安装标记），钥匙串里是上一个账号的凭证
    local[INSTALL_MARKER_KEY] = '1';
    Object.assign(secure, { session_token: 'old-token', user_id: 'user_old', username: 'oldie' });
    setInMemorySession(null, null);
    setStoredTokenIgnored(false);
  });

  it.each([['已经装过', true], ['还没有安装标记（启动时没写上）', false]])('都写上了（%s）：保持登录，冷启动用的是新账号', async (_name, installed) => {
    if (!installed) delete local[INSTALL_MARKER_KEY];
    await expect(persistSignIn(NEW, true)).resolves.toBe(true);
    expect(secure).toEqual({ session_token: 'new-token', user_id: 'user_new', username: 'newbie' });
    expect(local[AUTH_CLEAR_PENDING_KEY]).toBeUndefined();
    expect(local[INSTALL_MARKER_KEY]).toBe('1');
    await expect(coldStart()).resolves.toBe(NEW_IDENTITY);
  });

  it('App 在保存的任何一步之后被杀：下次冷启动要么还是原来的账号（还没开始写），要么是访客，只有全部做完才是新账号', async () => {
    const snapshots: { local: Record<string, string>; secure: Record<string, string> }[] = [
      { local: { ...local }, secure: { ...secure } },
    ];
    // 写入真正落下要等一会儿（下一轮事件循环）；记下每次写的开始和完成，看是不是一步做完才开始下一步
    const events: string[] = [];
    for (const fn of [AsyncStorage.setItem, AsyncStorage.removeItem, SecureStore.setItemAsync, SecureStore.deleteItemAsync]) {
      const real = originals.get(fn)!;
      (fn as jest.Mock).mockImplementation((...args: never[]) => {
        events.push(`start ${String(args[0])}`);
        return new Promise(resolve => setTimeout(resolve, 0))
          .then(() => real(...args) as Promise<unknown>)
          .then(r => {
            events.push(`done ${String(args[0])}`);
            snapshots.push({ local: { ...local }, secure: { ...secure } });
            return r;
          });
      });
    }
    await expect(persistSignIn(NEW, true)).resolves.toBe(true);
    // 串行：每一步都等上一步落下才开始（改成并发写的话，App 被杀时可能 token 已落下、待清理记号还没有）
    expect(events).toEqual([AUTH_CLEAR_PENDING_KEY, 'session_token', 'user_id', 'username', INSTALL_MARKER_KEY,
      AUTH_CLEAR_PENDING_KEY].flatMap(key => [`start ${key}`, `done ${key}`]));
    const outcomes: (string | null)[] = [];
    for (const snap of snapshots) {
      Object.keys(local).forEach(k => delete local[k]);
      Object.keys(secure).forEach(k => delete secure[k]);
      Object.assign(local, snap.local);
      Object.assign(secure, snap.secure);
      outcomes.push(await coldStart());
    }
    // 还没写任何东西；写了待清理记号、三项凭证、安装标记（都还算没做完）；撤掉记号（做完）
    expect(outcomes).toEqual(['old-token|user_old|oldie', null, null, null, null, null, NEW_IDENTITY]);
  });

  it('没勾保持登录：这次用内存凭证，冷启动是访客（旧账号的凭证也删了）', async () => {
    await expect(persistSignIn(NEW, false)).resolves.toBe(false);
    expect(SecureStore.setItemAsync).not.toHaveBeenCalled();
    expect(secure).toEqual({});
    await expect(getSessionToken()).resolves.toBe('new-token');
    await expect(coldStart()).resolves.toBeNull();
  });

  const failures: [string, unknown, string][] = [
    ['待清理记号写不上（第一步）', AsyncStorage.setItem, AUTH_CLEAR_PENDING_KEY],
    ['token 写不进钥匙串', SecureStore.setItemAsync, 'session_token'],
    ['账号 ID 写不进钥匙串', SecureStore.setItemAsync, 'user_id'],
    ['用户名写不进钥匙串', SecureStore.setItemAsync, 'username'],
    ['安装标记写不上', AsyncStorage.setItem, INSTALL_MARKER_KEY],
    ['最后撤不掉待清理记号', AsyncStorage.removeItem, AUTH_CLEAR_PENDING_KEY],
  ];

  it.each(failures)('%s：告诉学习者没保持住，这次用内存凭证，冷启动是访客', async (_name, fn, key) => {
    failFor(fn, key);
    await expect(persistSignIn(NEW, true)).resolves.toBe(false);
    await expect(getSessionToken()).resolves.toBe('new-token');
    await expect(coldStart()).resolves.toBeNull();
  });

  it.each(failures.slice(1))('%s，而且凭证也删不掉：冷启动照样是访客（第一步记下的待清理记号还在）', async (_name, fn, key) => {
    failFor(fn, key);
    (SecureStore.deleteItemAsync as jest.Mock).mockImplementation(() => Promise.reject(new Error('keychain')));
    // 第一步写上记号之后，存储坏了：之后再写记号也一直失败（补救时重写记号也写不上，只能靠第一步那个）
    failAfterFirst(AsyncStorage.setItem, AUTH_CLEAR_PENDING_KEY);
    await expect(persistSignIn(NEW, true)).resolves.toBe(false);
    await expect(getSessionToken()).resolves.toBe('new-token');
    await expect(coldStart()).resolves.toBeNull();
  });
});
