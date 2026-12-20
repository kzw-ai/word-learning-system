import { useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { todayReviewKey } from '@/lib/reviewDay';

/** 切到后台多久再回来就重取（到期数、推荐、看板）：短暂切出去看一眼不必重取 */
export const FOREGROUND_REFRESH_AFTER_MS = 3 * 60 * 1000;

/**
 * 判断回到前台时要不要重取（纯函数，便于测试）。只把 background 算离开：
 * inactive（下拉控制中心、来电横幅、iOS 切 App 的过渡）很短，不算。
 * 离开够久，或者复习日已经不是上次取数那天，都重取：昨天取的到期列表不含今天到期的。
 * 日期跟「上次取数」（建立时、上次要求重取时）比，不跟离开那一刻比：23:59 停在前台到 00:01、
 * 再切出去十秒回来，离开和回来是同一天，但屏幕上还是昨天的数。
 * shownDayOf：页面自己记着屏幕上的数是哪天取的（主动重新加载过）就传进来，按它比；没取到过、上次重取失败（null）也重取
 */
export function createForegroundWatcher(
  minAwayMs: number,
  now: () => number,
  startState: string | null | undefined,
  dayKey: () => string = todayReviewKey,
  shownDayOf?: () => string | null
) {
  let awayAt: number | null = startState === 'background' ? now() : null;
  let shownDay = dayKey();
  return (next: string): boolean => {
    if (next === 'background') {
      if (awayAt === null) awayAt = now();
      return false;
    }
    if (next !== 'active') return false;
    const today = dayKey();
    const due = awayAt !== null && (now() - awayAt >= minAwayMs || today !== (shownDayOf ? shownDayOf() : shownDay));
    awayAt = null;
    if (due) shownDay = today;
    return due;
  };
}

/**
 * 首页、今日复习、看板只在打开时取数：手机上常驻后台，第二天回来看到的还是昨天的到期数和推荐。
 * 返回一个计数，离开够久再回到前台时加一；放进取数 effect 的依赖，或者监听它重取。
 * shownDayOf：页面屏幕上的数据是哪天取的；上次重取失败、或者没取到过就返回 null（回前台接着重取）。
 * 每次渲染可以传新的函数，按最近一次的算
 */
export function useForegroundRefresh(
  minAwayMs = FOREGROUND_REFRESH_AFTER_MS,
  shownDayOf?: () => string | null
): number {
  const [key, setKey] = useState(0);
  const shownDayOfRef = useRef(shownDayOf);
  shownDayOfRef.current = shownDayOf;
  const followsPage = shownDayOf !== undefined;
  useEffect(() => {
    const watch = createForegroundWatcher(minAwayMs, Date.now, AppState.currentState, todayReviewKey,
      followsPage ? () => shownDayOfRef.current?.() ?? null : undefined);
    const sub = AppState.addEventListener('change', next => {
      if (watch(next)) setKey(k => k + 1);
    });
    return () => sub.remove();
  }, [minAwayMs, followsPage]);
  return key;
}
