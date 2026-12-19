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
});
