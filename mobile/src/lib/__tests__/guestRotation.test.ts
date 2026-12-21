/* eslint-disable import/first -- jest.mock 必须在 import 之前 */
// 注册后换新访客 ID（rotateGuestAfterSignUp）和登录（commitSignIn）排同一个身份队列：
// 两个注册页、注册和登录交错时，生效身份、界面身份、请求头始终对得上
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
// 访客 ID：存储里（也是请求头用的）是 mockCurrentGuest；写新 ID 要等测试放行（模拟存储慢）
let mockCurrentGuest = 'guest_G';
let mockFresh = 0;
const mockCommitGates: (() => void)[] = [];
jest.mock('../guestIdentity', () => ({
  storedGuestId: jest.fn(() => Promise.resolve(mockCurrentGuest)),
  isGuestId: (id: string | null | undefined) => typeof id === 'string' && id.startsWith('guest_'),
  allowGuestIdPersistenceNow: jest.fn(),
  resetGuestId: jest.fn(() => {
    mockFresh += 1;
    return Promise.resolve(`guest_new${mockFresh}`);
  }),
  commitGuestId: jest.fn((id: string) => new Promise<boolean>(resolve => {
    mockCommitGates.push(() => {
      mockCurrentGuest = id;
      resolve(true);
    });
  })),
}));

import {
  beginAuthTransition,
  getActiveAuthUserId,
  getAuthEpoch,
  getAuthHeaders,
  isAuthTransitioning,
  setActiveAuthUserId,
  setInMemorySession,
  setStoredTokenIgnored,
} from '../authHeaders';
import { commitGuestId } from '../guestIdentity';
import { commitSignIn, rotateGuestAfterSignUp, signUpIdentity, startSignInAttempt, waitForSignIns } from '../signInPersistence';

const flush = () => new Promise(resolve => setTimeout(resolve, 0));

/** 按先后放行写访客 ID，直到给的几件事都做完 */
const settleAll = async <T extends unknown[]>(...tasks: { [K in keyof T]: Promise<T[K]> }): Promise<T> => {
  let done = false;
  const all = (Promise.all(tasks) as Promise<T>).finally(() => {
    done = true;
  });
  while (!done) {
    await flush();
    mockCommitGates.shift()?.();
  }
  return all;
};

/** 界面身份（React）：rotate、登录的 publish 提交的 */
let uiUserId: string | null = null;
const rotate = (clearOldGuest = jest.fn(() => Promise.resolve())) =>
  rotateGuestAfterSignUp('guest_G', {
    stillWanted: () => true,
    clearOldGuest,
    publish: id => {
      uiUserId = id;
    },
  });
const signIn = (user: string, attempt?: number) =>
  commitSignIn({ session_token: `${user}-token`, user_id: user, username: user }, false, () => {
    setActiveAuthUserId(user);
    uiUserId = user;
  }, attempt);

/** 生效身份、界面身份、请求头三者一致 */
const expectConsistent = async (expected: string) => {
  expect(getActiveAuthUserId()).toBe(expected);
  expect(uiUserId).toBe(expected);
  const headers = await getAuthHeaders();
  if (expected.startsWith('guest_')) expect(headers).toEqual({ 'X-Guest-Id': expected });
  else expect(headers).toEqual({ 'X-Session-Token': `${expected}-token` });
};

beforeEach(() => {
  for (const k of Object.keys(local)) delete local[k];
  for (const k of Object.keys(secure)) delete secure[k];
  mockCurrentGuest = 'guest_G';
  mockCommitGates.length = 0;
  (commitGuestId as jest.Mock).mockClear();
  setInMemorySession(null, null);
  setStoredTokenIgnored(false);
  setActiveAuthUserId('guest_G');
  uiUserId = 'guest_G';
});

describe('注册后换新访客 ID 和登录排同一个队列', () => {
  it('两个注册页先后注册成功、轮换重叠：只换一次，生效身份、界面、请求头是同一个新访客', async () => {
    const a = rotate();
    const b = rotate();
    const [rotatedA, rotatedB] = await settleAll(a, b);
    expect(rotatedA).toBe(true);
    // 轮到后一个时已经不是提交注册时的访客了：不再生成、写入新 ID
    expect(rotatedB).toBe(false);
    expect(commitGuestId).toHaveBeenCalledTimes(1);
    expect(mockCurrentGuest).toBe(getActiveAuthUserId());
    await expectConsistent(mockCurrentGuest);
  });

  it('轮换写新 ID 期间另一个登录页登录成功：等轮换做完才保存、发布账号；清理凭证前的等待也包括轮换', async () => {
    const rotation = rotate();
    await flush();
    expect(mockCommitGates).toHaveLength(1);
    const publishSignIn = jest.fn(() => {
      setActiveAuthUserId('user_A');
      uiUserId = 'user_A';
    });
    const login = commitSignIn({ session_token: 'user_A-token', user_id: 'user_A', username: 'user_A' }, false, publishSignIn);
    let drained = false;
    void waitForSignIns().then(() => {
      drained = true;
    });
    await flush();
    // 轮换还没做完：登录没开始保存、没发布，退出清理也还在等
    expect(publishSignIn).not.toHaveBeenCalled();
    expect(drained).toBe(false);
    expect(isAuthTransitioning()).toBe(true);
    expect(getActiveAuthUserId()).toBe('guest_G');

    await settleAll(rotation, login);
    await flush();
    expect(await rotation).toBe(true);
    expect(publishSignIn).toHaveBeenCalledTimes(1);
    expect(drained).toBe(true);
    expect(isAuthTransitioning()).toBe(false);
    await expectConsistent('user_A');
  });

  it('登录排在轮换前面（先发布了账号）：轮到轮换时不换、不清原访客的本机记录', async () => {
    const clearOldGuest = jest.fn(() => Promise.resolve());
    const login = signIn('user_A');
    const rotation = rotate(clearOldGuest);
    await settleAll(login, rotation);
    expect(await rotation).toBe(false);
    expect(clearOldGuest).not.toHaveBeenCalled();
    expect(commitGuestId).not.toHaveBeenCalled();
    await expectConsistent('user_A');
  });

  it('轮到轮换时正在退出清理（认证过渡中）：不换', async () => {
    const endClearing = beginAuthTransition();
    const rotation = rotate();
    await settleAll(rotation);
    endClearing();
    expect(await rotation).toBe(false);
    expect(commitGuestId).not.toHaveBeenCalled();
    await expectConsistent('guest_G');
  });
});

describe('两个登录页先后提交：以后提交的为准', () => {
  it('响应倒着回来（后提交的先保存）：先提交的回来时不再保存、发布，后提交的照常跳首页', async () => {
    const first = startSignInAttempt();
    const second = startSignInAttempt();
    const later = signIn('user_B', second);
    const earlier = signIn('user_A', first);
    const [resultB, resultA] = await settleAll(later, earlier);
    expect(resultA).toEqual({ saved: false, superseded: true, uncertain: false });
    expect(resultB).toEqual({ saved: false, superseded: false, uncertain: false });
    await expectConsistent('user_B');
  });

  it('响应按顺序回来：两次都保存，先提交的被取代（不跳首页），后提交的生效', async () => {
    const first = startSignInAttempt();
    const second = startSignInAttempt();
    const earlier = signIn('user_A', first);
    const later = signIn('user_B', second);
    const [resultA, resultB] = await settleAll(earlier, later);
    expect(resultA.superseded).toBe(true);
    expect(resultB.superseded).toBe(false);
    await expectConsistent('user_B');
  });

  it('后提交的登录失败了（没进保存）：先提交的照常保存、生效', async () => {
    const first = startSignInAttempt();
    startSignInAttempt();
    const result = await settleAll(signIn('user_A', first));
    expect(result[0].superseded).toBe(false);
    await expectConsistent('user_A');
  });
});

describe('注册时交接哪个访客（signUpIdentity）', () => {
  it('生效的是访客：交接它，记下这时的认证代次（注册请求带上，期间换了身份就不发）', async () => {
    const identity = signUpIdentity();
    expect(identity).toEqual({ kind: 'guest', guestId: 'guest_G', epoch: getAuthEpoch() });
    await settleAll(signIn('user_A'));
    expect(identity.kind === 'guest' && identity.epoch).not.toBe(getAuthEpoch());
  });

  it('登录着（凭证可能已经失效、还没查出来）：照常注册但不交接访客（请求不带身份），之后退回访客也不会被换掉', () => {
    setActiveAuthUserId('user_A');
    expect(signUpIdentity()).toEqual({ kind: 'account' });
  });

  it('身份还没定下来、正在切换：先不注册', () => {
    setActiveAuthUserId(null);
    expect(signUpIdentity()).toEqual({ kind: 'not-ready' });
    setActiveAuthUserId('guest_G');
    const end = beginAuthTransition();
    expect(signUpIdentity()).toEqual({ kind: 'not-ready' });
    end();
    expect(signUpIdentity().kind).toBe('guest');
  });
});
