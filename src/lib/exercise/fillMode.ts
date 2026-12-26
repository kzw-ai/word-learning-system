import type { FillMode } from './questions';

/** 电脑、平板：屏幕够大 */
export const isDesk = () => window.matchMedia('(min-width: 768px) and (min-height: 500px)').matches;
export const hasMouse = () => window.matchMedia('(hover: hover) and (pointer: fine)').matches;

const KEY = 'fill-input-mode';

/**
 * 填字题用手写还是打字：学习者选过就按选的（记在本机）。没选过时手机、平板默认手写（论文 3.2 节），电脑上用鼠标不好写，默认打字；
 * 一、二级（beginner）在电脑上也默认手写：考的是笔画少的字，初学者多半还没装中文输入法
 */
export const preferredFillMode = (beginner = false): FillMode => {
  try {
    const saved = localStorage.getItem(KEY);
    if (saved === 'type' || saved === 'write') return saved;
  } catch {
    /* 读不了就按设备 */
  }
  return isDesk() && hasMouse() && !beginner ? 'type' : 'write';
};

export const rememberFillMode = (mode: FillMode) => {
  try {
    localStorage.setItem(KEY, mode);
  } catch {
    /* 存不了就只在这一页有效 */
  }
};
