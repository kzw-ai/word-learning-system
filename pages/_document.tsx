import React from 'react';
import { Html, Head, Main, NextScript } from 'next/document';
import { UI_FONT_URL } from '@/src/lib/uiFont';

const SITE = 'https://learnchinese.kzwbelieve.top';
const DESCRIPTION = 'Learn the HSK 3 and HSK 4 words in five short steps each: characters, meaning, phrases, sentences, practice. Reviews come back just before you forget.';

export default function Document() {
  return (
    <Html lang="en">
      <Head>
        {/* 界面字体先取：不然打开时先用系统字体画一遍，字体到了再跳一下 */}
        <link rel="preload" href={UI_FONT_URL} as="font" type="font/woff2" crossOrigin="anonymous" />

        {/* PWA Manifest */}
        <link rel="manifest" href="/manifest.json" />
        
        {/* PWA 图标 */}
        <link rel="icon" href="/favicon.ico" />
        <link rel="apple-touch-icon" href="/icon-192.png" />
        
        {/* 浏览器工具栏的颜色：和页面底色一致 */}
        <meta name="theme-color" content="#ffffff" />
        <meta name="apple-mobile-web-app-capable" content="yes" />
        <meta name="apple-mobile-web-app-status-bar-style" content="default" />
        <meta name="apple-mobile-web-app-title" content="Word Learning" />
        
        {/* PWA 描述 */}
        <meta name="description" content={DESCRIPTION} />
        <meta name="keywords" content="Chinese vocabulary,HSK,Mandarin,VKS,adaptive learning,spaced repetition" />
        
        {/* 分享网址时的标题卡（微信、WhatsApp、Slack 等）。图是绝对地址，1200×630，由 scripts/make_share_image.py 生成 */}
        <meta property="og:type" content="website" />
        <meta property="og:site_name" content="Word Learning" />
        <meta property="og:title" content="Word Learning: HSK 3 and HSK 4 vocabulary" />
        <meta property="og:description" content={DESCRIPTION} />
        <meta property="og:url" content={`${SITE}/`} />
        <meta property="og:image" content={`${SITE}/share.png`} />
        <meta property="og:image:width" content="1200" />
        <meta property="og:image:height" content="630" />
        <meta name="twitter:card" content="summary_large_image" />
        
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

