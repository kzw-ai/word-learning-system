import AsyncStorage from '@react-native-async-storage/async-storage';
import type { FillMode } from './questions';

/** 填字题用手写还是打字：学习者选过就按选的，按设备记（同网页 src/lib/exercise/fillMode.ts）。没选过时手写（论文 3.2 节） */
const KEY = 'learningSystem.fillInputMode';

let mode: FillMode = 'write';
let changedHere = false;

// 启动时就读出来：走到填字题早就有了。读回来之前已经选过的，以选的为准
AsyncStorage.getItem(KEY)
  .then(saved => {
    if (!changedHere && saved === 'type') mode = 'type';
  })
  .catch(() => undefined);

export const preferredFillMode = (): FillMode => mode;

/** 只在学习者自己选的时候记；取不到笔画数据、只好改打字的那一题不记 */
export const rememberFillMode = (value: FillMode) => {
  mode = value;
  changedHere = true;
  AsyncStorage.setItem(KEY, value).catch(() => undefined);
};
