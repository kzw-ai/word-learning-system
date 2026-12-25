// 页面上的事：操作、切到后台、关页面、别的标签页改了存储
export interface PageHandlers {
  /** 有操作 */
  onActivity: () => void;
  onHide: () => void;
  onShow: () => void;
  /** 断了网又连上 */
  onOnline: () => void;
  /** 页面要关了 */
  onExit: () => void;
  /** 别的标签页改了这个键；null 是整个清空了 */
  onStorage: (key: string | null) => void;
}

/** 算作「有操作」的事件（同 TimeTracker.ACTIVITY_EVENTS） */
const ACTIVITY_EVENTS = ['mousedown', 'mousemove', 'keydown', 'scroll', 'wheel', 'touchstart'];

export const isPageVisible = (): boolean => typeof document === 'undefined' || document.visibilityState !== 'hidden';

/** 接上这些事件，返回取消的函数 */
export const watchPage = ({ onActivity, onHide, onShow, onOnline, onExit, onStorage }: PageHandlers): (() => void) => {
  if (typeof document === 'undefined') return () => undefined;
  const onVisibility = () => (isPageVisible() ? onShow() : onHide());
  const onStorageEvent = (event: StorageEvent) => {
    if (event.storageArea === window.localStorage) onStorage(event.key);
  };
  ACTIVITY_EVENTS.forEach(name => document.addEventListener(name, onActivity, true));
  document.addEventListener('visibilitychange', onVisibility);
  window.addEventListener('pagehide', onExit);
  // 从往返缓存里恢复时，有的浏览器不发 visibilitychange
  window.addEventListener('pageshow', onVisibility);
  window.addEventListener('storage', onStorageEvent);
  window.addEventListener('online', onOnline);
  return () => {
    ACTIVITY_EVENTS.forEach(name => document.removeEventListener(name, onActivity, true));
    document.removeEventListener('visibilitychange', onVisibility);
    window.removeEventListener('pagehide', onExit);
    window.removeEventListener('pageshow', onVisibility);
    window.removeEventListener('storage', onStorageEvent);
    window.removeEventListener('online', onOnline);
  };
};
