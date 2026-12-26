import { getLocalWithRetry, setLocalWithRetry } from './storage';

export interface DeviceRecord<T> {
  /** 现在的值。还没从本机读回来、没存过、存的内容认不出时是 null */
  get: () => T | null;
  set: (value: T) => void;
  /** 本机存着的读回来了没有（读不出也算有了结果）。还没读回来时 null 不等于没存过 */
  loaded: () => boolean;
  /** 读回来了、改了都通知 */
  subscribe: (listener: () => void) => () => void;
}

/**
 * 这台设备上记着的一小份东西。网页的 localStorage 当场就读得到，AsyncStorage 要等：打开 App 时读进内存，之后都从内存读。
 * 读回来以前已经改过的，以改的为准。存不进去时这次打开期间仍然算数
 */
export const deviceRecord = <T>(key: string, parse: (raw: string) => T | null, print: (value: T) => string = String): DeviceRecord<T> => {
  let value: T | null = null;
  let changedHere = false;
  let loaded = false;
  const listeners = new Set<() => void>();
  const notify = () => Array.from(listeners).forEach(listener => listener());
  void getLocalWithRetry(key).then(raw => {
    if (!changedHere && raw !== null) value = parse(raw);
    loaded = true;
    notify();
  });
  return {
    get: () => value,
    set: next => {
      value = next;
      changedHere = true;
      notify();
      void setLocalWithRetry(key, print(next));
    },
    loaded: () => loaded,
    subscribe: listener => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
};
