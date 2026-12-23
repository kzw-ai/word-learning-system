import React from 'react';

/**
 * 页面底和排版（同 App 的 Screen，2026-12-22 起网页和 App 用同一套界面）：浅灰底，内容一栏。
 * 手机：占满一屏，内容区自己滚，footer（主按钮）贴在屏幕底部，离安全区 8px（同 App，同一台手机上按钮在同一处）。
 * 最宽 480px：手机竖屏（最宽的 iPhone 是 440px）都占满屏幕宽度，横屏时才限制。改这个数要连 Onboarding 和 WordHero 的 --col 一起改。
 * 电脑和平板（desk）：同样的内容和顺序，加宽到 600px、大一号；整页滚动，footer 跟在内容下面，不用把鼠标移到屏幕底下去点；内容比窗口长时停在窗口底部，一直点得到。
 */
export default function Screen({ nav, footer, children, center = false }: {
  nav?: React.ReactNode;
  footer?: React.ReactNode;
  children: React.ReactNode;
  /** 加载中、出错、空状态这类只有一两行字的页面：内容居中 */
  center?: boolean;
}) {
  return (
    <div className="flex justify-center min-h-[100dvh] bg-ios-bg text-ios-label">
      <div className={`w-full max-w-[480px] desk:max-w-[640px] h-[100dvh] flex flex-col ${center ? '' : 'desk:h-auto'}`}>
        {nav && <div className="shrink-0 pt-[env(safe-area-inset-top)] desk:pt-[max(0.75rem,3vh)] laptop:pt-2">{nav}</div>}
        {/* relative：里面 sr-only 的文字是绝对定位的，不圈在这里会把整页撑长 */}
        <div
          data-screen-scroll=""
          className={center
            ? 'relative flex-1 min-h-0 overflow-y-auto px-5 py-5 flex flex-col'
            : 'relative flex-1 desk:flex-none min-h-0 overflow-y-auto overflow-x-hidden desk:overflow-visible px-5 py-5 short:py-3 desk:pt-6 laptop:pt-4 desk:pb-0'}
        >
          {/* 居中用 my-auto，不用 justify-center：内容比屏幕高时（横屏、放大字体）后者会把开头顶出去，滚不回来 */}
          {center ? <div className="my-auto flex flex-col items-center gap-3 text-center">{children}</div> : children}
        </div>
        {footer && (
          <div className="shrink-0 px-5 pt-2 pb-[calc(env(safe-area-inset-bottom)+0.5rem)] desk:sticky desk:bottom-0 desk:bg-ios-bg desk:pt-6 laptop:pt-3 desk:pb-8 laptop:pb-3">{footer}</div>
        )}
      </div>
    </div>
  );
}
