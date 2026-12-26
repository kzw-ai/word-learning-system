// 学几级的词，和这一级学了多少。首页（第一次来的人选等级、按等级显示进度）和设置页（随时换）共用，
// 选择、保存、服务器上的等级都在 lib/levelStore（模块级、按身份分开）：在设置页换了等级马上回首页，首页接着用没存完的那次保存。
// 说法、规则同网页 src/hooks/useHskLevel.ts
import { useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { authenticatedFetch } from '@/lib/authClient';
import { chosenLevel, isLevel, rememberChosen, subscribeChosenLevel } from '@/lib/chosenLevel';
import { beginLevelRead, chooseLevel, getLevelState, levelIsKnown, levelSaved, noteServerLevel, shownLevel, subscribeLevel, type Level } from '@/lib/levelStore';
import { hasLevel, unsavedLevel } from '@/lib/startLevel';
import type { DashboardData, FinishedLevel } from '@/lib/types';

type Stats = DashboardData['overallProgress'];

/** 分段控件的四项。四个并排，每个里面再放一行词数的话小屏上放不下：词数写在控件下面，见 levelNote */
export const LEVEL_OPTIONS: { value: Level; label: string }[] = [
  { value: 1, label: 'HSK 1' },
  { value: 2, label: 'HSK 2' },
  { value: 3, label: 'HSK 3' },
  { value: 4, label: 'HSK 4' },
];

/** 能选的几级：后端词库里没有词的那一级不放（没导入一、二级的旧后端，选了存不上、也没有词可学）。还没取到统计时四级都放 */
export const levelOptions = (stats: Stats | null | undefined) => LEVEL_OPTIONS.filter(({ value }) => hasLevel(stats, value));

/**
 * 选中的那一级有多少新词（词库里数的）、出自哪一版词表：一、二级按 2025 年的新大纲，三、四级还是 2012 年的，备考的人要知道。
 * 不写 HSK 3.0、2.0：紧跟在「HSK 1」下面，会看成三级、二级。还没取到时空着，取不到就只写词表
 */
export const levelNote = (level: Level, stats: Stats | null | undefined, failed = false): string => {
  const words = stats?.levels?.[String(level)]?.words;
  const list = level <= 2 ? 'new\u00a0HSK\u00a0(2025)' : 'old\u00a0HSK\u00a0(2012)';
  return words ? `${words}\u00a0words · ${list}` : failed ? list.replace(/^./, first => first.toUpperCase()) : '\u00a0';
};

/** 首页和设置页现在还只有三、四级两项，换成上面的四级（和 levelNote）以后，下面这两个删掉 */
export const TWO_LEVEL_OPTIONS: { value: Level; label: string; note: string }[] = [
  { value: 3, label: 'HSK 3', note: '300 words' },
  { value: 4, label: 'HSK 4', note: '600 words' },
];
export const TWO_LEVEL_NOTE = 'New words at each level, from the HSK\u00a02.0 list';

export const LEVEL_NOT_SAVED = 'Couldn’t save your level. Check your connection and try again.';

/** 学完一级说的话：标题和按钮，首页、看板、自评页都一样 */
export const finishedTitle = ({ level, words }: FinishedLevel): string => `You’ve learned all ${words} HSK\u00a0${level} words`;
export const startLevelLabel = ({ next }: FinishedLevel): string => `Start HSK\u00a0${next}`;

/** 服务器上存着的等级；null：没选过；undefined：没有、不认识，不当成确认过 */
const levelOnServer = (stats: Stats | undefined): Level | null | undefined =>
  (stats?.levelChosen === false ? null : isLevel(stats?.hskLevel) ? stats.hskLevel : undefined);

/** 一、二级学完了，换到下一级：看板、自评页用（首页有 useHskLevel）。存上了返回 true；没存上 failed 为真，要提示 */
export const useLevelUp = (userId: string) => {
  const [state, setState] = useState<'idle' | 'saving' | 'failed'>('idle');
  const levelUp = async ({ next }: FinishedLevel): Promise<boolean> => {
    setState('saving');
    void chooseLevel(userId, next);
    const saved = await levelSaved(userId);
    setState(saved ? 'idle' : 'failed');
    return saved;
  };
  return { levelUp, saving: state === 'saving', failed: state === 'failed' };
};

/** refreshKey：变了就重取统计（回到前台、点重试）。页面每次得到焦点也重取 */
export const useHskLevel = (userId: string, refreshKey: string | number = 0) => {
  // 下面取统计的依赖里，refreshKey 和 version 只用来触发重取，函数里没用到：编译器会把它们去掉，存完等级、回到前台就不重取了
  'use no memo';
  const levelState = useSyncExternalStore(
    useCallback((listener: () => void) => subscribeLevel(userId, listener), [userId]),
    () => getLevelState(userId)
  );
  const chosen = useSyncExternalStore(subscribeChosenLevel, chosenLevel, chosenLevel);
  // 连同是谁的一起记：切换账号、退回访客时，上一个用户的统计马上不算
  const [loaded, setLoaded] = useState<{ userId: string; data: DashboardData } | null>(null);
  const [failedFor, setFailedFor] = useState<string | null>(null);
  const overview = loaded?.userId === userId ? loaded.data : null;
  const overviewFailed = failedFor === userId;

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
            setFailedFor(userId);
            return;
          }
          const data = result.data as DashboardData;
          setFailedFor(null);
          setLoaded({ userId, data });
          // 分段控件显示用户存过的等级（正在存的选择优先；没存过的显示 4）。不认识的值不当成确认过
          const saved = levelOnServer(data.overallProgress);
          if (saved !== undefined && noteServerLevel(userId, read, saved)) {
            // 存到服务器上了，只是回复没收到（关了 App、断了网）：不用再补
            const mine = chosenLevel();
            if (mine?.userId === userId && mine.level === saved && !mine.saved) rememberChosen({ ...mine, saved: true });
          }
        })
        .catch(() => {
          if (alive) setFailedFor(userId);
        });
      return () => {
        alive = false;
      };
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [userId, refreshKey, levelState.version])
  );

  const stats = overview?.overallProgress;
  // 选过、还没存上的（以前那次断了网、没存完就关了 App）：照它显示，下面补存
  const unsaved = unsavedLevel(chosen, userId, stats, levelState);
  // 还没取回统计时先按这台设备上选过的，也没有就按四级
  const level = levelState.chosen ?? unsaved ?? levelState.confirmed
    ?? (!overview && chosen?.userId === userId ? chosen.level : shownLevel(levelState));

  // 统计取回来、知道是没学过词的人了：补存一次。又没存上就等下次打开、重取，或者学习者点开始。
  // 每次保存完（没存上也算）都会重取统计：一次重取只补一次，不然服务器一直拒绝时会没完没了
  const retriedRef = useRef<string | null>(null);
  useEffect(() => {
    const once = `${userId}:${refreshKey}`;
    if (!stats || unsaved === null || getLevelState(userId).pending || retriedRef.current === once) return;
    retriedRef.current = once;
    void chooseLevel(userId, unsaved);
  }, [userId, refreshKey, stats, unsaved]);

  const pickLevel = (next: Level) => {
    if (!userId) return;
    // 点的就是显示着的等级：正在存它、或者服务器上确认就是它，不用存。还没从服务器读到、正提示没存上时显示的可能不准，点哪个就存哪个；
    // 没选过的人显示的也是四级，他明确点了就照存，以后不再当他没选过（见 startLevel）
    if (next === level && !levelState.failed && (levelState.chosen === next || levelState.confirmed === next)) {
      if (!levelState.pending) rememberChosen({ userId, level: next, saved: true });
      return;
    }
    // 排队保存，没存上时 levelStore 会退回显示、记下没存上（levelState.failed）
    void chooseLevel(userId, next);
  };

  return { level, levelKnown: levelIsKnown(levelState), levelState, levelUnsaved: unsaved !== null, pickLevel, overview, overviewFailed };
};
