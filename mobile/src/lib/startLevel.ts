// 从几级学起：新访客、答过会多少的人、存不上时怎么办（网页 src/hooks/useStartLevel.ts、useHskLevel.ts 里的判断，抽成纯函数，改动两边要一起改）。
// 界面用 hooks/useStartLevel、hooks/useHskLevel。
// chosen（这台设备上选过几级）由外面传进来，不在这里读：打包时 React Compiler 看不出它会变，会把旧结果缓存住
import type { ChosenLevel } from './chosenLevel';
import { isGuestId } from './guestIdentity';
import type { LevelState } from './levelStore';
import type { DashboardData, Level } from './types';

/** 没说过自己的水平时从一级学起 */
export const DEFAULT_LEVEL: Level = 1;

type Stats = DashboardData['overallProgress'];

/** 词库里有没有这一级的词。没有一、二级的旧后端上不能把人放到一级去：存不上，也没有词可学。还没取到统计时当有 */
export const hasLevel = (stats: Stats | null | undefined, level: Level): boolean =>
  !stats?.levels || (stats.levels[String(level)]?.words ?? 0) > 0;

/**
 * 选过、服务器上却不是它的等级，要补存。只管一个词都没学过的人：学过的人以服务器上的为准，不拿本机以前的选择去改。
 * 访客只在这台设备上，存过的也对一遍：注册以后等级并进了账号、访客名下清空了，退出登录时不变回四级。
 * 账号存过的不管：可能在别的设备上改过。还是访客时选的、登录的账号没选过，由首页照它存（见 startLevel 的 fromGuest）
 */
export const unsavedLevel = (chosen: ChosenLevel | null, userId: string, stats: Stats | null | undefined, state: LevelState): Level | null => {
  if (!userId || chosen?.userId !== userId || stats?.studiedWords !== 0 || (chosen.saved && !isGuestId(userId))) return null;
  return chosen.level === state.confirmed || !hasLevel(stats, chosen.level) ? null : chosen.level;
};

/**
 * 这个人在这台设备上选过（或默认过）等级。账号：还是访客时选的，注册、登录以后照样算。
 * 访客只认他自己的：App 注册以后访客编号换新的（网页不换），退出登录、删号以后就是另一个访客，服务器上还没有他的等级
 */
export const hasChosen = (chosen: ChosenLevel | null, userId: string): boolean =>
  chosen !== null && (chosen.userId === userId || (!isGuestId(userId) && isGuestId(chosen.userId)));

/** 没说过自己水平的从几级学起：访客照这台设备上最后选的（退出登录、删号以后换了编号，人还是他），没有的按一级 */
const startsAt = (chosen: ChosenLevel | null, userId: string, stats: Stats | null | undefined): Level =>
  (chosen && isGuestId(userId) && hasLevel(stats, chosen.level) ? chosen.level : DEFAULT_LEVEL);

/** 登录着的账号：这台设备上还是访客时选的（或默认的）等级，之后没以账号的身份选过；没有时是空 */
const guestLevel = (chosen: ChosenLevel | null, userId: string): Level | null =>
  (chosen && !isGuestId(userId) && isGuestId(chosen.userId) ? chosen.level : null);

export interface StartFacts {
  /** 学过的人：有学习位置、有到期复习、学过词 */
  returning: boolean;
  /** 统计、到期的词、学习位置都取到了，什么都没学过 */
  isNewLearner: boolean;
  /** 没全取到，但也看得出没学过 */
  provenNew: boolean;
  /** 三样都有结果了（取到了，或者取不到） */
  looked: boolean;
}

export interface StartInput extends StartFacts {
  userId: string;
  /** useHskLevel 给的：现在显示的等级、知不知道是哪一级、统计 */
  saved: Level;
  levelKnown: boolean;
  stats: Stats | null;
  /** 这台设备上选过几级 */
  chosen: ChosenLevel | null;
  /** 问过会多少中文没有（开头说明自动弹出、又关掉了） */
  seen: boolean;
  /** 本机记着的（选过几级、看没看过说明）读回来了没有 */
  loaded: boolean;
}

export interface StartLevel {
  level: Level;
  /** 还没定：先按一级显示，等他答了、跳过了、点了开始再存 */
  undecided: boolean;
  /** 没查清以前点了开始，要等一等再决定按几级（首页的 checkingNew） */
  unsure: boolean;
  /** 要换成访客时答的等级，还没换好 */
  pending: boolean;
  fromGuest: Level | null;
}

/**
 * 新访客从几级学起（首页用）。服务器上没选过的一律按四级算，不能改（旧版 App 靠它）；零基础的人打开就点开始，学的会是四级的词。
 * 所以由 App 给一个词都没学过、也没说过自己水平的人存成一级：
 * - 访客第一次打开就存（以前选过的照以前的，见 startsAt）；账号等他答了或跳过了再存（可能是在网页上注册、还没开始学的，不能一打开就改）
 * - 存不上的由 useHskLevel 记着，下次打开、点开始时再存
 * - 答完了才登录的，账号又没选过等级：照这台设备上还是访客时答的存
 * - 学过词的、学到一半的、服务器上选过等级的都不动
 */
export const startLevel = ({ userId, saved, levelKnown, stats, chosen, loaded, returning, isNewLearner, looked }: StartInput): StartLevel => {
  // 本机记着的还没读回来：不知道选没选过，先不定
  if (!loaded) return { level: saved, undecided: false, unsure: Boolean(userId) && !returning, pending: false, fromGuest: null };
  const guest = isGuestId(userId);
  const first = startsAt(chosen, userId, stats);
  // 说明看没看过不管：网页看过就不再替他定，是照顾有这个问题以前就看过说明的人；App 的说明以前不自动弹，没有这种人
  const undecided = Boolean(userId) && !returning && (guest || isNewLearner) && (!levelKnown || (saved === 4 && !stats?.levelChosen))
    && !hasChosen(chosen, userId) && hasLevel(stats, first);
  // 服务器上选没选过还不知道时也先照访客答的显示：标题和下面的词对得上
  const answered = !returning && (stats?.studiedWords === undefined ? !looked : stats.levelChosen === false) ? guestLevel(chosen, userId) : null;
  const fromGuest = answered !== null && hasLevel(stats, answered) ? answered : null;
  const pending = fromGuest !== null;
  const unsure = undecided || pending || (Boolean(userId) && !guest && !returning && !stats?.levelChosen && !hasChosen(chosen, userId));
  return { level: undecided ? first : fromGuest ?? saved, undecided, unsure, pending, fromGuest };
};

/**
 * 要不要自动弹开头说明、问他会多少中文：什么都没学过、这台设备上还没问过。升级上来一个词都没学过的人也问一次；
 * 学过词的不问。没有一级的旧后端不问：答了存不上，零基础的人也没有能选的
 */
export const asksLevel = ({ stats, seen, loaded, isNewLearner }: StartInput): boolean =>
  loaded && isNewLearner && !seen && hasLevel(stats, DEFAULT_LEVEL);

/** 一打开就该存的等级：确认是新来的那一刻。没有要存的是 null */
export const levelToSave = ({ userId, stats, seen, isNewLearner }: StartInput, { level, undecided, fromGuest }: StartLevel): Level | null => {
  if (!isNewLearner || !stats) return null;
  if (undecided && isGuestId(userId)) return level;
  // 说明还没看过的接着会问他（或者 Skip），到时候再存
  return fromGuest && seen ? fromGuest : null;
};

/** 关掉开头说明、点开始时该存的：还没定的按一级（或访客时答的），没存上的再存一次。没有要存的是 null */
export const levelToSettle = ({ stats, isNewLearner, provenNew, looked }: StartInput, { level, undecided, fromGuest }: StartLevel, unsaved: boolean): Level | null => {
  if (undecided && provenNew) return level;
  if (fromGuest && stats?.levelChosen === false && (isNewLearner || (looked && provenNew))) return fromGuest;
  return unsaved ? level : null;
};
