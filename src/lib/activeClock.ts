// 前台时钟：只在页面处于前台时走。两次读数之差就是这段时间里页面在前台的时长，
// 切到别的应用、锁屏的那段不算。单题用时用它（巩固期排期按平均用时给间隔打折，
// 以前切走一会儿回来再答，这道题就成了「很慢」）。第一次读的时候开始监听。
// 用单调时钟（performance.now）：设备校时、手动改时间不会让读数倒退或跳变
let hiddenTotal = 0;
let hiddenSince: number | null = null;
let listening = false;

const clock = (): number =>
  typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now();

const listen = () => {
  if (listening || typeof document === 'undefined') return;
  listening = true;
  const away = () => {
    if (hiddenSince === null) hiddenSince = clock();
  };
  const back = () => {
    // 往返缓存恢复（pageshow）时页面可能仍在后台：等真正回到前台再接着走
    if (hiddenSince === null || document.visibilityState === 'hidden') return;
    hiddenTotal += Math.max(0, clock() - hiddenSince);
    hiddenSince = null;
  };
  if (document.visibilityState === 'hidden') away();
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') away();
    else back();
  });
  // 进出往返缓存（bfcache）时有的浏览器不发 visibilitychange，补上这两个
  window.addEventListener('pagehide', away);
  window.addEventListener('pageshow', back);
};

/** 前台时钟的读数（毫秒）。只用来算两次读数之差，不是钟点 */
export const activeNow = (): number => {
  listen();
  const now = clock();
  return now - hiddenTotal - (hiddenSince !== null ? now - hiddenSince : 0);
};
