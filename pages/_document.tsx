import React from 'react';
import { Html, Head, Main, NextScript } from 'next/document';

export default function Document() {
  return (
    <Html lang="en">
      <Head>
        {/* PWA Manifest */}
        <link rel="manifest" href="/manifest.json" />
        
        {/* PWA 图标 */}
        <link rel="icon" href="/favicon.ico" />
        <link rel="apple-touch-icon" href="/icon-192.png" />
        
        {/* 浏览器工具栏的颜色：和页面底色一致（tailwind.config.js 的 ios-bg） */}
        <meta name="theme-color" content="#f2f2f7" />
        <meta name="apple-mobile-web-app-capable" content="yes" />
        <meta name="apple-mobile-web-app-status-bar-style" content="default" />
        <meta name="apple-mobile-web-app-title" content="Word Learning" />
        
        {/* PWA 描述 */}
        <meta name="description" content="Adaptive Chinese vocabulary learning for intermediate learners, guided by the Vocabulary Knowledge Scale" />
        <meta name="keywords" content="Chinese vocabulary,HSK,Mandarin,VKS,adaptive learning,spaced repetition" />
        
        {/* 视口设置 */}
        {/* 允许双指缩放（看清汉字笔画、无障碍）；viewport-fit=cover 才能让 iOS 上的
            env(safe-area-inset-*) 取到真实的刘海/底部安全区 */}
        {/* interactive-widget：安卓 Chrome 弹出键盘时页面高度跟着缩短，吸底的按钮（如练习的 Check）停在键盘上方；iOS 不认，不受影响 */}
        <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover, interactive-widget=resizes-content" />
      </Head>
      <body>
        <Main />
        <NextScript />
      </body>
    </Html>
  );
}

