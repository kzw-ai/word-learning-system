import AsyncStorage from '@react-native-async-storage/async-storage';
import { AccessibilityInfo } from 'react-native';

/** 进单词页、例句页时自动读一遍（同网页 src/lib/autoPlay.ts）。默认开着，首页「Settings」里可以关，按设备记 */
const KEY = 'learningSystem.autoPlay';

let on = true;
let changedHere = false;
let screenReader = false;
const listeners = new Set<() => void>();

// 启动时就读出来：走到单词页早就有了。读回来之前已经在首页拨过的，以拨的为准
AsyncStorage.getItem(KEY)
  .then(saved => {
    if (changedHere || saved !== '0') return;
    on = false;
    listeners.forEach(notify => notify());
  })
  .catch(() => undefined);

// 读屏器开着时进页面它自己在念，不叠在一起
AccessibilityInfo.isScreenReaderEnabled().then(value => { screenReader = value; }, () => undefined);
AccessibilityInfo.addEventListener('screenReaderChanged', value => { screenReader = value; });

export const autoPlaySetting = () => on;

export const subscribeAutoPlay = (notify: () => void) => {
  listeners.add(notify);
  return () => { listeners.delete(notify); };
};

export const setAutoPlay = (value: boolean) => {
  on = value;
  changedHere = true;
  listeners.forEach(notify => notify());
  AsyncStorage.setItem(KEY, value ? '1' : '0').catch(() => undefined);
};

/** 现在进页面要不要自动读 */
export const autoPlayOn = () => on && !screenReader;
