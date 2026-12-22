import { useCallback, useEffect, useRef } from 'react';
import Router, { useRouter } from 'next/router';
import { stopPendingLoad } from '@/src/lib/stopPendingLoad';

/** Next 改用整页跳转以后最多等这么久，页面还在就算没走成 */
const RELOAD_WAIT_MS = 15_000;

/**
 * 有没存上的内容时，离开这一页（站内跳转、浏览器前进后退、关页面、刷新）先问一句。练习页和辨析页共用。
 * 返回 confirmLeave：页面自己的按钮跳转前先调它，返回 true 才跳（用户确认过，之后的跳转不再问第二遍）。
 *
 * hasUnsaved 每次渲染可以传新的函数，按最近一次的算。onLeaving：开始离开（目标页的代码可能还在加载，这一页还看得见、点得动）；
 * onStay：没走成，或者跳完了还在这一页。目标页的代码没加载到、Next 接着改用整页跳转时也没有离开成，但页面马上会换掉：
 * 先以 reloading 为 true 通知一次，等 15 秒页面还在（用户停止了加载、网太慢）再以 false 通知一次。
 */
export function useLeaveGuard({ hasUnsaved, prompt, onLeaving, onStay }: {
  hasUnsaved: () => boolean;
  prompt: string;
  onLeaving?: () => void;
  onStay?: (reloading: boolean) => void;
}): () => boolean {
  const router = useRouter();
  const latest = useRef({ hasUnsaved, prompt, onLeaving, onStay });
  latest.current = { hasUnsaved, prompt, onLeaving, onStay };
  // 用户已经确认离开：跳转时不再问第二遍
  const confirmedRef = useRef(false);

  useEffect(() => {
    const mustAsk = () => !confirmedRef.current && latest.current.hasUnsaved();
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      // 确认过的那次离开改成了整页跳转：不再由浏览器问第二遍
      if (!mustAsk()) return;
      e.preventDefault();
      e.returnValue = '';
    };
    const leaveCancels = new WeakSet<Error>();
    let reloadTimer: ReturnType<typeof setTimeout> | undefined;
    const onRouteChangeStart = () => {
      const ask = mustAsk();
      if (!ask || window.confirm(latest.current.prompt)) {
        if (ask) confirmedRef.current = true;
        // 又开始了一次跳转：上一次整页跳转的等待作废，不能到点把这一次当成没走成
        clearTimeout(reloadTimer);
        latest.current.onLeaving?.();
        return;
      }
      // pages router 没有取消跳转的接口：在 routeChangeStart 里抛错就停在本页（地址、页面都还没动）。
      // 这个错误不会被路由当成「取消」吞掉，router.push 会带着它拒绝：本页自己的跳转都先问过（confirmLeave），
      // 走到这里的是别处发起的跳转（如 Link），没人接这个拒绝，由下面的 unhandledrejection 认领
      const cancel = new Error('Navigation cancelled: unsaved answers');
      leaveCancels.add(cancel);
      throw cancel;
    };
    // 只认领上面抛出的那几个错误，别的没人接的报错照常报
    const onUnhandledRejection = (e: PromiseRejectionEvent) => {
      if (e.reason instanceof Error && leaveCancels.has(e.reason)) e.preventDefault();
    };
    const stay = () => {
      clearTimeout(reloadTimer);
      confirmedRef.current = false;
      latest.current.onStay?.(false);
    };
    const onRouteChangeError = (err: { cancelled?: boolean } | null, url: string) => {
      // 被别的跳转取消，或者跳的就是当前地址：页面还在
      if (err?.cancelled || url === Router.asPath) {
        stay();
        return;
      }
      // 目标页代码加载失败、超时：Next 发完这个事件接着整页跳到 url（同自评页的 onRouteError）
      latest.current.onStay?.(true);
      clearTimeout(reloadTimer);
      reloadTimer = setTimeout(() => {
        // 先取消还在路上的那次加载再放开：不然它晚到时，这之后答的题会跟着页面一起丢
        stopPendingLoad();
        stay();
      }, RELOAD_WAIT_MS);
    };
    // 跳完了这一页还在（只换了地址参数）：确认过的那次离开已经用掉，之后真离开时重新问；也不再算正在离开
    const onRouteChangeComplete = stay;
    // 浏览器的返回、前进键：地址先变了才轮到 routeChangeStart，抛错拦下后地址和页面对不上。
    // 在 beforePopState 里先问；选留下时浏览器已经移到了别的历史记录（后退还是前进、一次跳了几格都不知道），
    // 不猜方向，把本页这条记录重新推回去，地址栏和页面一致（历史里多一条本页记录）
    const ownEntry = {
      state: window.history.state,
      url: window.location.pathname + window.location.search + window.location.hash
    };
    const withoutHash = (url: string) => url.split('#')[0];
    router.beforePopState(({ as }) => {
      // 只差 #锚点的记录之间前进后退：还在这一页，不问
      if (!mustAsk() || withoutHash(as) === withoutHash(Router.asPath)) return true;
      if (window.confirm(latest.current.prompt)) {
        confirmedRef.current = true;
        return true;
      }
      window.history.pushState(ownEntry.state, '', ownEntry.url);
      return false;
    });
    window.addEventListener('beforeunload', onBeforeUnload);
    window.addEventListener('unhandledrejection', onUnhandledRejection);
    router.events.on('routeChangeStart', onRouteChangeStart);
    router.events.on('routeChangeError', onRouteChangeError);
    router.events.on('routeChangeComplete', onRouteChangeComplete);
    router.events.on('hashChangeComplete', onRouteChangeComplete);
    return () => {
      clearTimeout(reloadTimer);
      window.removeEventListener('beforeunload', onBeforeUnload);
      window.removeEventListener('unhandledrejection', onUnhandledRejection);
      router.events.off('routeChangeStart', onRouteChangeStart);
      router.events.off('routeChangeError', onRouteChangeError);
      router.events.off('routeChangeComplete', onRouteChangeComplete);
      router.events.off('hashChangeComplete', onRouteChangeComplete);
      router.beforePopState(() => true);
    };
  }, [router]);

  return useCallback(() => {
    if (!latest.current.hasUnsaved()) return true;
    if (!window.confirm(latest.current.prompt)) return false;
    confirmedRef.current = true;
    return true;
  }, []);
}
