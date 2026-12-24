// App 上的事：操作、切到后台、回到前台
import { AppState } from 'react-native';

export interface AppHandlers {
  /** 有操作 */
  onActivity: () => void;
  /** 离开前台（下拉通知中心、来电、切走都算） */
  onHide: () => void;
  onShow: () => void;
  /** 进了后台：之后可能直接被系统关掉，不再有别的通知 */
  onExit: () => void;
}

const watching = new Set<AppHandlers>();

/** 复习页上有触摸、滚动、打字时调（网页听的是 document 上的事件，App 由页面自己报） */
export const noteReviewActivity = (): void => watching.forEach(({ onActivity }) => onActivity());

// iOS 刚启动时可能是 unknown：只把明确不在前台的当作离开（同 activeClock）
const isAway = (state: string | null | undefined) => state === 'background' || state === 'inactive';
export const isPageVisible = (): boolean => !isAway(AppState.currentState);

/** 接上这些事，返回取消的函数 */
export const watchPage = (handlers: AppHandlers): (() => void) => {
  let away = !isPageVisible();
  watching.add(handlers);
  const subscription = AppState.addEventListener('change', state => {
    const wasAway = away;
    away = isAway(state);
    // iOS 切走时先 inactive 再 background：离开只报一次
    if (away && !wasAway) handlers.onHide();
    if (state === 'background') handlers.onExit();
    if (!away && wasAway) handlers.onShow();
  });
  return () => {
    watching.delete(handlers);
    subscription.remove();
  };
};
