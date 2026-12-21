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
import { getActiveAuthUserId, getSessionToken, setActiveAuthUserId, setInMemorySession, setStoredTokenIgnored } from '../authHeaders';
import { commitSignIn, persistSignIn, saveSignIn } from '../signInPersistence';
import { prepareStoredAuth } from '../startupAuth';
import { AUTH_CLEAR_PENDING_KEY, INSTALL_MARKER_KEY, KEYCHAIN_STEP_TIMEOUT_MS, LOCAL_STEP_TIMEOUT_MS } from '../storage';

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

  it('钥匙串卡住、写 token 一直不返回：过了时限按没保存住，这次用内存凭证，后面不再碰钥匙串；迟到写上了冷启动也是访客', async () => {
    jest.useFakeTimers();
    try {
      let release!: () => void;
      const real = originals.get(SecureStore.setItemAsync)!;
      (SecureStore.setItemAsync as jest.Mock).mockImplementationOnce((k: string, v: string) => new Promise<void>(resolve => {
        release = () => {
          real(k as never, v as never);
          resolve();
        };
      }));
      const result = persistSignIn(NEW, true);
      await jest.advanceTimersByTimeAsync(KEYCHAIN_STEP_TIMEOUT_MS);
      await expect(result).resolves.toBe(false);
      expect(SecureStore.setItemAsync).toHaveBeenCalledTimes(1);
      expect(SecureStore.deleteItemAsync).not.toHaveBeenCalled();
      await expect(getSessionToken()).resolves.toBe('new-token');
      expect(local[AUTH_CLEAR_PENDING_KEY]).toBe('1');
      // 钥匙串恢复，卡住的那次写入迟到写上了：不接着写后面几项，也不撤待清理记号
      release();
      await jest.advanceTimersByTimeAsync(1000);
      expect(SecureStore.setItemAsync).toHaveBeenCalledTimes(1);
      expect(local[AUTH_CLEAR_PENDING_KEY]).toBe('1');
      // 本次不读钥匙串（迟到写上的、原来的都不读）
      setInMemorySession(null, null);
      await expect(getSessionToken()).resolves.toBeNull();
    } finally {
      jest.useRealTimers();
    }
    await expect(coldStart()).resolves.toBeNull();
  });

  it('本机存储卡住、写待清理记号一直不返回：过了时限按没保存住，这次用内存凭证；后面的登录排得上、做得完；迟到写上了冷启动也是访客', async () => {
    jest.useFakeTimers();
    try {
      let release!: () => void;
      const real = originals.get(AsyncStorage.setItem)!;
      (AsyncStorage.setItem as jest.Mock).mockImplementationOnce((k: string, v: string) => new Promise<void>(resolve => {
        release = () => {
          real(k as never, v as never);
          resolve();
        };
      }));
      const first = commitSignIn(NEW, true, () => undefined);
      await jest.advanceTimersByTimeAsync(LOCAL_STEP_TIMEOUT_MS);
      await expect(first).resolves.toEqual({ saved: false, superseded: false, uncertain: false });
      await expect(getSessionToken()).resolves.toBe('new-token');
      // 没往钥匙串里写新凭证（第一步就没做成）；旧凭证删掉了
      expect(SecureStore.setItemAsync).not.toHaveBeenCalled();
      expect(secure.session_token).toBeUndefined();
      // 身份队列放开了：后面的登录照常做完
      const next = commitSignIn({ ...NEW, session_token: 'next-token' }, false, () => undefined);
      await jest.advanceTimersByTimeAsync(LOCAL_STEP_TIMEOUT_MS);
      await expect(next).resolves.toEqual({ saved: false, superseded: false, uncertain: false });
      await expect(getSessionToken()).resolves.toBe('next-token');
      // 卡住的那次迟到写上了
      release();
      await jest.advanceTimersByTimeAsync(1000);
      expect((AsyncStorage.setItem as jest.Mock).mock.calls.filter(([k]) => k === AUTH_CLEAR_PENDING_KEY)).toHaveLength(1);
    } finally {
      jest.useRealTimers();
    }
    await expect(coldStart()).resolves.toBeNull();
  });

  it('本机存储在凭证写好之后卡住（写安装标记一直不返回）：过了时限按没保存住，删掉刚写的凭证，这次用内存凭证', async () => {
    jest.useFakeTimers();
    try {
      delete local[INSTALL_MARKER_KEY];
      const real = originals.get(AsyncStorage.setItem)!;
      (AsyncStorage.setItem as jest.Mock).mockImplementation((k: string, v: string) =>
        k === INSTALL_MARKER_KEY ? new Promise<void>(() => undefined) : real(k as never, v as never));
      const result = persistSignIn(NEW, true);
      await jest.advanceTimersByTimeAsync(LOCAL_STEP_TIMEOUT_MS);
      await expect(result).resolves.toBe(false);
      await expect(getSessionToken()).resolves.toBe('new-token');
      expect(secure.session_token).toBeUndefined();
      expect(local[AUTH_CLEAR_PENDING_KEY]).toBe('1');
    } finally {
      jest.useRealTimers();
    }
  });

  it('凭证都写好、最后撤待清理记号卡住，钥匙串也删不掉，撤记号迟到完成：补写的记号排在它后面，冷启动是访客（和提示一致）', async () => {
    jest.useFakeTimers();
    try {
      // 本机存储按调用先后执行（同原生两端）：后面的调用等前面的做完
      let chain: Promise<unknown> = Promise.resolve();
      const serial = <T,>(op: () => Promise<T>): Promise<T> => {
        const run = chain.then(op);
        chain = run.catch(() => undefined);
        return run;
      };
      const realSet = originals.get(AsyncStorage.setItem)!;
      const realRemove = originals.get(AsyncStorage.removeItem)!;
      let releaseRemove!: () => void;
      const removeGate = new Promise<void>(resolve => {
        releaseRemove = resolve;
      });
      (AsyncStorage.setItem as jest.Mock).mockImplementation((k: string, v: string) =>
        serial(() => realSet(k as never, v as never) as Promise<void>));
      (AsyncStorage.removeItem as jest.Mock).mockImplementation((k: string) => serial(async () => {
        if (k === AUTH_CLEAR_PENDING_KEY) await removeGate;
        return realRemove(k as never) as Promise<void>;
      }));
      (SecureStore.deleteItemAsync as jest.Mock).mockImplementation(() => Promise.reject(new Error('keychain')));
      const result = saveSignIn(NEW, true);
      await jest.advanceTimersByTimeAsync(LOCAL_STEP_TIMEOUT_MS);
      // 撤记号撤没撤掉说不准、补写的也还没写上：不承诺下次要重新登录
      await expect(result).resolves.toEqual({ saved: false, uncertain: true });
      await expect(getSessionToken()).resolves.toBe('new-token');
      // 钥匙串里新凭证还在（删不掉）
      expect(secure.session_token).toBe('new-token');
      // 卡住的撤记号迟到完成，补写的记号排在它后面
      releaseRemove();
      await jest.advanceTimersByTimeAsync(1_000);
      expect(local[AUTH_CLEAR_PENDING_KEY]).toBe('1');
    } finally {
      jest.useRealTimers();
    }
    await expect(coldStart()).resolves.toBeNull();
  });

  it('写 token 过了时限以后那次写入迟到失败：不再重试（不往卡住的钥匙串里再排写入）', async () => {
    jest.useFakeTimers();
    try {
      let fail!: () => void;
      (SecureStore.setItemAsync as jest.Mock).mockImplementationOnce(() => new Promise<void>((_, reject) => {
        fail = () => reject(new Error('keychain'));
      }));
      const result = persistSignIn(NEW, true);
      await jest.advanceTimersByTimeAsync(KEYCHAIN_STEP_TIMEOUT_MS);
      await expect(result).resolves.toBe(false);
      fail();
      await jest.advanceTimersByTimeAsync(1_000);
      expect(SecureStore.setItemAsync).toHaveBeenCalledTimes(1);
      expect(local[AUTH_CLEAR_PENDING_KEY]).toBe('1');
    } finally {
      jest.useRealTimers();
    }
  });

  it('没勾保持登录、删旧凭证一直不返回：过了时限这次用内存凭证、不读钥匙串里的旧凭证，记下待清理', async () => {
    jest.useFakeTimers();
    try {
      (SecureStore.deleteItemAsync as jest.Mock).mockImplementationOnce(() => new Promise<void>(() => undefined));
      const result = persistSignIn(NEW, false);
      await jest.advanceTimersByTimeAsync(KEYCHAIN_STEP_TIMEOUT_MS);
      await expect(result).resolves.toBe(false);
      expect(SecureStore.deleteItemAsync).toHaveBeenCalledTimes(1);
      expect(local[AUTH_CLEAR_PENDING_KEY]).toBe('1');
      await expect(getSessionToken()).resolves.toBe('new-token');
      setInMemorySession(null, null);
      await expect(getSessionToken()).resolves.toBeNull();
    } finally {
      jest.useRealTimers();
    }
    await expect(coldStart()).resolves.toBeNull();
  });

  it('两个登录页先后提交成功，前一次卡在钥匙串上过了时限、之后钥匙串恢复：排队做完，最后生效的都是后一次', async () => {
    const B = { session_token: 'b-token', user_id: 'user_b', username: 'bee' };
    jest.useFakeTimers();
    try {
      // 原生那边按调用先后执行（见 patches/expo-secure-store）：钥匙串卡住时第一个操作不返回，后面的都排着
      let recover!: () => void;
      let queue: Promise<unknown> = new Promise<void>(resolve => { recover = resolve; });
      for (const fn of [SecureStore.getItemAsync, SecureStore.setItemAsync, SecureStore.deleteItemAsync]) {
        const real = originals.get(fn)!;
        (fn as jest.Mock).mockImplementation((...args: never[]) => {
          const op = queue.then(() => real(...args));
          queue = op.catch(() => undefined);
          return op;
        });
      }
      const first = commitSignIn(NEW, true, () => setActiveAuthUserId(NEW.user_id));
      await jest.advanceTimersByTimeAsync(4_000);
      const second = commitSignIn(B, true, () => setActiveAuthUserId(B.user_id));
      // 第 8 秒前一次过了时限（只用内存凭证）；第 9 秒钥匙串恢复，排着的写入按先后做完
      await jest.advanceTimersByTimeAsync(5_000);
      // 前一次做完时后一次已经排着：页面上不再提示、跳转
      await expect(first).resolves.toEqual({ saved: false, superseded: true, uncertain: false });
      recover();
      await jest.advanceTimersByTimeAsync(1_000);
      await expect(second).resolves.toEqual({ saved: true, superseded: false, uncertain: false });
      expect(getActiveAuthUserId()).toBe('user_b');
      await expect(getSessionToken()).resolves.toBe('b-token');
      expect(secure).toEqual({ session_token: 'b-token', user_id: 'user_b', username: 'bee' });
      expect(local[AUTH_CLEAR_PENDING_KEY]).toBeUndefined();
    } finally {
      jest.useRealTimers();
      setActiveAuthUserId(null);
    }
    await expect(coldStart()).resolves.toBe('b-token|user_b|bee');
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
    // 第一步写上的记号确知还在（撤记号是明确失败，不是过了时限）：下次打开一定先删，说得准
    await expect(saveSignIn(NEW, true)).resolves.toEqual({ saved: false, uncertain: false });
    await expect(getSessionToken()).resolves.toBe('new-token');
    await expect(coldStart()).resolves.toBeNull();
  });

  it('换账号登录时第一步写待清理记号卡住、旧账号的凭证又删不掉：说不准下次打开是什么状态（补写的记号要是一直没写上，冷启动是旧账号）', async () => {
    jest.useFakeTimers();
    let result!: Awaited<ReturnType<typeof saveSignIn>>;
    try {
      (AsyncStorage.setItem as jest.Mock).mockImplementation(() => new Promise<void>(() => undefined));
      (SecureStore.deleteItemAsync as jest.Mock).mockImplementation(() => Promise.reject(new Error('keychain')));
      const saving = saveSignIn(NEW, true);
      await jest.advanceTimersByTimeAsync(LOCAL_STEP_TIMEOUT_MS);
      result = await saving;
      await expect(getSessionToken()).resolves.toBe('new-token');
    } finally {
      jest.useRealTimers();
    }
    expect(result).toEqual({ saved: false, uncertain: true });
    // App 在记号写上之前被关掉：下次打开读到的是旧账号（所以要提示学习者）
    await expect(coldStart()).resolves.toBe('old-token|user_old|oldie');
  });

  it('没勾保持登录、旧凭证删不掉：待清理记号写上了说得准（冷启动是访客），写不上就说不准', async () => {
    (SecureStore.deleteItemAsync as jest.Mock).mockImplementation(() => Promise.reject(new Error('keychain')));
    await expect(saveSignIn(NEW, false)).resolves.toEqual({ saved: false, uncertain: false });
    await expect(coldStart()).resolves.toBeNull();
    (SecureStore.deleteItemAsync as jest.Mock).mockImplementation(() => Promise.reject(new Error('keychain')));
    delete local[AUTH_CLEAR_PENDING_KEY];
    Object.assign(secure, { session_token: 'old-token', user_id: 'user_old', username: 'oldie' });
    failFor(AsyncStorage.setItem, AUTH_CLEAR_PENDING_KEY);
    await expect(saveSignIn(NEW, false)).resolves.toEqual({ saved: false, uncertain: true });
  });

  it('第一步写记号过了时限、在删旧凭证期间迟到写上，旧凭证又删不掉：记号确知还在，说得准（冷启动是访客）', async () => {
    jest.useFakeTimers();
    let result!: Awaited<ReturnType<typeof saveSignIn>>;
    try {
      const realSet = originals.get(AsyncStorage.setItem)!;
      (AsyncStorage.setItem as jest.Mock).mockImplementationOnce((k: string, v: string) => new Promise<void>(resolve => {
        setTimeout(() => {
          realSet(k as never, v as never);
          resolve();
        }, LOCAL_STEP_TIMEOUT_MS + 1_000);
      }));
      (SecureStore.deleteItemAsync as jest.Mock).mockImplementation(() => new Promise<void>((_, reject) => {
        setTimeout(() => reject(new Error('keychain')), 2_000);
      }));
      const saving = saveSignIn(NEW, true);
      await jest.advanceTimersByTimeAsync(LOCAL_STEP_TIMEOUT_MS + 7_000);
      result = await saving;
    } finally {
      jest.useRealTimers();
    }
    expect(result).toEqual({ saved: false, uncertain: false });
    await expect(coldStart()).resolves.toBeNull();
  });

  it('没勾保持登录、旧凭证只删掉了 token 和账号 ID（用户名删不掉），记号也写不上：恢复不了登录，说得准', async () => {
    failFor(SecureStore.deleteItemAsync, 'username');
    failFor(AsyncStorage.setItem, AUTH_CLEAR_PENDING_KEY);
    await expect(saveSignIn(NEW, false)).resolves.toEqual({ saved: false, uncertain: false });
    expect(secure).toEqual({ username: 'oldie' });
    await expect(coldStart()).resolves.toBeNull();
  });
});
