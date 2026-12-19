/* eslint-disable import/first, @typescript-eslint/no-require-imports -- jest.mock 必须在 import 之前；冷启动要在 isolateModules 里重新 require 模块 */
jest.mock('expo-crypto', () => {
  // 每次生成的不一样：轮换前后的 ID 相同的话，「请求头还用旧的」之类的断言会白白通过
  let seed = 0;
  return {
    getRandomValues: (arr: Uint8Array) => {
      seed += 1;
      for (let i = 0; i < arr.length; i += 1) arr[i] = (i * 7 + seed) % 256;
      return arr;
    },
  };
});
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

import AsyncStorage from '@react-native-async-storage/async-storage';
import { isGuestId, guestDisplayName, ensureGuestId, storedGuestId } from '../guestIdentity';

describe('isGuestId', () => {
  it('接受合法格式', () => {
    expect(isGuestId('guest_abcdefghij123456')).toBe(true);
    expect(isGuestId(`guest_${'a'.repeat(16)}`)).toBe(true);
  });

  it('拒绝非法格式', () => {
    expect(isGuestId('guest_')).toBe(false);
    expect(isGuestId('abc123')).toBe(false);
    expect(isGuestId(null)).toBe(false);
    expect(isGuestId(undefined)).toBe(false);
    expect(isGuestId('guest_ab!')).toBe(false);
  });
});

describe('guestDisplayName', () => {
  it('格式正确且由 ID 稳定推出', () => {
    const name = guestDisplayName('guest_abc123');
    expect(name).toMatch(/^Learner \d{4}$/);
    expect(guestDisplayName('guest_abc123')).toBe(name);
  });
});

describe('ensureGuestId', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('无存储时生成并持久化（格式 guest_ + 20 位字母数字）', async () => {
    (AsyncStorage.getItem as jest.Mock).mockResolvedValue(null);
    const id = await ensureGuestId();
    expect(isGuestId(id)).toBe(true);
    expect(id).toMatch(/^guest_[A-Za-z0-9]{20}$/);
    expect(AsyncStorage.setItem).toHaveBeenCalledWith('learningSystem.guestId', id);
  });

  it('已有合法 ID 时不重新生成', async () => {
    (AsyncStorage.getItem as jest.Mock).mockResolvedValue('guest_existingabcdefgh');
    const id = await ensureGuestId();
    expect(id).toBe('guest_existingabcdefgh');
    expect(AsyncStorage.setItem).not.toHaveBeenCalled();
  });

  it('存储读不出来时不覆盖原 ID，请求头仍能拿到同一个临时 ID', async () => {
    (AsyncStorage.getItem as jest.Mock).mockRejectedValue(new Error('storage unavailable'));
    const id = await ensureGuestId();
    expect(isGuestId(id)).toBe(true);
    expect(AsyncStorage.setItem).not.toHaveBeenCalled();
    // authHeaders 经 storedGuestId 取 ID：存储照样读不出来，要退回同一个临时 ID，而不是 null
    expect(await storedGuestId()).toBe(id);
    // 同一次启动里再要一次，还是它
    expect(await ensureGuestId()).toBe(id);
  });

  it('这次用的是临时 ID：存储恢复后请求头仍用它，不换回存储里的原 ID（和界面、请求体一致）', async () => {
    // 新加载一份模块：本次运行还没定下过访客 ID
    let fresh!: typeof import('../guestIdentity');
    jest.isolateModules(() => {
      fresh = require('../guestIdentity');
    });
    (AsyncStorage.getItem as jest.Mock).mockRejectedValue(new Error('storage unavailable'));
    const temp = await fresh.ensureGuestId();
    expect(temp).not.toBe('guest_existingabcdefgh');
    (AsyncStorage.getItem as jest.Mock).mockResolvedValue('guest_existingabcdefgh');
    expect(await fresh.storedGuestId()).toBe(temp);
  });

  it('临时 ID：能认出来；轮换时不动存储里原来的访客，延后生效时请求头还用旧的', async () => {
    let fresh!: typeof import('../guestIdentity');
    jest.isolateModules(() => {
      fresh = require('../guestIdentity');
    });
    (AsyncStorage.getItem as jest.Mock).mockRejectedValue(new Error('storage unavailable'));
    const temp = await fresh.ensureGuestId();
    expect(fresh.isTemporaryGuestId(temp)).toBe(true);
    (AsyncStorage.getItem as jest.Mock).mockResolvedValue('guest_existingabcdefgh');
    (AsyncStorage.removeItem as jest.Mock).mockClear();
    (AsyncStorage.setItem as jest.Mock).mockClear();
    const next = await fresh.resetGuestId({ commit: false });
    expect(next).not.toBe(temp);
    expect(AsyncStorage.removeItem).not.toHaveBeenCalled();
    expect(AsyncStorage.setItem).not.toHaveBeenCalled();
    expect(await fresh.storedGuestId()).toBe(temp);
    await fresh.commitGuestId(next);
    expect(await fresh.storedGuestId()).toBe(next);
    expect(AsyncStorage.setItem).not.toHaveBeenCalled();
  });

  it('安装状态没确定、存储里本来就有访客：轮换照常写进存储（重启后不回到已并进账号的旧 ID）', async () => {
    let fresh!: typeof import('../guestIdentity');
    jest.isolateModules(() => {
      fresh = require('../guestIdentity');
    });
    fresh.keepNewGuestIdInMemoryThisRun();
    (AsyncStorage.getItem as jest.Mock).mockResolvedValue('guest_existingabcdefgh');
    expect(await fresh.ensureGuestId()).toBe('guest_existingabcdefgh');
    (AsyncStorage.setItem as jest.Mock).mockClear();
    const next = await fresh.resetGuestId({ commit: false });
    await expect(fresh.commitGuestId(next, { requirePersisted: true })).resolves.toBe(true);
    expect(AsyncStorage.setItem).toHaveBeenCalledWith('learningSystem.guestId', next);
  });

  it('安装状态没确定、存储里没有访客：新 ID 只放内存，不写存储', async () => {
    let fresh!: typeof import('../guestIdentity');
    jest.isolateModules(() => {
      fresh = require('../guestIdentity');
    });
    fresh.keepNewGuestIdInMemoryThisRun();
    (AsyncStorage.getItem as jest.Mock).mockResolvedValue(null);
    const id = await fresh.ensureGuestId();
    expect(fresh.isTemporaryGuestId(id)).toBe(false);
    (AsyncStorage.setItem as jest.Mock).mockClear();
    const next = await fresh.resetGuestId({ commit: false });
    await expect(fresh.commitGuestId(next, { requirePersisted: true })).resolves.toBe(true);
    expect(AsyncStorage.setItem).not.toHaveBeenCalled();
    expect(await fresh.storedGuestId()).toBe(next);
  });

  it('临时 ID 之后存储恢复、读到确实没有原访客：不再按临时 ID 拦注册', async () => {
    let fresh!: typeof import('../guestIdentity');
    jest.isolateModules(() => {
      fresh = require('../guestIdentity');
    });
    fresh.keepNewGuestIdInMemoryThisRun();
    (AsyncStorage.getItem as jest.Mock).mockRejectedValue(new Error('storage unavailable'));
    const temp = await fresh.ensureGuestId();
    expect(fresh.isTemporaryGuestId(temp)).toBe(true);
    (AsyncStorage.getItem as jest.Mock).mockResolvedValue(null);
    expect(await fresh.ensureGuestId()).toBe(temp);
    expect(fresh.isTemporaryGuestId(temp)).toBe(false);
  });

  it('正常读出的 ID 不是临时的', async () => {
    let fresh!: typeof import('../guestIdentity');
    jest.isolateModules(() => {
      fresh = require('../guestIdentity');
    });
    (AsyncStorage.getItem as jest.Mock).mockResolvedValue('guest_existingabcdefgh');
    const id = await fresh.ensureGuestId();
    expect(fresh.isTemporaryGuestId(id)).toBe(false);
  });

  it('轮换时新 ID 写不进存储：要求写好的不换（这次和重启后都还是原来的）', async () => {
    let fresh!: typeof import('../guestIdentity');
    jest.isolateModules(() => {
      fresh = require('../guestIdentity');
    });
    (AsyncStorage.getItem as jest.Mock).mockResolvedValue('guest_existingabcdefgh');
    await fresh.ensureGuestId();
    const next = await fresh.resetGuestId({ commit: false });
    for (let i = 0; i < 3; i += 1) (AsyncStorage.setItem as jest.Mock).mockRejectedValueOnce(new Error('disk full'));
    await expect(fresh.commitGuestId(next, { requirePersisted: true })).resolves.toBe(false);
    expect(await fresh.storedGuestId()).toBe('guest_existingabcdefgh');
    await expect(fresh.commitGuestId(next, { requirePersisted: true })).resolves.toBe(true);
    expect(await fresh.storedGuestId()).toBe(next);
  });

  it('首次写访客 ID 连续出错：不算临时 ID（能注册），回前台补存同一个，之后读不到时也接着用它', async () => {
    let fresh!: typeof import('../guestIdentity');
    jest.isolateModules(() => {
      fresh = require('../guestIdentity');
    });
    (AsyncStorage.getItem as jest.Mock).mockResolvedValue(null);
    (AsyncStorage.setItem as jest.Mock).mockClear();
    for (let i = 0; i < 3; i += 1) (AsyncStorage.setItem as jest.Mock).mockRejectedValueOnce(new Error('disk full'));
    const id = await fresh.ensureGuestId();
    expect(fresh.isTemporaryGuestId(id)).toBe(false);
    expect(AsyncStorage.setItem).toHaveBeenCalledTimes(3);
    // 存储还是空的（还是写不进去）：再要一次不换新的
    for (let i = 0; i < 3; i += 1) (AsyncStorage.setItem as jest.Mock).mockRejectedValueOnce(new Error('disk full'));
    expect(await fresh.ensureGuestId()).toBe(id);
    (AsyncStorage.setItem as jest.Mock).mockClear();
    await fresh.persistUnsavedGuestId();
    expect(AsyncStorage.setItem).toHaveBeenCalledWith('learningSystem.guestId', id);
    // 存上以后不再重复写
    (AsyncStorage.setItem as jest.Mock).mockClear();
    await fresh.persistUnsavedGuestId();
    expect(AsyncStorage.setItem).not.toHaveBeenCalled();
  });

  it('首次写访客 ID 连续出错、之后一直不切前后台：隔一会儿自动补存上，存上后不再试', async () => {
    jest.useFakeTimers();
    try {
      let fresh!: typeof import('../guestIdentity');
      jest.isolateModules(() => {
        fresh = require('../guestIdentity');
      });
      (AsyncStorage.getItem as jest.Mock).mockResolvedValue(null);
      (AsyncStorage.setItem as jest.Mock).mockClear();
      for (let i = 0; i < 3; i += 1) (AsyncStorage.setItem as jest.Mock).mockRejectedValueOnce(new Error('disk full'));
      const pending = fresh.ensureGuestId();
      await jest.advanceTimersByTimeAsync(300);
      const id = await pending;
      expect(AsyncStorage.setItem).toHaveBeenCalledTimes(3);
      (AsyncStorage.setItem as jest.Mock).mockClear();
      await jest.advanceTimersByTimeAsync(1_000);
      expect(AsyncStorage.setItem).toHaveBeenCalledWith('learningSystem.guestId', id);
      (AsyncStorage.setItem as jest.Mock).mockClear();
      await jest.advanceTimersByTimeAsync(600_000);
      expect(AsyncStorage.setItem).not.toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });

  it('存储里本来没有访客 ID（首次写入也没写上）：注册后轮换写不进也换成新的，之后补存的是新的', async () => {
    let fresh!: typeof import('../guestIdentity');
    jest.isolateModules(() => {
      fresh = require('../guestIdentity');
    });
    (AsyncStorage.getItem as jest.Mock).mockResolvedValue(null);
    for (let i = 0; i < 3; i += 1) (AsyncStorage.setItem as jest.Mock).mockRejectedValueOnce(new Error('disk full'));
    const merged = await fresh.ensureGuestId();
    const next = await fresh.resetGuestId({ commit: false });
    for (let i = 0; i < 3; i += 1) (AsyncStorage.setItem as jest.Mock).mockRejectedValueOnce(new Error('disk full'));
    await expect(fresh.commitGuestId(next, { requirePersisted: true })).resolves.toBe(true);
    expect(await fresh.storedGuestId()).toBe(next);
    (AsyncStorage.setItem as jest.Mock).mockClear();
    await fresh.persistUnsavedGuestId();
    expect(AsyncStorage.setItem).toHaveBeenCalledWith('learningSystem.guestId', next);
    expect(AsyncStorage.setItem).not.toHaveBeenCalledWith('learningSystem.guestId', merged);
  });

  it('首次写访客 ID 偶发出错一次：重试写上', async () => {
    let fresh!: typeof import('../guestIdentity');
    jest.isolateModules(() => {
      fresh = require('../guestIdentity');
    });
    (AsyncStorage.getItem as jest.Mock).mockResolvedValue(null);
    (AsyncStorage.setItem as jest.Mock).mockClear();
    (AsyncStorage.setItem as jest.Mock).mockRejectedValueOnce(new Error('busy'));
    const id = await fresh.ensureGuestId();
    expect(AsyncStorage.setItem).toHaveBeenLastCalledWith('learningSystem.guestId', id);
    (AsyncStorage.setItem as jest.Mock).mockClear();
    await fresh.persistUnsavedGuestId();
    expect(AsyncStorage.setItem).not.toHaveBeenCalled();
  });

  it('补存旧 ID 和轮换写新 ID 同时进行：存储里最后是新的', async () => {
    let fresh!: typeof import('../guestIdentity');
    jest.isolateModules(() => {
      fresh = require('../guestIdentity');
    });
    const disk: Record<string, string> = {};
    (AsyncStorage.getItem as jest.Mock).mockResolvedValue(null);
    for (let i = 0; i < 3; i += 1) (AsyncStorage.setItem as jest.Mock).mockRejectedValueOnce(new Error('disk full'));
    const old = await fresh.ensureGuestId();
    // 之后写得进去，但很慢：先发起的补存要是后完成，就会把新 ID 盖掉
    (AsyncStorage.setItem as jest.Mock).mockImplementation(
      (k: string, v: string) => new Promise<void>(resolve => setTimeout(() => {
        disk[k] = v;
        resolve();
      }, v === old ? 30 : 5))
    );
    const next = await fresh.resetGuestId({ commit: false });
    await Promise.all([fresh.persistUnsavedGuestId(), fresh.commitGuestId(next, { requirePersisted: true })]);
    expect(disk['learningSystem.guestId']).toBe(next);
    expect(await fresh.storedGuestId()).toBe(next);
    (AsyncStorage.setItem as jest.Mock).mockImplementation(() => Promise.resolve());
  });

  it('读访客 ID 偶发失败一次：重试读到原来的，不用临时 ID', async () => {
    let fresh!: typeof import('../guestIdentity');
    jest.isolateModules(() => {
      fresh = require('../guestIdentity');
    });
    (AsyncStorage.getItem as jest.Mock).mockReset();
    (AsyncStorage.getItem as jest.Mock)
      .mockRejectedValueOnce(new Error('busy'))
      .mockResolvedValue('guest_existingabcdefgh');
    const id = await fresh.ensureGuestId();
    expect(id).toBe('guest_existingabcdefgh');
    expect(fresh.isTemporaryGuestId(id)).toBe(false);
  });
});
