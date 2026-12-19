// 补传停下以后在前台隔一会儿再试（见 AnswerOutboxFlusher）。抽出来便于单测。
import type { FlushResult } from './answerOutbox';

// 补传停下（网络不好、服务器暂时出错）以后，App 在前台时隔一会儿再试：学习者一直在前台、不切前后台的话，
// 也不至于等到下次打开才补。最后一档之后按它的间隔一直试，传空了从头算
export const OUTBOX_RETRY_DELAYS_MS = [30_000, 60_000, 120_000, 300_000];

type Options = {
  /** 补传一轮 */
  flush: () => Promise<FlushResult>;
  /** App 现在在不在前台 */
  isActive: () => boolean;
};

/**
 * 返回控制器：trigger 立刻补传一轮（启动、回前台时，重新从第一档算）；nudge 有新的待传作答时，
 * 还没定时的话按第一档定一次（已经在等的不动，不会每题都把间隔重置）；pause 停掉定时（切到后台）；dispose 停用
 */
export const createOutboxRetryLoop = ({ flush, isActive }: Options) => {
  let disposed = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let failures = 0;
  const clearTimer = () => {
    if (timer) clearTimeout(timer);
    timer = null;
  };
  const run = () => {
    clearTimer();
    void flush()
      .then(result => {
        if (disposed) return;
        if (result === 'done') {
          failures = 0;
          return;
        }
        if (!isActive() || timer) return;
        const delay = OUTBOX_RETRY_DELAYS_MS[Math.min(failures, OUTBOX_RETRY_DELAYS_MS.length - 1)];
        failures += 1;
        timer = setTimeout(() => {
          timer = null;
          if (!disposed && isActive()) run();
        }, delay);
      })
      .catch(() => undefined);
  };
  return {
    trigger: () => {
      if (disposed) return;
      failures = 0;
      run();
    },
    nudge: () => {
      if (disposed || timer || !isActive()) return;
      timer = setTimeout(() => {
        timer = null;
        if (!disposed && isActive()) run();
      }, OUTBOX_RETRY_DELAYS_MS[0]);
    },
    pause: clearTimer,
    dispose: () => {
      disposed = true;
      clearTimer();
    },
  };
};
