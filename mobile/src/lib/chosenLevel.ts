// 这台设备上最后选的等级，和它存上服务器没有（同网页 useHskLevel.ts 的 chosenLevel）。新访客从一级学起是由 App 存上去的
// （见 startLevel.ts），服务器上没选过的按四级算：断网没存上、没存完就关了 App，下次打开要照它补存，不然零基础的人学的是四级的词
import { deviceRecord } from './deviceRecord';
import type { Level } from './types';

export interface ChosenLevel {
  userId: string;
  level: Level;
  saved: boolean;
}

export const isLevel = (value: unknown): value is Level => value === 1 || value === 2 || value === 3 || value === 4;

const parse = (raw: string): ChosenLevel | null => {
  try {
    const chosen = JSON.parse(raw) as ChosenLevel | null;
    return chosen && isLevel(chosen.level) && typeof chosen.userId === 'string' ? { userId: chosen.userId, level: chosen.level, saved: chosen.saved === true } : null;
  } catch {
    return null;
  }
};

const record = deviceRecord<ChosenLevel>('learningSystem.chosenLevel', parse, JSON.stringify);

export const chosenLevel = record.get;
export const rememberChosen = record.set;
export const { loaded: chosenLevelLoaded, subscribe: subscribeChosenLevel } = record;
