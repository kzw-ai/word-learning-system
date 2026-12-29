import { useEffect, useRef } from 'react';

/**
 * 撤不回来的删除做完以后，焦点去哪儿（删账号、访客删数据）：
 * - 删好了：移到「已经删了」那一页的内容上，读屏器从标题念起。不移的话原来的按钮没了，焦点掉到页面最外层，一个字也不念
 * - 没删成：还给刚才那个按钮，键盘可以直接再按一次。转圈时按钮禁用，焦点已经掉了；出错的话由 role="alert" 念。
 *   人已经把焦点移到别处的不抢
 */
export const useDeletionFocus = ({ deleted, failed }: { deleted: boolean; failed: boolean }) => {
  const doneRef = useRef<HTMLElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (deleted) doneRef.current?.focus({ preventScroll: true });
  }, [deleted]);
  useEffect(() => {
    if (failed && (!document.activeElement || document.activeElement === document.body)) buttonRef.current?.focus({ preventScroll: true });
  }, [failed]);
  return { doneRef, buttonRef };
};
