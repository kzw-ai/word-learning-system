// 对应网页版 src/lib/activeClock.ts：网页按页面可见性，App 按 AppState。
// 前台时钟：只在 App 处于前台（active）时走。两次读数之差就是这段时间里 App 在前台的时长，
// 切到别的应用、锁屏、接电话的那段不算。单题用时用它（巩固期排期按平均用时给间隔打折，
// 以前切走一会儿回来再答，这道题就成了「很慢」）。
// 用单调时钟（performance.now）：设备校时、手动改时间不会让读数倒退或跳变
import { AppState, type AppStateStatus } from 'react-native';

export interface ActiveClock {
  /** 读数（毫秒）。只用来算两次读数之差，不是钟点 */
  read: () => number;
  /** App 离开前台 */
  away: () => void;
  /** App 回到前台 */
  back: () => void;
}

/** 纯逻辑，便于测试：now 是单调的毫秒时钟 */
export function createActiveClock(now: () => number, startAway = false): ActiveClock {
  let awayTotal = 0;
  let awaySince: number | null = startAway ? now() : null;
  return {
    read: () => {
      const t = now();
      return t - awayTotal - (awaySince !== null ? t - awaySince : 0);
    },
    away: () => {
      if (awaySince === null) awaySince = now();
    },
    back: () => {
      if (awaySince === null) return;
      awayTotal += Math.max(0, now() - awaySince);
      awaySince = null;
    },
  };
}

const monotonic = (): number =>
  typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now();

let clock: ActiveClock | null = null;

/** 前台时钟的读数（毫秒）。第一次读的时候开始监听 AppState */
export const activeNow = (): number => {
  if (!clock) {
    // iOS 刚启动时可能是 unknown：只把明确在后台的当作离开
    const state = AppState.currentState;
    const c = createActiveClock(monotonic, state === 'background' || state === 'inactive');
    // inactive 也算离开（同 TimeTracker.handleAppState）：iOS 下拉通知中心、来电界面、多任务切换器
    AppState.addEventListener('change', (next: AppStateStatus) => {
      if (next === 'active') c.back();
      else c.away();
    });
    clock = c;
  }
  return clock.read();
};
