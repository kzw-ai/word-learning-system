import { TAP_SETTLE_MS, useTapSettle } from '../useTapSettle';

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

  it('按钮撤下再换上来，重新算', () => {
    const run = jest.fn();
    useTapSettle(true);
    t += 5000;
    useTapSettle(false);
    useTapSettle(true)(run)();
    expect(run).not.toHaveBeenCalled();
  });
});
