// 题目里的小按钮（Write it instead、Show me、Type instead）点了以后，它原来的位置换上了别的：手写格、挪过来的另一个按钮。
// 连点两下的第二下就落在那上面（同网页 useClickSettle.ts 的 noteClick、useCarriedPress）。
// 主次按钮之间另有 useCarriedTapGuard；这里只认同一处的：点完别处马上动笔写的，一笔都不能丢
import { useCallback, useEffect, useRef } from 'react';
import { TAP_SETTLE_MS } from '@/hooks/useTapSettle';

/** 连点两下落在同一处，手指会差几个点 */
const SAME_SPOT = 28;

export interface TapSpot {
  x: number;
  y: number;
}

let lastTap: { at: number; spot: TapSpot | null } = { at: -Infinity, spot: null };

/** 从按钮的 onPress 里取点在哪（整个屏幕的坐标）。读屏器、键盘的点击没有位置，是 null */
export const spotOf = (event?: { nativeEvent?: { pageX?: number; pageY?: number } }): TapSpot | null => {
  const { pageX, pageY } = event?.nativeEvent ?? {};
  return typeof pageX === 'number' && typeof pageY === 'number' && (pageX !== 0 || pageY !== 0) ? { x: pageX, y: pageY } : null;
};

/** 收下一次点按，记一笔 */
export const noteTap = (spot: TapSpot | null): void => {
  lastTap = { at: performance.now(), spot };
};

/** 返回一个函数：这一下是不是同一处连点的第二下，落在了刚换上来的东西上。用在换上来的那个里面 */
export const useCarriedTap = (): ((spot: TapSpot | null) => boolean) => {
  // 刚换上来还没来得及记时间：当作刚出现
  const mountedAt = useRef(Infinity);
  useEffect(() => {
    mountedAt.current = performance.now();
  }, []);
  return useCallback(spot => {
    const { at, spot: before } = lastTap;
    return spot !== null && before !== null && mountedAt.current > at && performance.now() - at < TAP_SETTLE_MS
      && Math.hypot(spot.x - before.x, spot.y - before.y) <= SAME_SPOT;
  }, []);
};
