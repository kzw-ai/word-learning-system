// 学几级的词，和这一级学了多少。首页（第一次来的人选等级、按等级显示进度）和设置页（随时换）共用，
// 选择、保存、服务器上的等级都在 lib/levelStore（模块级、按身份分开）：在设置页换了等级马上回首页，首页接着用没存完的那次保存。
import { useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { authenticatedFetch } from '@/lib/authClient';
import { beginLevelRead, chooseLevel, getLevelState, levelIsKnown, noteServerLevel, shownLevel, subscribeLevel, type Level } from '@/lib/levelStore';
import type { DashboardData } from '@/lib/types';

/** 分段控件的两项：词数是汉办新 HSK（2.0）词表的 */
export const LEVEL_OPTIONS: { value: Level; label: string; note: string; words: number }[] = [
  { value: 3, label: 'HSK 3', note: '300 words', words: 300 },
  { value: 4, label: 'HSK 4', note: '600 words', words: 600 },
];

/** 新版 HSK（3.0）已经开考，词表不同：备考的人要知道这里是哪一版 */
export const LEVEL_NOTE = 'New words at each level, from the HSK\u00a02.0 list';

export const LEVEL_NOT_SAVED = 'Couldn’t save your level. Check your connection and try again.';

/** refreshKey：变了就重取统计（回到前台、点重试）。页面每次得到焦点也重取 */
export const useHskLevel = (userId: string, refreshKey: string | number = 0) => {
  const levelState = useSyncExternalStore(
    useCallback((listener: () => void) => subscribeLevel(userId, listener), [userId]),
    () => getLevelState(userId)
  );
  const [overview, setOverview] = useState<DashboardData | null>(null);
  const [overviewFailed, setOverviewFailed] = useState(false);

  // 切换账号、退回访客时立刻清掉上一个用户的统计。等级按身份分开存，不用清
  useEffect(() => {
    setOverview(null);
    setOverviewFailed(false);
  }, [userId]);

  // 统计（本级进度、服务器上存的等级）。等级保存每完成一次（成没成）也重取：发出时有保存在路上的，
  // 读到的等级可能是存之前的，不用（见 noteServerLevel）；没存上时服务器其实可能已经改了，重取才知道
  useFocusEffect(
    useCallback(() => {
      if (!userId) return;
      let alive = true;
      const read = beginLevelRead(userId);
      authenticatedFetch(`/api/analytics/user/${userId}/dashboard`)
        .then(r => r.json())
        .then(result => {
          if (!alive) return;
          if (!result?.success) {
            setOverviewFailed(true);
            return;
          }
          const data = result.data as DashboardData;
          setOverviewFailed(false);
          setOverview(data);
          // 分段控件显示用户存过的等级（正在存的选择优先；后端没存过的按 4 返回）。不认识的值不当成确认过
          const saved = data.overallProgress?.hskLevel;
          if (saved === 3 || saved === 4) noteServerLevel(userId, read, saved);
        })
        .catch(() => {
          if (alive) setOverviewFailed(true);
        });
      return () => {
        alive = false;
      };
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [userId, refreshKey, levelState.version])
  );

  const level = shownLevel(levelState);
  const pickLevel = (next: Level) => {
    // 点的就是现在选中的：正在存它，或者服务器上就是它（没存过时服务器按 4 返回）。
    // 还没从服务器读到等级时点哪个就存哪个：统计和到期都取不到的老用户按新访客画、4 级是默认选中的，点它也要存；
    // 正提示没存上时也一样（重试）
    if (!userId || (next === level && levelIsKnown(levelState) && !levelState.failed)) return;
    // 排队保存，没存上时 levelStore 会退回显示、记下没存上（levelState.failed）
    void chooseLevel(userId, next);
  };

  return { level, levelKnown: levelIsKnown(levelState), levelState, pickLevel, overview, overviewFailed };
};
