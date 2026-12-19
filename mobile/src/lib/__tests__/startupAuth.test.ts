/* eslint-disable import/first -- jest.mock 必须在 import 之前 */
const local: Record<string, string> = {};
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
  getItemAsync: jest.fn(() => Promise.resolve('old-token')),
  setItemAsync: jest.fn(() => Promise.resolve()),
  deleteItemAsync: jest.fn(() => Promise.resolve()),
}));
jest.mock('../guestIdentity', () => ({
  storedGuestId: jest.fn(() => Promise.resolve(null)),
  probeStoredGuestId: jest.fn(() => Promise.resolve('absent')),
  isGuestId: (id: string | null | undefined) => typeof id === 'string' && id.startsWith('guest_'),
  keepNewGuestIdInMemoryThisRun: jest.fn(),
}));

import AsyncStorage from '@react-native-async-storage/async-storage';
import * as SecureStore from 'expo-secure-store';
import { getAuthHeaders, setActiveAuthUserId, setStoredTokenIgnored } from '../authHeaders';
import { keepNewGuestIdInMemoryThisRun, probeStoredGuestId, storedGuestId } from '../guestIdentity';
import { prepareStoredAuth } from '../startupAuth';
import { AUTH_CLEAR_PENDING_KEY, INSTALL_MARKER_KEY } from '../storage';

/** 让 mock 接下来连续失败 times 次（存储读写出错会重试 3 次，连续 3 次才算真读不出来） */
const failTimes = (fn: unknown, times: number, error = new Error('storage')) => {
  for (let i = 0; i < times; i += 1) (fn as jest.Mock).mockRejectedValueOnce(error);
};

describe('prepareStoredAuth', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    Object.keys(local).forEach(k => delete local[k]);
    setStoredTokenIgnored(false);
    (storedGuestId as jest.Mock).mockResolvedValue(null);
    (probeStoredGuestId as jest.Mock).mockResolvedValue('absent');
  });

  it('新装（没有安装标记也没有访客 ID）：删掉钥匙串里上次安装留下的凭证，按访客启动', async () => {
    await expect(prepareStoredAuth()).resolves.toBe('signed-out');
    expect(SecureStore.deleteItemAsync).toHaveBeenCalledTimes(3);
    expect(local[INSTALL_MARKER_KEY]).toBe('1');
    expect(local[AUTH_CLEAR_PENDING_KEY]).toBeUndefined();
  });

  it('新装但凭证删不掉：按访客启动，本次不用旧凭证，记下下次再删', async () => {
    (SecureStore.deleteItemAsync as jest.Mock).mockRejectedValue(new Error('keychain'));
    (storedGuestId as jest.Mock).mockResolvedValue('guest_new123');
    await expect(prepareStoredAuth()).resolves.toBe('signed-out');
    expect(local[INSTALL_MARKER_KEY]).toBe('1');
    expect(local[AUTH_CLEAR_PENDING_KEY]).toBe('1');
    await expect(getAuthHeaders()).resolves.toEqual({ 'X-Guest-Id': 'guest_new123' });
    (SecureStore.deleteItemAsync as jest.Mock).mockResolvedValue(undefined);
  });

  it('读安装标记出错：不当成新装、不删凭证，但这次也不用它（可能是重装留下的）', async () => {
    failTimes(AsyncStorage.getItem, 3);
    (storedGuestId as jest.Mock).mockResolvedValue('guest_tmp123');
    await expect(prepareStoredAuth()).resolves.toBe('signed-out');
    expect(SecureStore.deleteItemAsync).not.toHaveBeenCalled();
    await expect(getAuthHeaders()).resolves.toEqual({ 'X-Guest-Id': 'guest_tmp123' });
  });

  it('读访客 ID 出错：不当成新装，不删凭证，也不写标记（下次再判断），这次不用凭证', async () => {
    (probeStoredGuestId as jest.Mock).mockResolvedValue('unknown');
    (storedGuestId as jest.Mock).mockResolvedValue('guest_tmp456');
    await expect(prepareStoredAuth()).resolves.toBe('signed-out');
    expect(SecureStore.deleteItemAsync).not.toHaveBeenCalled();
    expect(local[INSTALL_MARKER_KEY]).toBeUndefined();
    await expect(getAuthHeaders()).resolves.toEqual({ 'X-Guest-Id': 'guest_tmp456' });
  });

  it('新装、凭证删不掉、待清理记号也写不上：不写安装标记，下次启动还当新装处理', async () => {
    (SecureStore.deleteItemAsync as jest.Mock).mockRejectedValue(new Error('keychain'));
    failTimes(AsyncStorage.setItem, 3, new Error('disk full'));
    await expect(prepareStoredAuth()).resolves.toBe('signed-out');
    expect(local[INSTALL_MARKER_KEY]).toBeUndefined();
    expect(local[AUTH_CLEAR_PENDING_KEY]).toBeUndefined();
    (SecureStore.deleteItemAsync as jest.Mock).mockResolvedValue(undefined);
  });

  it('读待清理记号出错：这次不用凭证，也不删', async () => {
    local[INSTALL_MARKER_KEY] = '1';
    (AsyncStorage.getItem as jest.Mock)
      .mockImplementationOnce((k: string) => Promise.resolve(k in local ? local[k] : null));
    failTimes(AsyncStorage.getItem, 3);
    (storedGuestId as jest.Mock).mockResolvedValue('guest_tmp789');
    await expect(prepareStoredAuth()).resolves.toBe('signed-out');
    expect(SecureStore.deleteItemAsync).not.toHaveBeenCalled();
    await expect(getAuthHeaders()).resolves.toEqual({ 'X-Guest-Id': 'guest_tmp789' });
  });

  it('平常运行时钥匙串读出错：请求失败，不改用访客身份发', async () => {
    failTimes(SecureStore.getItemAsync, 3, new Error('device locked'));
    (storedGuestId as jest.Mock).mockResolvedValue('guest_should_not_be_used');
    await expect(getAuthHeaders()).rejects.toThrow();
  });

  it('读安装标记偶发出错一次：重试读到，照常按新装处理（访客 ID 能落盘）', async () => {
    failTimes(AsyncStorage.getItem, 1);
    await expect(prepareStoredAuth()).resolves.toBe('signed-out');
    expect(keepNewGuestIdInMemoryThisRun).not.toHaveBeenCalled();
    expect(SecureStore.deleteItemAsync).toHaveBeenCalled();
    expect(local[INSTALL_MARKER_KEY]).toBe('1');
  });

  it('写安装标记偶发出错一次：重试写上，访客 ID 照常落盘', async () => {
    (AsyncStorage.setItem as jest.Mock)
      .mockImplementationOnce((k: string, v: string) => {
        local[k] = v;
        return Promise.resolve();
      })
      .mockRejectedValueOnce(new Error('busy'));
    await expect(prepareStoredAuth()).resolves.toBe('signed-out');
    expect(local[INSTALL_MARKER_KEY]).toBe('1');
    expect(keepNewGuestIdInMemoryThisRun).not.toHaveBeenCalled();
  });

  it('判断不清是不是新装（读标记出错、读访客 ID 出错）：这次的访客 ID 只放内存', async () => {
    failTimes(AsyncStorage.getItem, 3, new Error('io'));
    await expect(prepareStoredAuth()).resolves.toBe('signed-out');
    expect(keepNewGuestIdInMemoryThisRun).toHaveBeenCalledTimes(1);
    (probeStoredGuestId as jest.Mock).mockResolvedValue('unknown');
    await expect(prepareStoredAuth()).resolves.toBe('signed-out');
    expect(keepNewGuestIdInMemoryThisRun).toHaveBeenCalledTimes(2);
  });

  it('新装处理完（凭证删掉、安装标记写上）：访客 ID 照常保存', async () => {
    await expect(prepareStoredAuth()).resolves.toBe('signed-out');
    expect(local[INSTALL_MARKER_KEY]).toBe('1');
    expect(keepNewGuestIdInMemoryThisRun).not.toHaveBeenCalled();
  });

  it('当前是登录账号、钥匙串却读出空值（安卓密钥失效）：请求失败，不改用访客身份发', async () => {
    setActiveAuthUserId('acct_123');
    (SecureStore.getItemAsync as jest.Mock).mockResolvedValueOnce(null);
    (storedGuestId as jest.Mock).mockResolvedValue('guest_should_not_be_used');
    await expect(getAuthHeaders()).rejects.toThrow();
    setActiveAuthUserId(null);
  });

  it('老版本升级（有访客 ID、没有安装标记）：不删凭证，只补标记', async () => {
    (probeStoredGuestId as jest.Mock).mockResolvedValue('present');
    await expect(prepareStoredAuth()).resolves.toBe('ok');
    expect(SecureStore.deleteItemAsync).not.toHaveBeenCalled();
    expect(local[INSTALL_MARKER_KEY]).toBe('1');
  });

  it('平常启动（有安装标记）：什么都不删', async () => {
    local[INSTALL_MARKER_KEY] = '1';
    await expect(prepareStoredAuth()).resolves.toBe('ok');
    expect(SecureStore.deleteItemAsync).not.toHaveBeenCalled();
  });

  it('上次退出没删掉凭证：这次删掉并撤记号，按访客启动', async () => {
    local[INSTALL_MARKER_KEY] = '1';
    local[AUTH_CLEAR_PENDING_KEY] = '1';
    await expect(prepareStoredAuth()).resolves.toBe('signed-out');
    expect(SecureStore.deleteItemAsync).toHaveBeenCalledTimes(3);
    expect(local[AUTH_CLEAR_PENDING_KEY]).toBeUndefined();
  });

  it('还是删不掉：留着记号，本次请求不用旧凭证', async () => {
    local[INSTALL_MARKER_KEY] = '1';
    local[AUTH_CLEAR_PENDING_KEY] = '1';
    (SecureStore.deleteItemAsync as jest.Mock).mockRejectedValue(new Error('keychain'));
    (storedGuestId as jest.Mock).mockResolvedValue('guest_abc123');
    await expect(prepareStoredAuth()).resolves.toBe('signed-out');
    expect(local[AUTH_CLEAR_PENDING_KEY]).toBe('1');
    await expect(getAuthHeaders()).resolves.toEqual({ 'X-Guest-Id': 'guest_abc123' });
    (SecureStore.deleteItemAsync as jest.Mock).mockResolvedValue(undefined);
  });
});
