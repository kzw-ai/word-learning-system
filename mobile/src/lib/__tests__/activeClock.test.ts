import { createActiveClock } from '../activeClock';

describe('createActiveClock', () => {
  const fakeTime = (start = 1000) => {
    let t = start;
    return { now: () => t, advance: (ms: number) => { t += ms; } };
  };

  it('一直在前台时读数随时间走', () => {
    const time = fakeTime();
    const clock = createActiveClock(time.now);
    const start = clock.read();
    time.advance(3000);
    expect(clock.read() - start).toBe(3000);
  });

  it('离开前台的时间不算：前台 3 秒、后台 16 秒、前台 2 秒是 5 秒', () => {
    const time = fakeTime();
    const clock = createActiveClock(time.now);
    const start = clock.read();
    time.advance(3000);
    clock.away();
    time.advance(16000);
    clock.back();
    time.advance(2000);
    expect(clock.read() - start).toBe(5000);
  });

  it('还在后台时读数停住', () => {
    const time = fakeTime();
    const clock = createActiveClock(time.now);
    const start = clock.read();
    time.advance(1000);
    clock.away();
    time.advance(10000);
    expect(clock.read() - start).toBe(1000);
  });

  it('重复的离开、回来不重复扣', () => {
    const time = fakeTime();
    const clock = createActiveClock(time.now);
    const start = clock.read();
    clock.away();
    time.advance(4000);
    clock.away();
    time.advance(4000);
    clock.back();
    clock.back();
    time.advance(1000);
    expect(clock.read() - start).toBe(1000);
  });

  it('启动时就在后台：回来之前不走', () => {
    const time = fakeTime();
    const clock = createActiveClock(time.now, true);
    const start = clock.read();
    time.advance(5000);
    expect(clock.read() - start).toBe(0);
    clock.back();
    time.advance(2000);
    expect(clock.read() - start).toBe(2000);
  });
});
