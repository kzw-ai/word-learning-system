import Router from 'next/router';

/**
 * 站内有没有「上一页」可退。
 *
 * 不能看 history.length：新标签页的起始页、浏览器自己的空白页也算一条记录，直接打开（书签、新标签页里输网址）
 * 某一页时它也大于 1，router.back() 会退出本站。也不能只看「当前记录是不是加载时那一条」：刷新以后再按浏览器
 * 后退到更早的记录，它也不是加载时那一条，前面却可能已经是站外。
 *
 * 所以正向记：这一次页面运行期间，站内跳转（push）新建的历史记录。Next 每次 push 都给新记录一个新的 key，
 * replace 沿用原来的；浏览器前进后退时，跳转开始那一刻 history.state 已经换成了目标记录。于是「跳转开始时和
 * 完成时 key 不一样」的就是 push 新建的，它前面一定是站内的页面。整页刷新后从头记（更早的站内记录不再认，
 * 返回时去首页，不会退出本站）。
 */
const pushedKeys = new Set<string>();
let started = false;

const currentKey = (): string | null => {
  if (typeof window === 'undefined') return null;
  const state = window.history.state as { key?: unknown } | null;
  return typeof state?.key === 'string' ? state.key : null;
};

/** 在应用挂载时调用一次 */
export function startInAppHistory() {
  if (started || typeof window === 'undefined') return;
  started = true;
  let keyAtStart: string | null = null;
  Router.events.on('routeChangeStart', () => {
    keyAtStart = currentKey();
  });
  Router.events.on('routeChangeComplete', () => {
    const key = currentKey();
    if (key && key !== keyAtStart) pushedKeys.add(key);
    keyAtStart = null;
  });
}

export function canGoBackInApp(): boolean {
  const key = currentKey();
  return key !== null && pushedKeys.has(key);
}
