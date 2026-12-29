import Head from 'next/head';
import React from 'react';
import { useLearningSession } from '@/src/context/LearningSessionContext';

/**
 * 浏览器标签页的标题跟着这一页显示的内容走（登录表单是 Sign in，账号页是 Account；删好了是 Learning data deleted）。
 * _app 也给每一页写了标题，两边都写时最后渲染的生效，它在学习位置变化时会再渲染一次，所以这里也跟着学习位置渲染，总在它后面
 */
export default function TabTitle({ children }: { children: string }) {
  useLearningSession();
  return <Head><title>{`${children} · Zici`}</title></Head>;
}
