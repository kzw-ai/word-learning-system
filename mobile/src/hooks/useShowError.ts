import { useEffect, type ComponentRef, type RefObject } from 'react';
import { Keyboard, type ScrollView, type TextInput, type View } from 'react-native';

/** 露出来以后离上下边留多少 */
const CLEAR = 8;

/**
 * 页面里的一块全看得见时是 null，不然滚到哪。top：它在内容里的位置；at：现在滚到哪；room：看得见的有多高。
 * 比看得见的还高时先保住下边（说明写在最下面）
 */
export const scrollToReveal = (top: number, height: number, at: number, room: number): number | null => {
  const bottom = top + height + CLEAR;
  if (bottom > at + room) return Math.round(bottom - room);
  return top - CLEAR < at ? Math.max(0, Math.round(top - CLEAR)) : null;
};

/**
 * 表单里出错的一格有光标时，把它连同下面的说明滚进来：光标本来就在这一格的话系统不会滚，
 * 说明藏在按钮、键盘后面，只看到一圈红框。键盘还没弹出来的，弹出来以后再看一次。
 * 几格一起标错时光标马上移到第一处，移走的消息晚到：真要滚时再问一次光标还在不在，不然页面被原来那一格带走
 */
export const useShowError = (field: RefObject<ComponentRef<typeof View> | null>, input: RefObject<ComponentRef<typeof TextInput> | null>, scroll: RefObject<ComponentRef<typeof ScrollView> | null> | undefined, wrong: boolean) => {
  useEffect(() => {
    if (!wrong || !scroll) return;
    let frame = 0;
    const show = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const [part, page, inner] = [field.current, scroll.current, scroll.current?.getInnerViewRef?.()].map(node => node?.getBoundingClientRect?.());
        if (!part || !page || !inner || !input.current?.isFocused()) return;
        const y = scrollToReveal(part.top - inner.top, part.height, page.top - inner.top, page.height);
        if (y !== null) scroll.current?.scrollTo({ y, animated: true });
      });
    };
    show();
    const sub = Keyboard.addListener('keyboardDidShow', show);
    return () => {
      cancelAnimationFrame(frame);
      sub.remove();
    };
  }, [wrong, field, input, scroll]);
};
