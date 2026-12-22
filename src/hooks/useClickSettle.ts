import { useCallback, useEffect, useRef, useState } from 'react';

// 连点两下的间隔一般在 0.3 秒以内，系统认双击最长到 0.5 秒；回车连着误按更快，隔得久一点的就是要继续
const CLICK_MS = 500;
const KEY_MS = 250;

/**
 * 同一个位置的按钮刚换成另一个按钮（Check 变成 Continue、「看完整对比」变成 Done、Continue 变成小结的 Next word）：
 * 连点两下时第二下会落在新按钮上，还没看到反馈就过去了。换上以后的片刻里不收点按。
 * shown：新按钮现在在不在屏幕上。返回的函数给出按钮的 onClick 和 aria-disabled
 * （看上去不变，读屏器和测试脚本知道这一刻点了没用）。
 */
export const useClickSettle = (shown: boolean) => {
  const [settled, setSettled] = useState(false);
  // 按钮不在屏幕上、刚换上来还没来得及记时间：都当作刚出现，不收
  const shownAt = useRef(Infinity);
  useEffect(() => {
    if (!shown) {
      shownAt.current = Infinity;
      setSettled(false);
      return;
    }
    shownAt.current = performance.now();
    const timer = setTimeout(() => setSettled(true), CLICK_MS);
    return () => clearTimeout(timer);
  }, [shown]);

  return useCallback((run: () => void) => ({
    'aria-disabled': settled ? undefined : true,
    onClick: (event: React.MouseEvent) => {
      // 键盘按出来的点击（包括快捷键替学习者点的）detail 是 0
      if (settled || (event.detail === 0 && performance.now() - shownAt.current >= KEY_MS)) run();
    }
  }), [settled]);
};
