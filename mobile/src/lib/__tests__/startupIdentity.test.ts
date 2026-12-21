// 启动时确定身份：原生存储一直不回来（不报错也不结束）时，到时限按访客启动，不让身份一直空着；
// 之后迟到的读写不把身份换掉（不换成账号，不把定下的访客 ID 换掉，不删新登录的凭证、不改开关）
const mockLocal: Record<string, string> = {};
let mockKeychain: Record<string, string> = {};
// 卡住的操作（'get:<键>'、'set:<键>'、'secureGet:<键>'、'secureDel:<键>' 等）：一直不回来，直到 mockRelease
let mockHang = new Set<string>();
// 接下来这些操作要出错几次
let mockFail: Record<string, number> = {};
type Held = { id: string; settle: (fail: boolean) => void };
let mockHeld: Held[] = [];
const mockCalls: string[] = [];

/** 读取：卡住的返回发出时的值（原生那边早就读完了、只是回调迟到）；写入、删除：放行时才生效 */
const mockOp = <T>(id: string, run: () => T, isRead: boolean): Promise<T> => {
  mockCalls.push(id);
  if ((mockFail[id] ?? 0) > 0) {
    mockFail[id] -= 1;
    return Promise.reject(new Error('io'));
  }
  if (mockHang.has(id)) {
    const snapshot = isRead ? run() : undefined;
    return new Promise<T>((resolve, reject) => {
      mockHeld.push({ id, settle: fail => (fail ? reject(new Error('io')) : resolve(isRead ? (snapshot as T) : run())) });
    });
  }
  return Promise.resolve(run());
};
/** 放行卡住的操作（只放行 id 符合的；fail 为真时按出错回来） */
const mockRelease = (match: (id: string) => boolean = () => true, fail = false) => {
  const out = mockHeld.filter(h => match(h.id));
  mockHeld = mockHeld.filter(h => !match(h.id));
  out.forEach(h => h.settle(fail));
};

jest.mock('@react-native-async-storage/async-storage', () => ({
  getItem: jest.fn((k: string) => mockOp(`get:${k}`, () => (k in mockLocal ? mockLocal[k] : null), true)),
  setItem: jest.fn((k: string, v: string) => mockOp(`set:${k}`, () => { mockLocal[k] = v; }, false)),
  removeItem: jest.fn((k: string) => mockOp(`remove:${k}`, () => { delete mockLocal[k]; }, false)),
}));
jest.mock('expo-secure-store', () => ({
  getItemAsync: jest.fn((k: string) => mockOp(`secureGet:${k}`, () => (k in mockKeychain ? mockKeychain[k] : null), true)),
  setItemAsync: jest.fn((k: string, v: string) => mockOp(`secureSet:${k}`, () => { mockKeychain[k] = v; }, false)),
  deleteItemAsync: jest.fn((k: string) => mockOp(`secureDel:${k}`, () => { delete mockKeychain[k]; }, false)),
}));
jest.mock('expo-crypto', () => ({
  getRandomValues: (bytes: Uint8Array) => {
    for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
    return bytes;
  },
}));
// 前后台：所有监听都收到
const mockAppState = {
  currentState: 'active',
  handlers: new Set<(state: string) => void>(),
  addEventListener: (_: string, handler: (state: string) => void) => {
    mockAppState.handlers.add(handler);
    return { remove: () => mockAppState.handlers.delete(handler) };
  },
};
jest.mock('react-native', () => ({ AppState: mockAppState }));
const goTo = (state: string) => {
  mockAppState.currentState = state;
  [...mockAppState.handlers].forEach(handler => handler(state));
};

type StartupIdentity = Awaited<ReturnType<typeof import('../startupIdentity')['resolveStartupIdentity']>>;
const idOf = (identity: StartupIdentity | undefined) => (identity && 'id' in identity ? identity.id : undefined);

type Modules = {
  startup: typeof import('../startupIdentity');
  guest: typeof import('../guestIdentity');
  auth: typeof import('../authHeaders');
  signIn: typeof import('../signInPersistence');
};

const GUEST = 'guest_StoredGuest1234567890';
const GUEST_KEY = 'learningSystem.guestId';
const B = { session_token: 'tok_B', user_id: 'acct_B', username: 'bob' };
const FRESH = 'guest_FreshAfterSignUp12345';

/** 一份全新的模块状态（等于 App 冷启动） */
const coldModules = (): Modules => {
  let mods: Modules | undefined;
  jest.isolateModules(() => {
    /* eslint-disable @typescript-eslint/no-require-imports -- 冷启动要重新加载模块 */
    mods = {
      startup: require('../startupIdentity'),
      guest: require('../guestIdentity'),
      auth: require('../authHeaders'),
      signIn: require('../signInPersistence'),
    };
    /* eslint-enable @typescript-eslint/no-require-imports */
  });
  return mods!;
};

/** 冷启动并开始确定身份；settled() 是定下的身份（还没定下为 undefined） */
const coldStart = () => {
  const mods = coldModules();
  let result: StartupIdentity | undefined;
  void mods.startup.resolveStartupIdentity().then(identity => {
    result = identity;
    // 同 LearningContext 的 updateActiveUser：请求头按定下的身份拼（作废的不动）
    if ('id' in identity) mods.auth.setActiveAuthUserId(identity.id);
  });
  return { mods, settled: () => result };
};

/** 同登录页：存好凭证（勾了保持登录），换成这个账号 */
const signInAs = async (mods: Modules) => {
  const saved = await mods.signIn.persistSignIn(B, true);
  mods.auth.setActiveAuthUserId(B.user_id);
  return saved;
};

describe('启动时确定身份的时限', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    Object.keys(mockLocal).forEach(k => delete mockLocal[k]);
    mockLocal['app.installed'] = '1';
    mockLocal[GUEST_KEY] = GUEST;
    mockKeychain = { session_token: 'tok_A', user_id: 'acct_A', username: 'alice' };
    mockHang = new Set();
    mockFail = {};
    mockHeld = [];
    mockCalls.length = 0;
    mockAppState.currentState = 'active';
    mockAppState.handlers.clear();
  });
  afterEach(() => {
    mockHang = new Set();
    mockRelease();
    jest.useRealTimers();
  });

  it('正常启动：钥匙串有凭证就定为账号，不留下定时器和前后台监听', async () => {
    const { mods, settled } = coldStart();
    await jest.advanceTimersByTimeAsync(0);
    expect(settled()).toEqual({ kind: 'account', id: 'acct_A' });
    expect(jest.getTimerCount()).toBe(0);
    expect(mockAppState.handlers.size).toBe(0);
    expect(await mods.auth.getAuthHeaders()).toEqual({ 'X-Session-Token': 'tok_A' });
  });

  it('同时调用两次（Provider 重新挂载）：共用同一次，存储只按一套流程读', async () => {
    const mods = coldModules();
    const first = mods.startup.resolveStartupIdentity();
    const second = mods.startup.resolveStartupIdentity();
    expect(second).toBe(first);
    await jest.advanceTimersByTimeAsync(0);
    await expect(first).resolves.toEqual({ kind: 'account', id: 'acct_A' });
    expect(mockCalls.filter(id => id === 'get:app.installed')).toHaveLength(1);
  });

  it('读登录凭证一直不回来：到时限按访客启动（存储里原来的访客）；读回来以后不再读账号 ID、不换成账号', async () => {
    mockHang = new Set(['secureGet:session_token']);
    const { mods, settled } = coldStart();
    await jest.advanceTimersByTimeAsync(mods.startup.STARTUP_IDENTITY_TIMEOUT_MS - 1);
    expect(settled()).toBeUndefined();
    await jest.advanceTimersByTimeAsync(1);
    expect(settled()).toEqual({ kind: 'guest', id: GUEST, notice: 'sign-in' });
    expect(await mods.auth.getAuthHeaders()).toEqual({ 'X-Guest-Id': GUEST });

    mockHang = new Set();
    mockRelease();
    await jest.advanceTimersByTimeAsync(1000);
    expect(settled()).toEqual({ kind: 'guest', id: GUEST, notice: 'sign-in' });
    expect(mockCalls).not.toContain('secureGet:user_id');
    expect(await mods.auth.getAuthHeaders()).toEqual({ 'X-Guest-Id': GUEST });
    expect(jest.getTimerCount()).toBe(0);
  });

  it('等不下去以后、读访客 ID 期间凭证读回来了：正常流程不再把身份定为账号', async () => {
    mockHang = new Set(['secureGet:session_token', `get:${GUEST_KEY}`]);
    const { mods, settled } = coldStart();
    await jest.advanceTimersByTimeAsync(mods.startup.STARTUP_IDENTITY_TIMEOUT_MS);
    expect(settled()).toBeUndefined();
    mockHang = new Set();
    mockRelease();
    await jest.advanceTimersByTimeAsync(0);
    expect(settled()).toEqual({ kind: 'guest', id: GUEST, notice: 'sign-in' });
    expect(await mods.auth.getAuthHeaders()).toEqual({ 'X-Guest-Id': GUEST });
  });

  it('本机存储一直不回来：再等一会儿还读不出访客 ID，就用只在内存里的临时 ID；迟到的读取不把它换掉', async () => {
    mockHang = new Set(['get:app.installed', `get:${GUEST_KEY}`]);
    const { mods, settled } = coldStart();
    await jest.advanceTimersByTimeAsync(mods.startup.STARTUP_IDENTITY_TIMEOUT_MS);
    expect(settled()).toBeUndefined();
    await jest.advanceTimersByTimeAsync(mods.startup.STARTUP_GUEST_GRACE_MS);
    const identity = settled();
    expect(identity).toMatchObject({ kind: 'guest', notice: 'sign-in-and-progress' });
    expect(idOf(identity)).not.toBe(GUEST);
    expect(mods.guest.isTemporaryGuestId(idOf(identity))).toBe(true);

    // 卡住的读取回来了（存储里原来的访客）：请求头还是界面在用的临时 ID，临时 ID 也不写进存储
    mockHang = new Set();
    mockRelease();
    await jest.advanceTimersByTimeAsync(1000);
    expect(await mods.guest.storedGuestId()).toBe(idOf(identity));
    expect(await mods.auth.getAuthHeaders()).toEqual({ 'X-Guest-Id': idOf(identity) });
    expect(mockLocal[GUEST_KEY]).toBe(GUEST);
  });

  it('切到后台期间不计时：回到前台以后存储马上回来，照常定为账号', async () => {
    mockHang = new Set(['secureGet:session_token']);
    const { mods, settled } = coldStart();
    await jest.advanceTimersByTimeAsync(1000);
    goTo('background');
    await jest.advanceTimersByTimeAsync(60_000);
    expect(settled()).toBeUndefined();
    goTo('active');
    mockHang = new Set();
    mockRelease();
    await jest.advanceTimersByTimeAsync(0);
    expect(settled()).toEqual({ kind: 'account', id: 'acct_A' });
    expect(await mods.auth.getAuthHeaders()).toEqual({ 'X-Session-Token': 'tok_A' });
  });

  it('回到前台以后还是不回来：重新计满时限再按访客启动', async () => {
    mockHang = new Set(['secureGet:session_token']);
    const { mods, settled } = coldStart();
    goTo('background');
    await jest.advanceTimersByTimeAsync(60_000);
    goTo('active');
    await jest.advanceTimersByTimeAsync(mods.startup.STARTUP_IDENTITY_TIMEOUT_MS - 1);
    expect(settled()).toBeUndefined();
    await jest.advanceTimersByTimeAsync(1);
    expect(settled()).toEqual({ kind: 'guest', id: GUEST, notice: 'sign-in' });
  });

  it('安装标记还没判断完就等不下去了：新生成的访客 ID 只放内存（下次启动还能按新装处理钥匙串里的旧凭证）', async () => {
    delete mockLocal[GUEST_KEY];
    delete mockLocal['app.installed'];
    mockHang = new Set(['get:app.installed']);
    const { mods, settled } = coldStart();
    await jest.advanceTimersByTimeAsync(mods.startup.STARTUP_IDENTITY_TIMEOUT_MS);
    const identity = settled();
    // 只放内存：重启后找不回，要告诉学习者
    expect(identity).toMatchObject({ kind: 'guest', notice: 'sign-in-and-progress' });
    expect(mods.guest.isTemporaryGuestId(idOf(identity))).toBe(false);
    await jest.advanceTimersByTimeAsync(10_000);
    expect(mockLocal[GUEST_KEY]).toBeUndefined();
    expect(await mods.auth.getAuthHeaders()).toEqual({ 'X-Guest-Id': idOf(identity) });
  });

  it('安装标记读出来了、后面的待清理记号读卡住：等不下去以后新生成的访客 ID 照常写进存储', async () => {
    delete mockLocal[GUEST_KEY];
    mockHang = new Set(['get:auth.clearPending']);
    const { mods, settled } = coldStart();
    await jest.advanceTimersByTimeAsync(mods.startup.STARTUP_IDENTITY_TIMEOUT_MS);
    const identity = settled();
    expect(identity).toMatchObject({ kind: 'guest', notice: 'sign-in' });
    expect(mockLocal[GUEST_KEY]).toBe(idOf(identity));
  });

  it('新装：待清理记号记下了、删旧凭证卡住时等不下去：新生成的访客 ID 照常写进存储（下次启动会先删旧凭证）', async () => {
    delete mockLocal[GUEST_KEY];
    delete mockLocal['app.installed'];
    mockHang = new Set(['secureDel:session_token']);
    const { mods, settled } = coldStart();
    await jest.advanceTimersByTimeAsync(mods.startup.STARTUP_IDENTITY_TIMEOUT_MS);
    const identity = settled();
    expect(mockLocal['auth.clearPending']).toBe('1');
    // 上一次安装的凭证本来就不用：不提示「登录没读出来」；访客 ID 存上了：也不提示进度
    expect(identity).toMatchObject({ kind: 'guest', notice: 'none' });
    expect(mockLocal[GUEST_KEY]).toBe(idOf(identity));
  });

  it('等不下去、按访客启动后登录了：迟到回来的「有待清理记号」不再删新登录的凭证', async () => {
    mockLocal['auth.clearPending'] = '1';
    mockHang = new Set(['get:auth.clearPending']);
    const { mods, settled } = coldStart();
    await jest.advanceTimersByTimeAsync(mods.startup.STARTUP_IDENTITY_TIMEOUT_MS);
    expect(settled()).toMatchObject({ kind: 'guest' });
    expect(await signInAs(mods)).toBe(true);
    mockHang = new Set();
    mockRelease();
    await jest.advanceTimersByTimeAsync(1000);
    expect(mockKeychain).toEqual(B);
    expect(await mods.auth.getAuthHeaders()).toEqual({ 'X-Session-Token': 'tok_B' });
  });

  it('等不下去、按访客启动后登录了：迟到出错的安装标记读取不再打开「不用钥匙串凭证」', async () => {
    mockHang = new Set(['get:app.installed']);
    const { mods, settled } = coldStart();
    await jest.advanceTimersByTimeAsync(mods.startup.STARTUP_IDENTITY_TIMEOUT_MS + mods.startup.STARTUP_GUEST_GRACE_MS);
    expect(settled()).toMatchObject({ kind: 'guest' });
    expect(await signInAs(mods)).toBe(true);
    // 卡住的那次出错回来；（没停下的话）接着的重试也出错
    mockHang = new Set();
    mockFail = { 'get:app.installed': 2 };
    mockRelease(id => id === 'get:app.installed', true);
    await jest.advanceTimersByTimeAsync(1000);
    expect(await mods.auth.getAuthHeaders()).toEqual({ 'X-Session-Token': 'tok_B' });
  });

  it('写访客 ID 一直不回来：启动不卡住（提示进度可能保不住）；注册轮换也在时限内结束，迟到写上以后本次和重启后一致', async () => {
    // 没登录过、存储里也还没有访客 ID：生成新的、写进存储时卡住
    mockKeychain = {};
    delete mockLocal[GUEST_KEY];
    mockHang = new Set([`set:${GUEST_KEY}`]);
    const { mods, settled } = coldStart();
    await jest.advanceTimersByTimeAsync(mods.startup.STARTUP_IDENTITY_TIMEOUT_MS + mods.startup.STARTUP_GUEST_GRACE_MS);
    const identity = settled();
    expect(identity).toMatchObject({ kind: 'guest', notice: 'progress' });
    expect(mods.guest.isTemporaryGuestId(idOf(identity))).toBe(false);
    let committed: boolean | undefined;
    void mods.guest.commitGuestId(FRESH, { requirePersisted: true }).then(ok => { committed = ok; });
    await jest.advanceTimersByTimeAsync(20_000);
    expect(committed).toBe(true);
    expect(await mods.guest.storedGuestId()).toBe(FRESH);
    // 卡住的写入按顺序迟到写上：存储里最后是新的，重启后还是它
    mockHang = new Set();
    mockRelease();
    await jest.advanceTimersByTimeAsync(10_000);
    expect(mockLocal[GUEST_KEY]).toBe(FRESH);
    const restarted = coldModules();
    await expect(restarted.guest.ensureGuestId()).resolves.toBe(FRESH);
  });

  it('存储里有原来的访客，注册轮换写入卡住过了时限：按写上了换成新的，迟到写上以后重启也是新的', async () => {
    mockKeychain = {};
    const { mods, settled } = coldStart();
    await jest.advanceTimersByTimeAsync(0);
    expect(settled()).toEqual({ kind: 'guest', id: GUEST, notice: 'none' });
    mockHang = new Set([`set:${GUEST_KEY}`]);
    let committed: boolean | undefined;
    void mods.guest.commitGuestId(FRESH, { requirePersisted: true }).then(ok => { committed = ok; });
    await jest.advanceTimersByTimeAsync(8_000);
    expect(committed).toBe(true);
    expect(await mods.guest.storedGuestId()).toBe(FRESH);
    mockHang = new Set();
    mockRelease();
    await jest.advanceTimersByTimeAsync(10_000);
    expect(mockLocal[GUEST_KEY]).toBe(FRESH);
    const restarted = coldModules();
    await expect(restarted.guest.ensureGuestId()).resolves.toBe(FRESH);
  });

  it('注册轮换写入卡住、换成新的以后那次写入最终失败：之后（退出登录）读出存储里旧的那个也不换回去，接着补存新的', async () => {
    mockKeychain = {};
    const { mods, settled } = coldStart();
    await jest.advanceTimersByTimeAsync(0);
    expect(settled()).toEqual({ kind: 'guest', id: GUEST, notice: 'none' });
    mockHang = new Set([`set:${GUEST_KEY}`]);
    let committed: boolean | undefined;
    void mods.guest.commitGuestId(FRESH, { requirePersisted: true }).then(ok => { committed = ok; });
    await jest.advanceTimersByTimeAsync(8_000);
    expect(committed).toBe(true);
    // 卡住的写入失败回来；接着的自动补存也失败
    mockHang = new Set();
    mockRelease(() => true, true);
    mockFail = { [`set:${GUEST_KEY}`]: 3 };
    await jest.advanceTimersByTimeAsync(2_000);
    expect(mockLocal[GUEST_KEY]).toBe(GUEST);
    // 同退出登录：重新读访客 ID
    let again: string | undefined;
    void mods.guest.ensureGuestId().then(id => { again = id; });
    await jest.advanceTimersByTimeAsync(1_000);
    expect(again).toBe(FRESH);
    expect(await mods.guest.storedGuestId()).toBe(FRESH);
    expect(mockLocal[GUEST_KEY]).toBe(FRESH);
  });

  it('读旧访客 ID 期间新的那个补存上了：迟到读回旧的也不换回去', async () => {
    mockKeychain = {};
    const { mods, settled } = coldStart();
    await jest.advanceTimersByTimeAsync(0);
    expect(settled()).toEqual({ kind: 'guest', id: GUEST, notice: 'none' });
    mockHang = new Set([`set:${GUEST_KEY}`]);
    let committed: boolean | undefined;
    void mods.guest.commitGuestId(FRESH, { requirePersisted: true }).then(ok => { committed = ok; });
    await jest.advanceTimersByTimeAsync(8_000);
    expect(committed).toBe(true);
    // 同退出登录：读访客 ID（读到的是旧的，回调迟到）
    mockHang = new Set([`get:${GUEST_KEY}`]);
    let again: string | undefined;
    void mods.guest.ensureGuestId().then(id => { again = id; });
    await jest.advanceTimersByTimeAsync(0);
    // 卡住的轮换写入回来了，新的补存上
    mockHang = new Set();
    mockRelease(id => id.startsWith('set:'));
    await mods.guest.persistUnsavedGuestId();
    await jest.advanceTimersByTimeAsync(0);
    expect(mockLocal[GUEST_KEY]).toBe(FRESH);
    mockRelease(id => id.startsWith('get:'));
    await jest.advanceTimersByTimeAsync(0);
    expect(again).toBe(FRESH);
    expect(await mods.guest.storedGuestId()).toBe(FRESH);
  });

  it('钥匙串明确没有凭证：不再读账号 ID（读卡住也不用白等到时限），直接按访客启动、不提示', async () => {
    mockKeychain = {};
    mockHang = new Set(['secureGet:user_id']);
    const { settled } = coldStart();
    await jest.advanceTimersByTimeAsync(0);
    expect(settled()).toEqual({ kind: 'guest', id: GUEST, notice: 'none' });
    expect(mockCalls).not.toContain('secureGet:user_id');
  });

  it('钥匙串明确没有凭证、读访客 ID 卡住等不下去：只提示进度可能保不住，不提示「登录没读出来」', async () => {
    mockKeychain = {};
    mockHang = new Set([`get:${GUEST_KEY}`]);
    const { mods, settled } = coldStart();
    await jest.advanceTimersByTimeAsync(mods.startup.STARTUP_IDENTITY_TIMEOUT_MS + mods.startup.STARTUP_GUEST_GRACE_MS);
    expect(settled()).toMatchObject({ kind: 'guest', notice: 'progress' });
  });

  it('写访客 ID 自己先过了时限（启动的计时在后台暂停过）：没超时也提示进度可能保不住', async () => {
    mockKeychain = {};
    delete mockLocal[GUEST_KEY];
    mockHang = new Set([`set:${GUEST_KEY}`]);
    const { settled } = coldStart();
    await jest.advanceTimersByTimeAsync(500);
    goTo('background');
    await jest.advanceTimersByTimeAsync(8_000);
    expect(settled()).toMatchObject({ kind: 'guest', notice: 'progress' });
  });

  it('补存过了时限才写上：记下存储里有访客 ID，之后注册轮换写不进时不换（不然重启后回到并进账号的旧 ID）', async () => {
    mockKeychain = {};
    delete mockLocal[GUEST_KEY];
    mockHang = new Set([`set:${GUEST_KEY}`]);
    const { mods, settled } = coldStart();
    // 第一次写入在时限那一刻放弃；接着排着的那次补存也卡住
    await jest.advanceTimersByTimeAsync(mods.startup.STARTUP_IDENTITY_TIMEOUT_MS + 10);
    const first = idOf(settled());
    expect(first).toBeDefined();
    // 只放行第一次：它过了时限才写上
    mockHeld.shift()?.settle(false);
    await jest.advanceTimersByTimeAsync(0);
    expect(mockLocal[GUEST_KEY]).toBe(first);
    // 注册轮换排在卡着的补存后面，轮到它时写不进
    mockFail = { [`set:${GUEST_KEY}`]: 3 };
    let committed: boolean | undefined;
    void mods.guest.commitGuestId(FRESH, { requirePersisted: true }).then(ok => { committed = ok; });
    await jest.advanceTimersByTimeAsync(10_000);
    expect(committed).toBe(false);
    expect(await mods.guest.storedGuestId()).toBe(first);
  });

  it('补存一直写不上：反复要补存（切前后台）也不重复排队，注册轮换不用等好几个时限', async () => {
    mockKeychain = {};
    delete mockLocal[GUEST_KEY];
    mockHang = new Set([`set:${GUEST_KEY}`]);
    const { mods } = coldStart();
    await jest.advanceTimersByTimeAsync(100);
    for (let i = 0; i < 4; i += 1) void mods.guest.persistUnsavedGuestId();
    let committed: boolean | undefined;
    void mods.guest.commitGuestId(FRESH, { requirePersisted: true }).then(ok => { committed = ok; });
    // 卡着的那次 + 排着的一次补存 + 轮换，各等一个时限
    await jest.advanceTimersByTimeAsync(3 * 8_000 + 500);
    expect(committed).toBe(true);
  });

  it('启动时没判断完安装状态、访客 ID 只放内存：之后登录写好了安装标记，就把它补存进去', async () => {
    delete mockLocal[GUEST_KEY];
    delete mockLocal['app.installed'];
    mockKeychain = {};
    mockHang = new Set(['get:app.installed']);
    const { mods, settled } = coldStart();
    await jest.advanceTimersByTimeAsync(mods.startup.STARTUP_IDENTITY_TIMEOUT_MS);
    const memoryOnly = idOf(settled());
    expect(memoryOnly).toBeDefined();
    expect(mockLocal[GUEST_KEY]).toBeUndefined();
    expect(await signInAs(mods)).toBe(true);
    await jest.advanceTimersByTimeAsync(0);
    expect(mockLocal[GUEST_KEY]).toBe(memoryOnly);
  });

  it('inactive（拉下控制中心、来电）期间也不计时', async () => {
    mockHang = new Set(['secureGet:session_token']);
    const { mods, settled } = coldStart();
    goTo('inactive');
    await jest.advanceTimersByTimeAsync(60_000);
    expect(settled()).toBeUndefined();
    goTo('active');
    await jest.advanceTimersByTimeAsync(mods.startup.STARTUP_IDENTITY_TIMEOUT_MS);
    expect(settled()).toMatchObject({ kind: 'guest', id: GUEST });
  });

  it('等访客 ID 的宽限期里切到后台：回到前台以后读出原来的访客，不改用临时 ID', async () => {
    mockHang = new Set(['secureGet:session_token', `get:${GUEST_KEY}`]);
    const { mods, settled } = coldStart();
    await jest.advanceTimersByTimeAsync(mods.startup.STARTUP_IDENTITY_TIMEOUT_MS);
    goTo('background');
    await jest.advanceTimersByTimeAsync(60_000);
    expect(settled()).toBeUndefined();
    goTo('active');
    mockHang = new Set();
    mockRelease(id => id === `get:${GUEST_KEY}`);
    await jest.advanceTimersByTimeAsync(0);
    expect(settled()).toEqual({ kind: 'guest', id: GUEST, notice: 'sign-in' });
  });

  it('启动期间登录了（深链接直接进登录页）：启动作废，不打开「不用钥匙串凭证」、不把身份换回去', async () => {
    mockHang = new Set(['secureGet:session_token']);
    const { mods, settled } = coldStart();
    await jest.advanceTimersByTimeAsync(1000);
    mockHang = new Set(['get:auth.clearPending']);
    expect(await signInAs(mods)).toBe(true);
    await jest.advanceTimersByTimeAsync(mods.startup.STARTUP_IDENTITY_TIMEOUT_MS);
    expect(settled()).toEqual({ kind: 'superseded' });
    mockHang = new Set();
    mockRelease();
    await jest.advanceTimersByTimeAsync(1000);
    expect(await mods.auth.getAuthHeaders()).toEqual({ 'X-Session-Token': 'tok_B' });
    expect(mockKeychain).toEqual(B);
  });

  it('等访客 ID 的宽限期里登录了：到点时启动作废，不再改用临时 ID（访客 ID 的状态不动）', async () => {
    mockHang = new Set(['secureGet:session_token', `get:${GUEST_KEY}`]);
    const { mods, settled } = coldStart();
    await jest.advanceTimersByTimeAsync(mods.startup.STARTUP_IDENTITY_TIMEOUT_MS);
    mockHang = new Set();
    expect(await signInAs(mods)).toBe(true);
    await jest.advanceTimersByTimeAsync(mods.startup.STARTUP_GUEST_GRACE_MS);
    expect(settled()).toEqual({ kind: 'superseded' });
    mockRelease();
    await jest.advanceTimersByTimeAsync(0);
    expect(await mods.guest.storedGuestId()).toBe(GUEST);
  });

  it('启动卡在存储、期间登录做完了，这时重新挂载：直接沿用登录的账号，不等启动的时限', async () => {
    mockHang = new Set(['secureGet:session_token']);
    const { mods } = coldStart();
    await jest.advanceTimersByTimeAsync(1000);
    expect(await signInAs(mods)).toBe(true);
    let again: StartupIdentity | undefined;
    void mods.startup.resolveStartupIdentity().then(identity => {
      again = identity;
    });
    await jest.advanceTimersByTimeAsync(0);
    expect(again).toEqual({ kind: 'current', id: 'acct_B' });
  });

  it('这次运行已经定下身份以后再调用（Provider 重新挂载）：沿用它，不再按存储重新判断', async () => {
    const { mods, settled } = coldStart();
    await jest.advanceTimersByTimeAsync(0);
    expect(settled()).toEqual({ kind: 'account', id: 'acct_A' });
    const reads = mockCalls.length;
    await expect(mods.startup.resolveStartupIdentity()).resolves.toEqual({ kind: 'current', id: 'acct_A' });
    expect(mockCalls).toHaveLength(reads);
  });

  it('定下身份以后、正在登录或退出时再调用（这时重新挂载）：不沿用切换前的身份，按作废处理', async () => {
    const { mods, settled } = coldStart();
    await jest.advanceTimersByTimeAsync(0);
    expect(settled()).toEqual({ kind: 'account', id: 'acct_A' });
    const endTransition = mods.auth.beginAuthTransition();
    await expect(mods.startup.resolveStartupIdentity()).resolves.toEqual({ kind: 'superseded' });
    endTransition();
    await expect(mods.startup.resolveStartupIdentity()).resolves.toEqual({ kind: 'current', id: 'acct_A' });
  });
});

describe('访客 ID：读取期间别处定下了在用的 ID，迟到的读取不换掉它', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    Object.keys(mockLocal).forEach(k => delete mockLocal[k]);
    mockLocal['app.installed'] = '1';
    mockLocal[GUEST_KEY] = GUEST;
    mockHang = new Set();
    mockFail = {};
    mockHeld = [];
  });
  afterEach(() => {
    mockHang = new Set();
    mockRelease();
    jest.useRealTimers();
  });

  it('另一次读取出错、生成了临时 ID：先发出的读取迟到读出原来的访客，也不换掉临时 ID', async () => {
    const { guest } = coldModules();
    mockHang = new Set([`get:${GUEST_KEY}`]);
    const slow = guest.ensureGuestId();
    mockHang = new Set();
    mockFail = { [`get:${GUEST_KEY}`]: 3 };
    const fast = guest.ensureGuestId();
    await jest.advanceTimersByTimeAsync(1000);
    const temporary = await fast;
    expect(guest.isTemporaryGuestId(temporary)).toBe(true);
    mockRelease();
    await expect(slow).resolves.toBe(temporary);
    expect(await guest.storedGuestId()).toBe(temporary);
    expect(guest.isTemporaryGuestId(temporary)).toBe(true);
  });

  it('读取期间注册轮换了新 ID：迟到的读取（读到的是轮换前的）不把旧 ID 换回来', async () => {
    const { guest } = coldModules();
    mockHang = new Set([`get:${GUEST_KEY}`]);
    const slow = guest.ensureGuestId();
    mockHang = new Set();
    await expect(guest.commitGuestId('guest_FreshAfterSignUp12345', { requirePersisted: true })).resolves.toBe(true);
    mockRelease();
    await expect(slow).resolves.toBe('guest_FreshAfterSignUp12345');
    expect(await guest.storedGuestId()).toBe('guest_FreshAfterSignUp12345');
    expect(mockLocal[GUEST_KEY]).toBe('guest_FreshAfterSignUp12345');
  });
});
