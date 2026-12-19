import { createOutboxRetryLoop, OUTBOX_RETRY_DELAYS_MS } from '../outboxRetry';
import type { FlushResult } from '../answerOutbox';

describe('createOutboxRetryLoop', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  const setup = (results: FlushResult[], active = { value: true }) => {
    const flush = jest.fn(() => Promise.resolve(results.length > 1 ? results.shift()! : results[0]));
    const loop = createOutboxRetryLoop({ flush, isActive: () => active.value });
    return { flush, loop, active };
  };

  it('没传完时在前台按退避间隔再试，传空了就停', async () => {
    const { flush, loop } = setup(['stopped', 'stopped', 'done']);
    loop.trigger();
    await jest.advanceTimersByTimeAsync(0);
    expect(flush).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(OUTBOX_RETRY_DELAYS_MS[0]);
    expect(flush).toHaveBeenCalledTimes(2);
    await jest.advanceTimersByTimeAsync(OUTBOX_RETRY_DELAYS_MS[1]);
    expect(flush).toHaveBeenCalledTimes(3);
    await jest.advanceTimersByTimeAsync(3_600_000);
    expect(flush).toHaveBeenCalledTimes(3);
    loop.dispose();
  });

  it('一直传不上：最后一档之后按它的间隔一直试', async () => {
    const { flush, loop } = setup(['stopped']);
    loop.trigger();
    const total = OUTBOX_RETRY_DELAYS_MS.reduce((a, b) => a + b, 0);
    await jest.advanceTimersByTimeAsync(total);
    expect(flush).toHaveBeenCalledTimes(1 + OUTBOX_RETRY_DELAYS_MS.length);
    await jest.advanceTimersByTimeAsync(OUTBOX_RETRY_DELAYS_MS[OUTBOX_RETRY_DELAYS_MS.length - 1]);
    expect(flush).toHaveBeenCalledTimes(2 + OUTBOX_RETRY_DELAYS_MS.length);
    loop.dispose();
  });

  it('切到后台停掉定时，回前台立刻补一次、从第一档重新算', async () => {
    const { flush, loop, active } = setup(['stopped']);
    loop.trigger();
    await jest.advanceTimersByTimeAsync(0);
    active.value = false;
    loop.pause();
    await jest.advanceTimersByTimeAsync(600_000);
    expect(flush).toHaveBeenCalledTimes(1);
    active.value = true;
    loop.trigger();
    await jest.advanceTimersByTimeAsync(0);
    expect(flush).toHaveBeenCalledTimes(2);
    await jest.advanceTimersByTimeAsync(OUTBOX_RETRY_DELAYS_MS[0]);
    expect(flush).toHaveBeenCalledTimes(3);
    loop.dispose();
  });

  it('补传回来时已经在后台：不定时', async () => {
    const { flush, loop, active } = setup(['stopped']);
    active.value = false;
    loop.trigger();
    await jest.advanceTimersByTimeAsync(600_000);
    expect(flush).toHaveBeenCalledTimes(1);
    loop.dispose();
  });

  it('有新的待传作答：没在等的话过第一档补传一轮；已经在等的不重置', async () => {
    const { flush, loop } = setup(['done']);
    loop.trigger();
    await jest.advanceTimersByTimeAsync(0);
    expect(flush).toHaveBeenCalledTimes(1);
    loop.nudge();
    await jest.advanceTimersByTimeAsync(OUTBOX_RETRY_DELAYS_MS[0] - 1);
    loop.nudge(); // 快到点了又来一条：不重新计时
    await jest.advanceTimersByTimeAsync(1);
    expect(flush).toHaveBeenCalledTimes(2);
    await jest.advanceTimersByTimeAsync(3_600_000);
    expect(flush).toHaveBeenCalledTimes(2);
    loop.dispose();
  });

  it('在后台时来的通知不定时', async () => {
    const { flush, loop, active } = setup(['done']);
    loop.trigger();
    await jest.advanceTimersByTimeAsync(0);
    active.value = false;
    loop.nudge();
    await jest.advanceTimersByTimeAsync(600_000);
    expect(flush).toHaveBeenCalledTimes(1);
    loop.dispose();
  });

  it('停用以后不再试', async () => {
    const { flush, loop } = setup(['stopped']);
    loop.trigger();
    await jest.advanceTimersByTimeAsync(0);
    loop.dispose();
    await jest.advanceTimersByTimeAsync(600_000);
    expect(flush).toHaveBeenCalledTimes(1);
    loop.trigger();
    expect(flush).toHaveBeenCalledTimes(1);
  });
});
