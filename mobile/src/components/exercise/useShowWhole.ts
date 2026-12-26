import { useEffect, type ComponentRef, type RefObject } from 'react';
import type { ScrollView, View } from 'react-native';

/** 露全以后和底栏之间留多少 */
const CLEAR = 8;

/**
 * 从头看时，页面里的一块露不全要滚下去多少；放得下是 0。top：它在内容里的位置；room：看得见的有多高。
 * 差得远（系统字号调大）时也是 0：滚下去题目就看不见了，从头看，自己往下滚
 */
export const scrollToShow = (top: number, height: number, room: number): number => {
  const by = Math.round(top + height + CLEAR - room);
  return by > 0 && by <= room / 4 ? by : 0;
};

/**
 * 写字题出来时，句子和英文都折两行的话，矮屏上格子下边和「Show me」在底栏后面（同网页 FillAnswer）：滚到刚好露全。
 * 格子上手指拖不动页面，不滚的话初学者不知道下面还有按钮。turn 变了滚一次，null 不滚
 */
export const useShowWhole = (block: RefObject<ComponentRef<typeof View> | null>, scroll: RefObject<ComponentRef<typeof ScrollView> | null>, turn: string | null) => {
  useEffect(() => {
    if (turn === null) return;
    // 换题时先回到顶上，再滚：排在它后面
    const frame = requestAnimationFrame(() => {
      const [part, page, inner] = [block.current, scroll.current, scroll.current?.getInnerViewRef?.()].map(node => node?.getBoundingClientRect?.());
      if (!part || !page || !inner) return;
      // 和内容的顶边比，正滚着也量得准
      const y = scrollToShow(part.top - inner.top, part.height, page.height);
      if (y > 0) scroll.current?.scrollTo({ y, animated: false });
    });
    return () => cancelAnimationFrame(frame);
  }, [turn, block, scroll]);
};
