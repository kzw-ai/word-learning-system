import { createForegroundWatcher } from '../useForegroundRefresh';

jest.mock('react-native', () => ({ AppState: { currentState: 'active', addEventListener: jest.fn() } }));

describe('createForegroundWatcher', () => {
  it('refreshes only after being in the background long enough', () => {
    let t = 0;
    const watch = createForegroundWatcher(1000, () => t, 'active');
    expect(watch('background')).toBe(false);
    t = 500;
    expect(watch('active')).toBe(false); // 太短
    expect(watch('background')).toBe(false);
    t = 2000;
    expect(watch('active')).toBe(true);
    t = 5000;
    expect(watch('active')).toBe(false); // 没离开过
  });

  it('does not count inactive as being away', () => {
    let t = 0;
    const watch = createForegroundWatcher(1000, () => t, 'active');
    expect(watch('inactive')).toBe(false);
    t = 5000;
    expect(watch('active')).toBe(false);
  });

  it('counts from the first background, not from later background events', () => {
    let t = 0;
    const watch = createForegroundWatcher(1000, () => t, 'active');
    watch('background');
    t = 800;
    watch('background'); // 安卓有时连发
    t = 1200;
    expect(watch('active')).toBe(true);
  });

  it('treats starting in the background as away', () => {
    let t = 0;
    const watch = createForegroundWatcher(1000, () => t, 'background');
    t = 1500;
    expect(watch('active')).toBe(true);
  });

  it('refreshes after a short trip to the background that crossed midnight', () => {
    let t = 0;
    let day = '2026-12-19';
    const watch = createForegroundWatcher(1000, () => t, 'active', () => day);
    watch('background');
    t = 200;
    day = '2026-12-20';
    expect(watch('active')).toBe(true);
    // 同一天再短暂切出去：不重取
    watch('background');
    t = 400;
    expect(watch('active')).toBe(false);
  });

  it('refreshes when midnight passed in the foreground and the trip to the background was short', () => {
    // 23:59 停在页面上到 00:01，再切出去十秒回来：离开和回来是同一天，但屏幕上是昨天取的
    let t = 0;
    let day = '2026-12-19';
    const watch = createForegroundWatcher(1000, () => t, 'active', () => day);
    day = '2026-12-20';
    t = 100;
    watch('background');
    t = 200;
    expect(watch('active')).toBe(true);
    watch('background');
    t = 300;
    expect(watch('active')).toBe(false);
  });

  it('follows the day the page says its data is from', () => {
    // 页面跨日后自己重新加载过（今天的数）：短暂切出去回来不再重取；页面没取到过（null）就重取
    let t = 0;
    let day = '2026-12-19';
    let shown: string | null = '2026-12-19';
    const watch = createForegroundWatcher(1000, () => t, 'active', () => day, () => shown);
    day = '2026-12-20';
    shown = '2026-12-20';
    watch('background');
    t = 100;
    expect(watch('active')).toBe(false);
    shown = null;
    watch('background');
    t = 200;
    expect(watch('active')).toBe(true);
  });

  it('retries on a short trip after a same-day refresh failed', () => {
    // 当天取到过；离开够久回来重取失败（页面报 null）；网络恢复后短暂切出去回来要接着重取，成功后才停
    let t = 0;
    const day = '2026-12-20';
    let shown: string | null = day;
    const watch = createForegroundWatcher(1000, () => t, 'active', () => day, () => shown);
    watch('background');
    t = 5000;
    expect(watch('active')).toBe(true);
    shown = null;
    watch('background');
    t = 5100;
    expect(watch('active')).toBe(true);
    shown = day;
    watch('background');
    t = 5200;
    expect(watch('active')).toBe(false);
  });
});
