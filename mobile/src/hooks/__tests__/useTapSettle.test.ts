import { TAP_SETTLE_MS, useCarriedTapGuard, useTapSettle } from '../useTapSettle';

// 只测这段逻辑：把 React 的几个 hook 换成最小的实现，每次「渲染」就是调一次
let mockRefs: { current: unknown }[] = [];
let mockAt = 0;
let mockLastShown: unknown;
jest.mock('react', () => ({
  useRef: (initial: unknown) => (mockRefs[mockAt] ??= { current: initial }),
  useCallback: (fn: unknown) => fn,
  useEffect: (effect: () => void, [shown]: unknown[]) => {
    if (shown !== mockLastShown) {
      mockLastShown = shown;
      effect();
    }
  },
}));

describe('useTapSettle', () => {
  let t = 1000;
  let spy: jest.SpyInstance;
  beforeEach(() => {
    mockRefs = [];
    mockAt = 0;
    mockLastShown = undefined;
    t = 1000;
    spy = jest.spyOn(performance, 'now').mockImplementation(() => t);
  });
  afterEach(() => spy.mockRestore());

  it('按钮换上来的片刻里不收点按，过了就收', () => {
    const run = jest.fn();
    useTapSettle(false)(run)();
    t += 5000;
    expect(run).not.toHaveBeenCalled(); // 不在屏幕上

    const press = useTapSettle(true)(run);
    press();
    t += TAP_SETTLE_MS - 1;
    press();
    expect(run).not.toHaveBeenCalled(); // 连点的第二下
    t += 1;
    press();
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('连点两下，第二下落在这之后才出现的按钮上：不收；同一个按钮、隔得久的照常收', () => {
    const first = jest.fn();
    const second = jest.fn();
    mockLastShown = null; // 没有依赖的 useEffect 也要跑一次
    const pressFirst = useCarriedTapGuard()(first);
    pressFirst(); // 页面刚打开，之前没点过：第一下照常收
    expect(first).toHaveBeenCalledTimes(1);
    t += 100;
    pressFirst(); // 同一个按钮：由它自己决定连点怎么办
    expect(first).toHaveBeenCalledTimes(2);

    t += 100; // 换页，新页的按钮这时才出现
    mockRefs = [];
    mockLastShown = null;
    const pressSecond = useCarriedTapGuard()(second);
    t += 100;
    pressSecond();
    expect(second).not.toHaveBeenCalled();
    t += TAP_SETTLE_MS - 200;
    pressSecond();
    expect(second).toHaveBeenCalledTimes(1);
  });

  it('间隔按手指点下的时间算：新页渲染时点按排队，处理得晚也算连点', () => {
    const touch = (timestamp: number) => ({ nativeEvent: { timestamp } }) as any;
    const second = jest.fn();
    t += 60_000;
    mockLastShown = null;
    useCarriedTapGuard()(jest.fn())(touch(1000));
    t += 100;
    mockRefs = [];
    mockLastShown = null;
    const pressSecond = useCarriedTapGuard()(second);
    t += 1500; // 点下只隔 0.2 秒，轮到处理时已经过了 1.6 秒
    pressSecond(touch(1200));
    expect(second).not.toHaveBeenCalled();
    pressSecond(touch(1000 + TAP_SETTLE_MS));
    expect(second).toHaveBeenCalledTimes(1);
  });

  it('触摸时间是 0（读屏器的点击）：按处理的时刻算，不会一直不收', () => {
    const touch = (timestamp: number) => ({ nativeEvent: { timestamp } }) as any;
    const second = jest.fn();
    t += 60_000;
    mockLastShown = null;
    useCarriedTapGuard()(jest.fn())(touch(50_000));
    t += 100;
    mockRefs = [];
    mockLastShown = null;
    const pressSecond = useCarriedTapGuard()(second);
    t += TAP_SETTLE_MS;
    pressSecond(touch(0));
    expect(second).toHaveBeenCalledTimes(1);
  });

  it('按钮撤下再换上来，重新算', () => {
    const run = jest.fn();
    useTapSettle(true);
    t += 5000;
    useTapSettle(false);
    useTapSettle(true)(run)();
    expect(run).not.toHaveBeenCalled();
  });
});
