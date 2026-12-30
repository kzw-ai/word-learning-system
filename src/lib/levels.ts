// 有哪几级可选。App 用同一份

export type Level = 1 | 2 | 3 | 4 | 5;

/** 这个前端认得的等级。看板、推荐接口要用 maxLevel 告诉后端最高认得几级，不说的按四级给 */
export const LEVELS: Level[] = [1, 2, 3, 4, 5];
export const MAX_LEVEL: Level = 5;

export const isLevel = (value: unknown): value is Level => LEVELS.indexOf(value as Level) >= 0;

/** 各级的词数，键是 "1" 到 "5"；词库里没有五级的词时没有 "5" */
export type LevelCounts = Record<string, { words: number; studied: number }>;

/**
 * 给学习者选的几级：一到四级一直都有；五级要词库里有词（服务器上还没放素材时没有）。
 * 正选着五级的也要有，不然哪个都不选中
 */
export const offeredLevels = (counts: LevelCounts | undefined, current?: Level | null): Level[] =>
  LEVELS.filter(level => level <= 4 || level === current || (counts?.[String(level)]?.words ?? 0) > 0);

/** 这一级学完了，再学新词去哪一级：上一级；已经是最高的，回下一级 */
export const levelAfter = (level: Level, offered: Level[]): Level => {
  const higher = offered.filter(other => other > level)[0];
  return higher ?? ((level - 1) as Level);
};
