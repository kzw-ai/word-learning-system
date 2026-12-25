import { useCallback, useRef, useState, type RefObject, type SetStateAction } from 'react';

/**
 * 同 useState，多给一个 ref：改的那一刻就是新的，不等画出来。
 * 手机忙的时候，几下点按、打的字、写的笔画攒在一起处理：处理到 Check 时屏幕还是上一次画的，照它判断的话，刚选的不算、
 * 交上去的是旧答案、连点两下交两条。点按里都从 ref 读，当场判断、当场锁住；不要往后拖，拖着的时候又会被别的点按改掉
 */
export const useLatestState = <T>(initial: T | (() => T)): [T, (next: SetStateAction<T>) => void, RefObject<T>] => {
  const [value, setValue] = useState(initial);
  const latest = useRef(value);
  const set = useCallback((next: SetStateAction<T>) => {
    latest.current = typeof next === 'function' ? (next as (was: T) => T)(latest.current) : next;
    setValue(latest.current);
  }, []);
  return [value, set, latest];
};
