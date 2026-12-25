import { useEffect, useRef, type ComponentRef, type RefObject } from 'react';
import { AccessibilityInfo, type View } from 'react-native';
import { focusMovesIn, screenReaderOn } from '@/lib/screenReader';

/** View、Text 的 ref 都是它 */
type Target = ComponentRef<typeof View>;

/**
 * 等多久再移：新内容要先排好版。点完按钮，iOS 自己也会找一次焦点（按钮还在就留在上面，不在了就跳到左上角），
 * 要排在它后面，不然移过去又被带走
 */
const SETTLE_MS = 500;

/** 读屏开着时，把焦点移到 find 找到的地方，从那里往下念；没开时什么也不做。返回的函数取消还没移的 */
export const focusReader = (find: () => Target | null | undefined): (() => void) => {
  if (!screenReaderOn()) return () => undefined;
  focusMovesIn(SETTLE_MS);
  const timer = setTimeout(() => {
    const target = find();
    if (target) AccessibilityInfo.sendAccessibilityEvent(target, 'focus');
  }, SETTLE_MS);
  return () => clearTimeout(timer);
};

/**
 * 换了一题、一步、一页：读屏焦点移到新内容开头。不移的话它停在刚点的按钮上，或者跳到左上角的关闭，新内容一个字也不念。
 * content：现在是哪一份内容，变了才移，null 是还没有内容。ref 挂在新内容开头那个能念的（标题、大字的词）；页面自己有 ref 时传 target
 */
export function useReaderFocus(content: string | null, target?: RefObject<Target | null>): RefObject<Target | null> {
  const own = useRef<Target>(null);
  const ref = target ?? own;
  useEffect(() => (content === null ? undefined : focusReader(() => ref.current)), [content, ref]);
  return ref;
}
