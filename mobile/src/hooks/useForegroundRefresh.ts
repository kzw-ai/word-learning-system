import { useEffect, useState } from 'react';
import { AppState } from 'react-native';
import { todayReviewKey } from '@/lib/reviewDay';

/** 切到后台多久再回来就重取（到期数、推荐、看板）：短暂切出去看一眼不必重取 */
export const FOREGROUND_REFRESH_AFTER_MS = 3 * 60 * 1000;

/**
 * 判断回到前台时要不要重取（纯函数，便于测试）。只把 background 算离开：
 * inactive（下拉控制中心、来电横幅、iOS 切 App 的过渡）很短，不算。
 * 离开够久，或者离开期间过了午夜（复习日变了，23:59 切出去 00:01 回来）都重取：昨天取的到期列表不含今天到期的
 */
export function createForegroundWatcher(
  minAwayMs: number,
  now: () => number,
  startState: string | null | undefined,
  dayKey: () => string = todayReviewKey
) {
  let awayAt: number | null = startState === 'background' ? now() : null;
  let awayDay: string | null = startState === 'background' ? dayKey() : null;
  return (next: string): boolean => {
    if (next === 'background') {
      if (awayAt === null) {
        awayAt = now();
        awayDay = dayKey();
      }
      return false;
    }
    if (next !== 'active') return false;
    const due = awayAt !== null && (now() - awayAt >= minAwayMs || dayKey() !== awayDay);
    awayAt = null;
    awayDay = null;
    return due;
  };
}

/**
 * 首页、今日复习、看板只在打开时取数：手机上常驻后台，第二天回来看到的还是昨天的到期数和推荐。
 * 返回一个计数，离开够久再回到前台时加一；放进取数 effect 的依赖，或者监听它重取。
 */
export function useForegroundRefresh(minAwayMs = FOREGROUND_REFRESH_AFTER_MS): number {
  const [key, setKey] = useState(0);
  useEffect(() => {
    const watch = createForegroundWatcher(minAwayMs, Date.now, AppState.currentState);
    const sub = AppState.addEventListener('change', next => {
      if (watch(next)) setKey(k => k + 1);
    });
    return () => sub.remove();
  }, [minAwayMs]);
  return key;
}
