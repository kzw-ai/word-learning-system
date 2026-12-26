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

// 主次按钮、顶栏按钮、分组列表的行、标签栏上一次收下的点击（不分哪个按钮、哪个页面）。at：处理它的时刻；clickedAt：点下的时刻；x、y：点在哪
let lastClick = { at: -Infinity, clickedAt: -Infinity, x: 0, y: 0 };
/** 连点两下落在同一处，手指会差几个像素 */
const SAME_SPOT_PX = 24;
/** 收下一次点击，记一笔。题目里的蓝字小按钮不拦点按，但要记：换出来的手写格不能把第二下当成一笔（useCarriedPress） */
export const noteClick = (event: React.MouseEvent) => {
  lastClick = { at: performance.now(), clickedAt: event.timeStamp, x: event.clientX, y: event.clientY };
};

/**
 * 各页的主次按钮都在屏幕底部同一处，返回都在左上角：换页很快时，连点两下的第二下落在新页的按钮上，那一页还没看到就过去了
 * （自评页连点 Continue 会跳过下一页，搭配页会跳过例句页，连点返回会一路退到首页）。离上一次点击不到半秒、按钮又是在那之后才出现的，不收。
 * 只按「刚出现」算的话，页面打开得慢时学习者的第一下也会被吞掉。
 * 标签栏也在屏幕底部，上一页的主按钮连点两下，第二下会落在标签上，人就到了别的页。
 * 给按钮的 onClick 包一层。type=submit、链接没有 onClick 也要包：不收时拦下提交、跳转，收下时记一笔。
 */
export const useCarriedClickGuard = <E extends HTMLElement = HTMLButtonElement>(onClick?: React.MouseEventHandler<E>) => {
  // 刚换上来还没来得及记时间：当作刚出现
  const mountedAt = useRef(Infinity);
  useEffect(() => {
    mountedAt.current = performance.now();
  }, []);
  return (event: React.MouseEvent<E>) => {
    // 间隔按点下的时刻算：新页正在渲染时点击要排队，处理得晚
    const gap = event.timeStamp - lastClick.clickedAt;
    if (mountedAt.current > lastClick.at && gap < (event.detail === 0 ? KEY_MS : CLICK_MS)) {
      event.preventDefault();
      return;
    }
    noteClick(event);
    onClick?.(event);
  };
};

/**
 * 手写格刚换上来（「Write it instead」就在它底下）：连点两下的第二下会点出一个墨点；手写格旁边的小按钮重排时也会点到挪过来的那个。
 * 返回这一下是不是那第二下。只认同一处的：点完别处的按钮马上动笔写的，一笔都不能丢。
 * 键盘按出来的点击不算：它们的坐标都是 0，而按钮换掉以后焦点就不在这里了，按两下回车落不到新的上面
 */
export const useCarriedPress = () => {
  const mountedAt = useRef(Infinity);
  useEffect(() => {
    mountedAt.current = performance.now();
  }, []);
  return (event: React.MouseEvent) => !(event.type === 'click' && event.detail === 0) && mountedAt.current > lastClick.at && event.timeStamp - lastClick.clickedAt < CLICK_MS
    && Math.hypot(event.clientX - lastClick.x, event.clientY - lastClick.y) <= SAME_SPOT_PX;
};
