import { useCallback, useEffect, useRef } from 'react';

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
