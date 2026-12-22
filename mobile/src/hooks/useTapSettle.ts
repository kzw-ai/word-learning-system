import { useCallback, useEffect, useRef } from 'react';
import type { GestureResponderEvent } from 'react-native';

// 连点两下的间隔一般在 0.3 秒以内；隔得久一点的就是要继续
export const TAP_SETTLE_MS = 500;

const now = () => performance.now();

/**
 * 同一个位置的按钮刚换成另一个按钮（Check 变成 Continue、Continue 变成小结的 Next word、「看完整对比」变成 Done）：
 * 连点两下时第二下会落在新按钮上，还没看到反馈就过去了。换上以后的片刻里不收点按（同网页 useClickSettle）。
 * shown：新按钮现在在不在屏幕上。返回的函数把按钮的 onPress 包一层。
 */
export const useTapSettle = (shown: boolean) => {
  // 按钮不在屏幕上、刚换上来还没来得及记时间：都当作刚出现，不收
  const shownAt = useRef(Infinity);
  useEffect(() => {
    shownAt.current = shown ? now() : Infinity;
  }, [shown]);
  return useCallback((run: () => void) => () => {
    if (now() - shownAt.current >= TAP_SETTLE_MS) run();
  }, []);
};

// 主次按钮、顶栏按钮上一次收下的点按（不分哪个按钮、哪个页面）。at：处理它的时刻；touchedAt：手指点下的系统时间，读屏器的点击没有
let lastPress: { at: number; touchedAt?: number } = { at: -Infinity };

/**
 * 各页的主次按钮都在屏幕底部同一处，返回都在左上角：连点两下的第二下会落在新页的按钮上，那一页还没看到就过去了
 * （小结点 Back to home，又点中首页的 Learn a new word）。离上一次点按不到半秒、按钮又是在那之后才出现的，不收
 * （同网页 useCarriedClickGuard）。只按「刚出现」算的话，页面打开得慢时学习者的第一下也会被吞掉。
 */
export const useCarriedTapGuard = () => {
  // 刚换上来还没来得及记时间：当作刚出现
  const mountedAt = useRef(Infinity);
  useEffect(() => {
    mountedAt.current = now();
  }, []);
  return useCallback((run: () => void) => (event?: GestureResponderEvent) => {
    // 读屏器、键盘的点击没有触摸时间，有的给 0：按处理的时刻算
    const press = { at: now(), touchedAt: event?.nativeEvent?.timestamp || undefined };
    // 间隔按手指点下的时间算：新页正在渲染时点按要排队，等轮到处理可能已经过了一秒多
    const gap = press.touchedAt !== undefined && lastPress.touchedAt !== undefined
      ? press.touchedAt - lastPress.touchedAt
      : press.at - lastPress.at;
    if (mountedAt.current > lastPress.at && gap < TAP_SETTLE_MS) return;
    lastPress = press;
    run();
  }, []);
};
