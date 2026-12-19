// 用真实的访客身份模块连跑两次冷启动：重装后第一次启动判断不清是不是新装，生成的访客 ID 不能落盘，
// 否则第二次启动「有访客 ID、没有安装标记」会被当成老版本升级，恢复上次安装留下的账号
const mockLocal: Record<string, string> = {};
let mockKeychain: Record<string, string> = {};
// 接下来读安装标记要失败几次（读出错会重试 3 次，连续 3 次才算这次运行读不出来）
let mockFailMarkerReads = 0;

// 接下来写安装标记要失败几次
let mockFailMarkerWrites = 0;

jest.mock('@react-native-async-storage/async-storage', () => ({
  getItem: jest.fn((k: string) => {
    if (k === 'app.installed' && mockFailMarkerReads > 0) {
      mockFailMarkerReads -= 1;
      return Promise.reject(new Error('io'));
    }
    return Promise.resolve(k in mockLocal ? mockLocal[k] : null);
  }),
  setItem: jest.fn((k: string, v: string) => {
    if (k === 'app.installed' && mockFailMarkerWrites > 0) {
      mockFailMarkerWrites -= 1;
      return Promise.reject(new Error('io'));
    }
    mockLocal[k] = v;
    return Promise.resolve();
  }),
  removeItem: jest.fn((k: string) => {
    delete mockLocal[k];
    return Promise.resolve();
  }),
}));
jest.mock('expo-secure-store', () => ({
  getItemAsync: jest.fn((k: string) => Promise.resolve(k in mockKeychain ? mockKeychain[k] : null)),
  setItemAsync: jest.fn((k: string, v: string) => {
    mockKeychain[k] = v;
    return Promise.resolve();
  }),
  deleteItemAsync: jest.fn((k: string) => {
    delete mockKeychain[k];
    return Promise.resolve();
  }),
}));
jest.mock('expo-crypto', () => ({
  getRandomValues: (bytes: Uint8Array) => {
    for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
    return bytes;
  },
}));

type Modules = {
  startup: typeof import('../startupAuth');
  guest: typeof import('../guestIdentity');
  auth: typeof import('../authHeaders');
};

/** 每次都是一份全新的模块状态，等于 App 冷启动 */
const coldStart = async () => {
  let mods: Modules | undefined;
  jest.isolateModules(() => {
    /* eslint-disable @typescript-eslint/no-require-imports -- 冷启动要重新加载模块 */
    mods = {
      startup: require('../startupAuth'),
      guest: require('../guestIdentity'),
      auth: require('../authHeaders'),
    };
    /* eslint-enable @typescript-eslint/no-require-imports */
  });
  const { startup, guest, auth } = mods!;
  const prepared = await startup.prepareStoredAuth();
  const guestId = await guest.ensureGuestId();
  return { prepared, guest: guestId, headers: await auth.getAuthHeaders(), mods: mods! };
};

describe('重装后连续两次冷启动', () => {
  beforeEach(() => {
    Object.keys(mockLocal).forEach(k => delete mockLocal[k]);
    mockKeychain = { session_token: 'old-token', user_id: 'acct_old', username: 'old' };
    mockFailMarkerReads = 0;
    mockFailMarkerWrites = 0;
  });

  it('第一次读安装标记出错：按访客启动、访客 ID 不落盘、旧凭证不删；第二次仍按新装删掉旧凭证', async () => {
    mockFailMarkerReads = 3;
    const first = await coldStart();
    expect(first.prepared).toBe('signed-out');
    expect(first.headers).toEqual({ 'X-Guest-Id': first.guest });
    expect(mockLocal['learningSystem.guestId']).toBeUndefined();
    expect(mockKeychain.session_token).toBe('old-token');

    const second = await coldStart();
    expect(second.prepared).toBe('signed-out');
    expect(mockKeychain.session_token).toBeUndefined();
    expect(mockLocal['app.installed']).toBe('1');
    expect(mockLocal['learningSystem.guestId']).toBe(second.guest);
    expect(second.headers).toEqual({ 'X-Guest-Id': second.guest });
  });

  it('第一次判断不清时注册成功、轮换了访客 ID：新 ID 也不落盘，第二次仍按新装删掉旧凭证', async () => {
    mockFailMarkerReads = 3;
    const first = await coldStart();
    const rotated = await first.mods.guest.resetGuestId();
    expect(rotated).not.toBe(first.guest);
    expect(mockLocal['learningSystem.guestId']).toBeUndefined();
    expect(mockKeychain.session_token).toBe('old-token');

    const second = await coldStart();
    expect(second.prepared).toBe('signed-out');
    expect(mockKeychain.session_token).toBeUndefined();
    expect(mockLocal['app.installed']).toBe('1');
  });

  it('第一次读安装标记偶发出错一次：重试读到、照常处理新装，访客 ID 落盘，重启后还是同一个访客', async () => {
    mockFailMarkerReads = 1;
    const first = await coldStart();
    expect(first.prepared).toBe('signed-out');
    expect(mockKeychain.session_token).toBeUndefined();
    expect(mockLocal['learningSystem.guestId']).toBe(first.guest);
    const second = await coldStart();
    expect(second.guest).toBe(first.guest);
  });

  it('新装时旧凭证删掉了、安装标记连续写不上：访客 ID 照常落盘，重启后还是同一个访客，也不用上旧凭证', async () => {
    mockFailMarkerWrites = 3;
    const first = await coldStart();
    expect(first.prepared).toBe('signed-out');
    expect(mockKeychain.session_token).toBeUndefined();
    expect(mockLocal['app.installed']).toBeUndefined();
    expect(mockLocal['learningSystem.guestId']).toBe(first.guest);
    const second = await coldStart();
    expect(second.guest).toBe(first.guest);
    expect(second.headers).toEqual({ 'X-Guest-Id': first.guest });
    expect(mockLocal['app.installed']).toBe('1');
  });

  it('第一次就正常处理完新装：访客 ID 落盘，第二次照常启动', async () => {
    const first = await coldStart();
    expect(first.prepared).toBe('signed-out');
    expect(mockKeychain.session_token).toBeUndefined();
    expect(mockLocal['learningSystem.guestId']).toBe(first.guest);
    const second = await coldStart();
    expect(second.prepared).toBe('ok');
    expect(second.guest).toBe(first.guest);
  });
});
