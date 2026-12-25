import { useEffect } from 'react';
import { APP_SHELL_ID } from '@/src/lib/appShell';

const LINE = 48;
const KEYS: Record<string, (page: number, all: number) => number> = {
  ArrowDown: () => LINE, ArrowUp: () => -LINE, PageDown: page => page, PageUp: page => -page, ' ': page => page,
  Home: (_, all) => -all, End: (_, all) => all,
};

/** 内容区。有弹层时不滚它底下的页面 */
const scroller = () => (document.querySelector('[role="dialog"], [role="alertdialog"]')
  ? null : document.querySelector<HTMLElement>('[data-screen-scroll]'));

/**
 * 电脑上应用是窗口中间的一个面板，内容在面板里滚：鼠标停在面板外面时滚轮没有反应，还没点过面板时翻页键也没有。
 * 这两种都交给面板里的内容区，和整页滚动的网页一样用
 */
export const useStageScroll = () => {
  useEffect(() => {
    const onWheel = (event: WheelEvent) => {
      // ctrl 加滚轮是缩放
      if (event.ctrlKey || !(event.target instanceof Element) || event.target.closest(`#${APP_SHELL_ID}, [role="dialog"], [role="alertdialog"]`)) return;
      const area = scroller();
      area?.scrollBy({ top: event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? area.clientHeight : 1) });
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.target !== document.body || event.ctrlKey || event.metaKey || event.altKey || !(event.key in KEYS)) return;
      // 空格在学习页是发音：等各页的快捷键处理完，没人用才滚
      setTimeout(() => {
        const area = scroller();
        if (event.defaultPrevented || !area) return;
        const step = KEYS[event.key](area.clientHeight * 0.85, area.scrollHeight);
        area.scrollBy({ top: event.key === ' ' && event.shiftKey ? -step : step });
      });
    };
    window.addEventListener('wheel', onWheel, { passive: true });
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('wheel', onWheel);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, []);
};
