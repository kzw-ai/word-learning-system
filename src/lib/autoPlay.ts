import { safeGetItem, safeSetItem } from '@/src/lib/guestIdentity';

/**
 * 进单词页、例句页时自动读一遍（2026-12-24）。默认开着，首页「Settings」一组可以关，按设备记。
 */
const KEY = 'learningSystem.autoPlay';

// 本机存储写不进去（隐私模式）时，至少这次打开期间记住
let inMemory: boolean | null = null;

export const autoPlayOn = () => inMemory ?? safeGetItem(KEY) !== '0';

export const setAutoPlay = (on: boolean) => {
  inMemory = on;
  safeSetItem(KEY, on ? '1' : '0');
};

// iPhone 的 Safari 只让「点过一下才播过」的那个播放器自己出声：自动播放都用同一个，
// 学习者点按钮去学习的那一下先用它放一小段无声，之后换成录音就能直接播
let shared: HTMLAudioElement | null = null;
let unlocked = false;

export const autoPlayElement = () => (shared ??= new Audio());
export const isAutoPlayElement = (element: HTMLAudioElement) => element === shared;

/** 0.05 秒无声（8 位、8000 赫兹、400 个采样） */
const SILENCE = `data:audio/wav;base64,UklGRrQBAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YZABAACA${'gICA'.repeat(133)}`;

const unlock = () => {
  if (unlocked || !autoPlayOn()) return;
  const element = autoPlayElement();
  // 正在播录音：已经能出声了，别拿无声盖掉
  if (!element.paused) return;
  element.src = SILENCE;
  element.play().then(() => { unlocked = true; }, () => undefined);
};

/** 打开网页后的第一下点按就解开（全站装一次，见 _app.tsx）：之后不管从哪个按钮、滑动、键盘进学习页都能播 */
export const unlockAutoPlayOnFirstTap = () => {
  const events = ['click', 'touchend', 'keydown'] as const;
  const onTap = () => {
    if (unlocked) stop();
    else unlock();
  };
  const stop = () => events.forEach(name => window.removeEventListener(name, onTap, true));
  events.forEach(name => window.addEventListener(name, onTap, { capture: true, passive: true }));
  return stop;
};
