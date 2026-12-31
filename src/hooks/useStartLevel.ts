import { useEffect } from 'react';
import { onboardingSeen } from '@/components/Onboarding';
import { chosenLevel, type Level, type useHskLevel } from '@/src/hooks/useHskLevel';
import { offeredLevels } from '@/src/lib/levels';
import { isGuestId } from '@/src/lib/guestIdentity';

/** 没说过自己的水平时从一级学起 */
const DEFAULT_LEVEL: Level = 1;

/** 在这台设备上选过（或默认过）等级。还是访客时选的，注册、登录以后照样算 */
const hasChosen = (userId: string): boolean => {
  const chosen = chosenLevel();
  return chosen !== null && (chosen.userId === userId || isGuestId(chosen.userId));
};

/** 登录着的账号：这台设备上还是访客时选的（或默认的）等级，之后没以账号的身份选过；没有时是空 */
const guestLevel = (userId: string): Level | null => {
  const chosen = chosenLevel();
  return chosen && !isGuestId(userId) && isGuestId(chosen.userId) ? chosen.level : null;
};

/**
 * 新访客从几级学起（首页用）。服务器上没选过的一律按四级算，不能改（旧版 App 靠它）；零基础的人打开就点开始，学的会是四级的词。
 * 所以由网页给一个词都没学过、也没说过自己水平的人存成一级：
 * - 访客第一次打开就存；账号等他答了或跳过了再存（可能是在 App 上注册、还没开始学的，不能一打开就改）
 * - 存不上的由 useHskLevel 记着，下次打开、点开始时再存
 * - 答完了才登录的，账号又没选过等级：照这台设备上还是访客时答的存
 * - 学过词的、学到一半的、服务器上选过等级的都不动
 * isNewLearner：统计、到期的词、学习位置都取到了，什么都没学过。provenNew：没全取到，但也看得出没学过。
 * looked：三样都有结果了（取到了，或者取不到）
 * 返回的 unsure：没查清以前点了开始，要等一等再决定按几级（首页的 checkingNew）。pending：要换成访客时答的等级，还没换好
 */
export const useStartLevel = (userId: string, hsk: ReturnType<typeof useHskLevel>, { returning, isNewLearner, provenNew, looked }: {
  returning: boolean;
  isNewLearner: boolean;
  provenNew: boolean;
  looked: boolean;
}) => {
  const { level: saved, levelKnown, levelUnsaved, chooseLevel, stats } = hsk;
  const guest = isGuestId(userId);
  const undecided = Boolean(userId) && !returning && (guest || isNewLearner) && (!levelKnown || (saved === 4 && !stats?.levelChosen))
    && !onboardingSeen() && !hasChosen(userId);
  // 服务器上选没选过还不知道时也先照访客答的显示：标题和下面的词对得上
  const inherited = !returning && (stats?.studiedWords === undefined ? !looked : stats.levelChosen === false) ? guestLevel(userId) : null;
  // 访客选过五级以后词库可能退回了四级，统计回来就只继承还能选的等级
  const fromGuest = inherited && stats?.studiedWords !== undefined && !offeredLevels(stats.levels).includes(inherited) ? null : inherited;
  const pending = fromGuest !== null;
  const unsure = undecided || pending || (Boolean(userId) && !guest && !returning && !stats?.levelChosen && !onboardingSeen() && !hasChosen(userId));
  const level = undecided ? DEFAULT_LEVEL : fromGuest ?? saved;

  useEffect(() => {
    if (isNewLearner && undecided && guest) chooseLevel(DEFAULT_LEVEL);
    // 说明还没看过的接着会问他（或者 Skip），到时候再存
    else if (isNewLearner && fromGuest && onboardingSeen()) chooseLevel(fromGuest);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isNewLearner, stats]);

  /** 关掉开头说明、点开始时：还没定的按一级（或访客时答的）存，没存上的再存一次。别的标签页这时可能已经选过了，重新看一遍 */
  const settle = () => {
    if (undecided && provenNew && !hasChosen(userId)) chooseLevel(DEFAULT_LEVEL);
    else if (fromGuest && stats?.levelChosen === false && (isNewLearner || (looked && provenNew))) chooseLevel(fromGuest);
    else if (levelUnsaved) chooseLevel(level);
  };

  return { level, undecided, unsure, pending, settle };
};
