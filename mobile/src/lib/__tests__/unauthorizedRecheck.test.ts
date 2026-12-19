import { createUnauthorizedRecheck } from '../unauthorizedRecheck';

type Deferred = { promise: Promise<boolean>; resolve: (v: boolean) => void };
const deferred = (): Deferred => {
  let resolve!: (v: boolean) => void;
  const promise = new Promise<boolean>(r => {
    resolve = r;
  });
  return { promise, resolve };
};

const flush = async () => {
  for (let i = 0; i < 5; i += 1) await Promise.resolve();
};

type Entry = { key: string; run: Promise<boolean>; mark: number };

function setup() {
  const env = {
    key: 'u1\n1',
    expired: false,
    active: true,
    inFlight: null as Entry | null,
    calls: [] as Deferred[],
  };
  // 和 LearningContext 的 validateCurrentToken 一样：同一身份进行中的校验直接复用；新开的记下开始时的 401 次数，
  // 结束时先清掉进行中的记录、再把结论交给 observe（回前台复验也走这里）
  const startValidation = (): Promise<boolean> => {
    const key = env.key;
    if (env.inFlight && env.inFlight.key === key) return env.inFlight.run;
    const mark = recheck.markFor(key);
    const d = deferred();
    env.calls.push(d);
    const entry: Entry = {
      key,
      mark,
      run: d.promise.finally(() => {
        if (env.inFlight === entry) env.inFlight = null;
      }),
    };
    env.inFlight = entry;
    void entry.run.then(settled => recheck.observe(key, mark, settled));
    return entry.run;
  };
  const recheck = createUnauthorizedRecheck({
    identityKey: () => env.key,
    expiredShown: () => env.expired,
    validate: startValidation,
    inFlightFor: key => (env.inFlight && env.inFlight.key === key ? env.inFlight : null),
    isActive: () => env.active,
    delayMs: 15_000,
    maxRetries: 2,
  });
  return { env, recheck, startValidation };
}

describe('unauthorizedRecheck', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('连着几个 401 合并成一次问；问出失效就结束', async () => {
    const { env, recheck } = setup();
    recheck.onUnauthorized();
    recheck.onUnauthorized();
    recheck.onUnauthorized();
    expect(env.calls).toHaveLength(1);
    env.expired = true;
    env.calls[0].resolve(true);
    await flush();
    expect(env.calls).toHaveLength(1);
    expect(recheck.snapshot()).toMatchObject({ pending: false, retries: 0, hasTimer: false });
  });

  it('没问出结论：15 秒后再问，合计最多再问两次', async () => {
    const { env, recheck } = setup();
    recheck.onUnauthorized();
    env.calls[0].resolve(false);
    await flush();
    expect(recheck.snapshot()).toMatchObject({ pending: true, retries: 1, hasTimer: true });
    jest.advanceTimersByTime(15_000);
    expect(env.calls).toHaveLength(2);
    env.calls[1].resolve(false);
    await flush();
    jest.advanceTimersByTime(15_000);
    expect(env.calls).toHaveLength(3);
    env.calls[2].resolve(false);
    await flush();
    jest.advanceTimersByTime(60_000);
    expect(env.calls).toHaveLength(3);
    expect(recheck.snapshot()).toMatchObject({ pending: false, hasTimer: false });
    // 用完之后再来 401：只问一次，不再排两次
    recheck.onUnauthorized();
    expect(env.calls).toHaveLength(4);
    env.calls[3].resolve(false);
    await flush();
    jest.advanceTimersByTime(60_000);
    expect(env.calls).toHaveLength(4);
  });

  it('并发 401 叠加校验失败：等进行中的那次的不会在排好定时后立刻补问（第十四轮 P2）', async () => {
    const { env, recheck, startValidation } = setup();
    // 一次回前台的校验在 401 之前发出、还没回来
    void startValidation();
    recheck.onUnauthorized();
    expect(env.calls).toHaveLength(1);
    expect(recheck.snapshot().afterInFlight).toBe(true);
    env.calls[0].resolve(true);
    await flush();
    // 它的「有效」是 401 之前查的，不算；等完补问了一次
    expect(env.calls).toHaveLength(2);
    // 补问期间又来 401：合并
    recheck.onUnauthorized();
    expect(env.calls).toHaveLength(2);
    env.calls[1].resolve(false);
    await flush();
    expect(recheck.snapshot()).toMatchObject({ hasTimer: true, retries: 1 });
    expect(env.calls).toHaveLength(2);
  });

  it('等进行中校验时它失败、自己的问也排上了定时：不再多问', async () => {
    const { env, recheck } = setup();
    recheck.onUnauthorized();
    expect(env.calls).toHaveLength(1);
    // 第二个 401 到来时进行中的就是自己发起的那次：合并，不另约
    recheck.onUnauthorized();
    expect(recheck.snapshot().afterInFlight).toBe(false);
    env.calls[0].resolve(false);
    await flush();
    expect(env.calls).toHaveLength(1);
    expect(recheck.snapshot()).toMatchObject({ hasTimer: true });
  });

  it('定时之后问出结论：撤掉定时，不再多问', async () => {
    const { env, recheck } = setup();
    recheck.onUnauthorized();
    env.calls[0].resolve(false);
    await flush();
    expect(recheck.snapshot().hasTimer).toBe(true);
    // 定时还没到，登录失效提示由别的校验弹出来了（结论有了）
    env.expired = true;
    jest.advanceTimersByTime(15_000);
    expect(env.calls).toHaveLength(1);
    expect(recheck.snapshot()).toMatchObject({ pending: false, hasTimer: false, retries: 0 });
  });

  it('没问出结论时在后台：不放弃，回到前台立刻问（第十四轮 P1）', async () => {
    const { env, recheck } = setup();
    recheck.onUnauthorized();
    env.active = false;
    env.calls[0].resolve(false);
    await flush();
    expect(recheck.snapshot()).toMatchObject({ pending: true, onForeground: true, hasTimer: false, retries: 1 });
    // 后台又来 401：等回前台一起问
    recheck.onUnauthorized();
    expect(env.calls).toHaveLength(1);
    env.active = true;
    recheck.onForeground();
    expect(env.calls).toHaveLength(2);
    env.calls[1].resolve(true);
    await flush();
    expect(recheck.snapshot()).toMatchObject({ pending: false, retries: 0, onForeground: false });
  });

  it('定时到期时在后台：回前台再问，沿用剩下的次数', async () => {
    const { env, recheck } = setup();
    recheck.onUnauthorized();
    env.calls[0].resolve(false);
    await flush();
    env.active = false;
    jest.advanceTimersByTime(15_000);
    expect(env.calls).toHaveLength(1);
    expect(recheck.snapshot()).toMatchObject({ onForeground: true, retries: 1 });
    env.active = true;
    recheck.onForeground();
    expect(env.calls).toHaveLength(2);
    env.calls[1].resolve(false);
    await flush();
    expect(recheck.snapshot()).toMatchObject({ retries: 2, hasTimer: true });
    jest.advanceTimersByTime(15_000);
    expect(env.calls).toHaveLength(3);
    env.calls[2].resolve(false);
    await flush();
    expect(recheck.snapshot()).toMatchObject({ pending: false, hasTimer: false });
    recheck.onForeground();
    expect(env.calls).toHaveLength(3);
  });

  it('没有待问的 401：回前台不额外问（普通复验由节流管）', () => {
    const { env, recheck } = setup();
    recheck.onForeground();
    expect(env.calls).toHaveLength(0);
  });

  it('换了身份：旧定时作废，新身份从头算', async () => {
    const { env, recheck } = setup();
    recheck.onUnauthorized();
    env.calls[0].resolve(false);
    await flush();
    env.key = 'u2\n2';
    jest.advanceTimersByTime(15_000);
    expect(env.calls).toHaveLength(1);
    recheck.onUnauthorized();
    expect(env.calls).toHaveLength(2);
    expect(recheck.snapshot()).toMatchObject({ key: 'u2\n2', retries: 0, pending: true });
  });

  it('旧身份的校验晚回来：不动新身份的状态', async () => {
    const { env, recheck } = setup();
    recheck.onUnauthorized();
    env.key = 'u2\n2';
    recheck.onUnauthorized();
    expect(env.calls).toHaveLength(2);
    env.calls[0].resolve(false);
    await flush();
    expect(recheck.snapshot()).toMatchObject({ key: 'u2\n2', asking: true, hasTimer: false, retries: 0 });
  });

  it('提示已弹出：不再问', () => {
    const { env, recheck } = setup();
    env.expired = true;
    recheck.onUnauthorized();
    expect(env.calls).toHaveLength(0);
    expect(recheck.snapshot().pending).toBe(false);
  });

  it('卸载后：定时、晚到的结果都不再问', async () => {
    const { env, recheck } = setup();
    recheck.onUnauthorized();
    env.calls[0].resolve(false);
    await flush();
    recheck.dispose();
    jest.advanceTimersByTime(60_000);
    recheck.onUnauthorized();
    recheck.onForeground();
    expect(env.calls).toHaveLength(1);
  });

  it('校验本身抛错按没问出结论处理', async () => {
    const env = { calls: 0 };
    const recheck = createUnauthorizedRecheck({
      identityKey: () => 'k',
      expiredShown: () => false,
      validate: () => {
        env.calls += 1;
        return Promise.reject(new Error('boom'));
      },
      inFlightFor: () => null,
      isActive: () => true,
      delayMs: 15_000,
      maxRetries: 2,
    });
    recheck.onUnauthorized();
    await flush();
    expect(recheck.snapshot()).toMatchObject({ retries: 1, hasTimer: true, asking: false });
  });

  it('问的期间又来了 401、问出有效：立即再问一次；补问期间又来的过一会儿再问（第十五、十六轮 P2）', async () => {
    const { env, recheck } = setup();
    recheck.onUnauthorized();
    recheck.onUnauthorized();
    recheck.onUnauthorized();
    expect(env.calls).toHaveLength(1);
    env.calls[0].resolve(true);
    await flush();
    expect(env.calls).toHaveLength(2);
    // 补问期间又来 401、补问又问出有效：不立即再问，排上定时
    recheck.onUnauthorized();
    env.calls[1].resolve(true);
    await flush();
    expect(env.calls).toHaveLength(2);
    expect(recheck.snapshot()).toMatchObject({ pending: true, hasTimer: true, retries: 1 });
    jest.advanceTimersByTime(15_000);
    expect(env.calls).toHaveLength(3);
    // 这次期间没有新 401：有了结论
    env.calls[2].resolve(true);
    await flush();
    expect(env.calls).toHaveLength(3);
    expect(recheck.snapshot()).toMatchObject({ pending: false, tailUsed: false, retries: 0, hasTimer: false });
  });

  it('补问期间一直来 401、一直问出有效：问的次数跟着 401 走，401 停了就停', async () => {
    const { env, recheck } = setup();
    let unauthorized = 1;
    recheck.onUnauthorized();
    for (let i = 0; i < 10; i += 1) {
      const last = env.calls[env.calls.length - 1];
      recheck.onUnauthorized();
      unauthorized += 1;
      last.resolve(true);
      await flush();
      jest.advanceTimersByTime(15_000);
    }
    // 401 停了：剩下的都问出有效
    for (let i = 0; i < 5; i += 1) {
      env.calls[env.calls.length - 1].resolve(true);
      await flush();
      jest.advanceTimersByTime(60_000);
    }
    const n = env.calls.length;
    expect(n).toBeLessThanOrEqual(unauthorized + 3);
    jest.advanceTimersByTime(600_000);
    await flush();
    expect(env.calls).toHaveLength(n);
    expect(recheck.snapshot().hasTimer).toBe(false);
    // 最后那个 401 之后还没有校验过：最多欠一次回前台的，问完就结束
    if (recheck.snapshot().pending) {
      expect(recheck.snapshot().onForeground).toBe(true);
      recheck.onForeground();
      expect(env.calls).toHaveLength(n + 1);
      env.calls[n].resolve(true);
      await flush();
    }
    expect(recheck.snapshot()).toMatchObject({ pending: false, hasTimer: false });
    recheck.onForeground();
    jest.advanceTimersByTime(600_000);
    expect(env.calls.length).toBeLessThanOrEqual(n + 1);
  });

  it('定时重问复用了更早开始的回前台校验：按那次开始时的 401 次数判断（第十六轮 P2）', async () => {
    const { env, recheck, startValidation } = setup();
    recheck.onUnauthorized();
    env.calls[0].resolve(false);
    await flush();
    expect(recheck.snapshot().hasTimer).toBe(true);
    // 回前台复验开始（这时收到过 1 次 401），服务器查出有效，响应慢
    void startValidation();
    // 之后凭证真失效，又来 401（排着定时，不立即问）
    recheck.onUnauthorized();
    jest.advanceTimersByTime(15_000);
    // 定时到了：复用进行中的那次
    expect(env.calls).toHaveLength(2);
    env.calls[1].resolve(true);
    await flush();
    // 那次的「有效」是第二个 401 之前查的：不能清掉，立即补问
    expect(env.calls).toHaveLength(3);
    expect(recheck.snapshot().pending).toBe(true);
  });

  it('问的期间没有新 401：问出有效不补问', async () => {
    const { env, recheck } = setup();
    recheck.onUnauthorized();
    env.calls[0].resolve(true);
    await flush();
    expect(env.calls).toHaveLength(1);
  });

  it('问的期间又来了 401、问出失效：弹提示，不补问', async () => {
    const { env, recheck } = setup();
    recheck.onUnauthorized();
    recheck.onUnauthorized();
    env.expired = true;
    env.calls[0].resolve(true);
    await flush();
    expect(env.calls).toHaveLength(1);
    expect(recheck.snapshot().pending).toBe(false);
  });

  it('别处的校验问出有效、期间没新 401：撤掉定时、恢复次数（第十五轮 P2）', async () => {
    const { env, recheck } = setup();
    recheck.onUnauthorized();
    env.calls[0].resolve(false);
    await flush();
    expect(recheck.snapshot()).toMatchObject({ hasTimer: true, retries: 1 });
    // 回前台复验开始、结束
    const mark = recheck.markFor(env.key);
    recheck.observe(env.key, mark, true);
    expect(recheck.snapshot()).toMatchObject({ hasTimer: false, retries: 0, pending: false });
    jest.advanceTimersByTime(60_000);
    expect(env.calls).toHaveLength(1);
  });

  it('别处的校验开始以后又来了 401：它的「有效」不算', async () => {
    const { env, recheck } = setup();
    recheck.onUnauthorized();
    env.calls[0].resolve(false);
    await flush();
    const mark = recheck.markFor(env.key);
    recheck.onUnauthorized();
    recheck.observe(env.key, mark, true);
    expect(recheck.snapshot()).toMatchObject({ hasTimer: true, pending: true });
  });

  it('别处的校验没问出结论、或者是别的身份的：不动', async () => {
    const { env, recheck } = setup();
    recheck.onUnauthorized();
    env.calls[0].resolve(false);
    await flush();
    recheck.observe(env.key, recheck.markFor(env.key), false);
    recheck.observe('other\n9', 0, true);
    expect(recheck.snapshot()).toMatchObject({ hasTimer: true, retries: 1 });
  });

  it('换了身份以后旧的校验没问出结论：不给旧身份挂定时（第十五轮 neon P2-3）', async () => {
    const { env, recheck } = setup();
    recheck.onUnauthorized();
    env.key = 'u2\n2';
    env.calls[0].resolve(false);
    await flush();
    expect(recheck.snapshot()).toMatchObject({ hasTimer: false, onForeground: false, retries: 0 });
  });

  it('一批重问用完结束后，下一批 401 仍有一次立即补问（第十六轮 neon P2-2）', async () => {
    const { env, recheck } = setup();
    recheck.onUnauthorized();
    recheck.onUnauthorized();
    env.calls[0].resolve(true);
    await flush();
    // 立即补问用掉了；之后都没问出结论，重问用完
    env.calls[1].resolve(false);
    await flush();
    jest.advanceTimersByTime(15_000);
    env.calls[2].resolve(false);
    await flush();
    jest.advanceTimersByTime(15_000);
    env.calls[3].resolve(false);
    await flush();
    expect(recheck.snapshot()).toMatchObject({ pending: false, hasTimer: false, tailUsed: false });
    // 下一批：问的期间又来 401、问出有效 → 立即补问
    recheck.onUnauthorized();
    recheck.onUnauthorized();
    expect(env.calls).toHaveLength(5);
    env.calls[4].resolve(true);
    await flush();
    expect(env.calls).toHaveLength(6);
  });

  it('最后一次定时重问期间又来 401、问出的有效早于它：回前台再问一次（第十七轮 P2-2）', async () => {
    const { env, recheck } = setup();
    recheck.onUnauthorized();
    recheck.onUnauthorized();
    env.calls[0].resolve(true);
    await flush();
    // 立即补问期间又来 401，补问问出有效 → 定时
    recheck.onUnauthorized();
    env.calls[1].resolve(true);
    await flush();
    jest.advanceTimersByTime(15_000);
    // 第一次定时重问没问出结论 → 再定时
    env.calls[2].resolve(false);
    await flush();
    jest.advanceTimersByTime(15_000);
    expect(env.calls).toHaveLength(4);
    // 最后一次定时重问期间凭证失效、又来 401，旧的有效晚到
    recheck.onUnauthorized();
    env.calls[3].resolve(true);
    await flush();
    jest.advanceTimersByTime(600_000);
    expect(env.calls).toHaveLength(4);
    expect(recheck.snapshot()).toMatchObject({ pending: true, onForeground: true, hasTimer: false });
    // 回前台：再问一次
    recheck.onForeground();
    expect(env.calls).toHaveLength(5);
    env.expired = true;
    env.calls[4].resolve(true);
    await flush();
    expect(recheck.snapshot()).toMatchObject({ pending: false, onForeground: false });
    recheck.onForeground();
    expect(env.calls).toHaveLength(5);
  });
});
