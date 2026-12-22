import { TimeTracker } from '@/utils/timeTracker';

/**
 * 取消还在路上的整页加载（目标页的代码没加载到、Next 改用整页跳转，又迟迟没到）：不取消的话它之后还会跳过去，
 * 把人从正在用的页面带走。window.stop() 也会掐掉整个页面文档在途的请求（结束会话、事件上报、档位补写，这一页和之前
 * 离开的页面的都算）：让各个追踪器等它们结算后补发。学习位置的保存、练习页的作答失败了自己会重传
 */
export const stopPendingLoad = () => {
  try {
    window.stop();
  } catch {
    /* 取消不了就算了 */
  }
  TimeTracker.recoverAllAfterStop();
};
