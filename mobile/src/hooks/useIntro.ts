import { useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { useStartLevel } from '@/hooks/useStartLevel';
import { isGuestId, isGuestIdSaved } from '@/lib/guestIdentity';
import { markOnboardingSeen } from '@/lib/onboarding';

/** 刚收起一个又要弹出时隔这么久：iOS 上前一个还没收完就弹，系统不理，界面却以为开着 */
const CLOSING_MS = 700;

/** 访客编号没存上本机（存储坏了）：问没问过也记不住，每次打开都会弹，还会和「Your progress may not be kept」叠在一起，不问 */
const canAsk = (userId: string) => !isGuestId(userId) || isGuestIdSaved(userId);

/**
 * 首页的开头说明开没开、问不问会多少中文（面板是 components/HowItWorks）。
 * - 认出是第一次来的（asks）自动弹出、先问会多少中文，只问这一次：关掉就记下问过了，没答的按一级（settle）
 * - 弹出以后不再看 asks：答了等级要重取列表，断网时重取失败、暂时认不出是新来的，面板不能跟着没了
 * - 自己点开「How it works」看的不算问过（网页算）：慢网时先点开看完，之后才认出是新来的，算了的话就不问了，还停在四级。
 *   正看着时认出来的，等他看完，关掉时接着问
 * - 连同是谁一起记：弹着的时候登录失效退回访客、换了身份，收起来，也不算问过
 * returning：弹出以后才发现学过词，收起，不算问过。busy：正在等开始（要跳走了）、别的提示层开着，先不弹
 */
export const useIntro = (userId: string, { asks, settle }: Pick<ReturnType<typeof useStartLevel>, 'asks' | 'settle'>, { returning, busy }: { returning: boolean; busy: boolean }) => {
  const [intro, setIntro] = useState({ userId: '', ask: false, open: false });
  const open = intro.open && intro.userId === userId && !(intro.ask && returning);

  const closedAt = useRef(-Infinity);
  useEffect(() => {
    if (!open) return;
    return () => {
      closedAt.current = performance.now();
    };
  }, [open]);

  // 换到别的标签时首页还在（见 TabPage 的 keep）：不在首页时不弹，回来再弹
  useFocusEffect(
    useCallback(() => {
      if (!asks || open || busy) return;
      const ask = () => {
        if (canAsk(userId)) setIntro({ userId, ask: true, open: true });
      };
      const wait = closedAt.current + CLOSING_MS - performance.now();
      if (wait <= 0) {
        ask();
        return;
      }
      const timer = setTimeout(ask, wait);
      return () => clearTimeout(timer);
    }, [asks, open, busy, userId])
  );

  const close = () => {
    if (intro.ask) {
      markOnboardingSeen();
      settle();
    } else if (asks && canAsk(userId)) {
      setIntro({ userId, ask: true, open: true });
      return;
    }
    // ask 不清掉：收起的动画里内容还在，清掉会闪一下别的页
    setIntro({ ...intro, open: false });
  };

  return { open, asking: intro.ask, show: () => setIntro({ userId, ask: false, open: true }), close };
};
