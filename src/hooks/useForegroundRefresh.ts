import { useEffect, useRef, useState } from 'react';
import { todayReviewKey } from '@/src/context/LearningSessionContext';
import { reviewMillis } from '@/src/lib/reviewTime';

/** 切到别的标签页、别的应用多久再回来就重取（到期数、推荐、看板）：短暂切出去看一眼不必重取（同 App） */
export const FOREGROUND_REFRESH_AFTER_MS = 3 * 60 * 1000;
/** 页面一直开着、看得见的时候，多久核对一次日期（电脑上常把页面留在屏幕上过夜，切换标签页的事件不会来） */
const DAY_CHECK_MS = 60 * 1000;
/** 刚要求重取过：这么久以内不因为日期再要求一次（新数据还在路上，页面记的还是旧日期） */
const REFRESH_GAP_MS = 30 * 1000;
/** 下一个词到期以后再等这么久才重取：设备时钟比服务器快一点时，去早了取回来还是没到期 */
const DUE_GRACE_MS = 60 * 1000;

/** 屏幕上的数据是哪天（本机日期）取的。null：上次没取到，回到页面时接着取；undefined：正在取，短暂离开再回来不用再取一遍 */
export type ShownDay = string | null | undefined;

/** 最近一次取数怎么样：正在取、取到了、没取到（没取到时屏幕上可能还留着原来的） */
export type FetchState = 'pending' | 'done' | 'failed';

/**
 * 由「屏幕上的数是哪天的」和「最近一次取得怎么样」得出 ShownDay。先看哪天的：静默重取失败时屏幕上留着原来的数，
 * 过了夜它就是昨天的，如实说，换了一天就重取
 */
export const shownDay = (day: string | null, state: FetchState): ShownDay => {
  if (day && day !== todayReviewKey()) return day;
  return state === 'failed' ? null : state === 'pending' ? undefined : day;
};

/**
 * 判断要不要重取（纯函数，便于测试）。两种情况：
 * - 离开（页面看不见了）够久，或者离开过、回来时屏幕上的数已经不是今天取的；
 * - 一直没离开，但日期换了：昨天取的到期列表不含今天到期的，「今天」的统计也不是今天的。没取到的不因为日期反复重取。
 *   下一个词到期的时间（nextDueOf）过了也一样：词大多排在当地清早 4 点到期，正好也是换天的时候，设备的钟快几秒的话换天那次取回来还没到。同一个时间只为它取一次
 */
export function createForegroundWatcher(
  shownDayOf: () => ShownDay,
  { minAwayMs = FOREGROUND_REFRESH_AFTER_MS, now = Date.now, dayKey = todayReviewKey, startsHidden = false, nextDueOf = () => null }: {
    minAwayMs?: number; now?: () => number; dayKey?: () => string; startsHidden?: boolean; nextDueOf?: () => number | null;
  } = {}
) {
  let awayAt: number | null = startsHidden ? now() : null;
  let askedAt = -Infinity;
  let askedFor: number | null = null;
  /** 下一个词已经到期，还没为它取过 */
  const nextIsDue = () => {
    const at = nextDueOf();
    if (at === null || at === askedFor || now() < at + DUE_GRACE_MS) return false;
    askedFor = at;
    return true;
  };
  const ask = () => {
    askedAt = now();
    return true;
  };
  return {
    hidden() {
      if (awayAt === null) awayAt = now();
    },
    /** 回到页面：要不要重取 */
    shown(): boolean {
      const shown = shownDayOf();
      const outdated = shown !== undefined && shown !== dayKey();
      const due = awayAt !== null && (now() - awayAt >= minAwayMs || outdated || (shown !== undefined && nextIsDue()));
      awayAt = null;
      return due && ask();
    },
    /** 页面一直看得见（窗口重新得到焦点、每分钟一次）：日期换了没有、下一个词到期了没有 */
    dayChanged(): boolean {
      if (awayAt !== null) return false;
      const shown = shownDayOf();
      // 时钟往回调过（askedAt 在将来）也算过了间隔，不会一直不核对
      const sinceAsked = now() - askedAt;
      if (typeof shown !== 'string' || (sinceAsked >= 0 && sinceAsked < REFRESH_GAP_MS)) return false;
      return (shown !== dayKey() || nextIsDue()) && ask();
    }
  };
}

/**
 * 首页、今日复习、看板只在打开时取数：页面开着过夜，第二天看到的还是昨天的到期数和推荐（App 同名 hook 的网页版）。
 * 返回一个计数，该重取时加一；放进取数 effect 的依赖，或者监听它重取。shownDayOf 每次渲染可以传新的函数，按最近一次的算。
 * nextReviewAt：下一个词什么时候到期（服务器给的 UTC 字符串），页面开着过了这个时间也重取
 */
export function useForegroundRefresh(shownDayOf: () => ShownDay, nextReviewAt?: string | null): number {
  const [key, setKey] = useState(0);
  const shownDayOfRef = useRef(shownDayOf);
  shownDayOfRef.current = shownDayOf;
  const nextDueRef = useRef<number | null>(null);
  nextDueRef.current = reviewMillis(nextReviewAt);
  useEffect(() => {
    const watcher = createForegroundWatcher(() => shownDayOfRef.current(),
      { startsHidden: document.visibilityState === 'hidden', nextDueOf: () => nextDueRef.current });
    const refreshIf = (due: boolean) => {
      if (due) setKey(k => k + 1);
    };
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') watcher.hidden();
      else refreshIf(watcher.shown());
    };
    const onDayCheck = () => refreshIf(watcher.dayChanged());
    document.addEventListener('visibilitychange', onVisibility);
    // 从浏览器的前进后退缓存恢复：页面原样回来，不会重新取数。进缓存时已经收到过「看不见」，恢复后有的浏览器不再发「看得见」
    window.addEventListener('pageshow', onVisibility);
    window.addEventListener('focus', onDayCheck);
    const timer = setInterval(onDayCheck, DAY_CHECK_MS);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pageshow', onVisibility);
      window.removeEventListener('focus', onDayCheck);
      clearInterval(timer);
    };
  }, []);
  return key;
}
