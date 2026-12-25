import { useEffect, useState } from 'react';

/**
 * 手机忙的时候「改选、Check」「写完最后一笔、Check」「打完字、键盘的 Done」两下排在一起处理：处理到后一下时屏幕上还是上一次画的，
 * 直接执行交上去的是旧答案。返回的函数先记下，等前一下的改动画出来再执行最新的 run；排在一起的两下合成一次，不会交两遍
 */
export const useWhenDrawn = (run: () => void) => {
  const [asked, setAsked] = useState(0);
  useEffect(() => {
    if (asked > 0) run();
    // 只在记下之后的那次渲染执行；run 每次渲染都是新的，用当时的
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [asked]);
  return () => setAsked(count => count + 1);
};
