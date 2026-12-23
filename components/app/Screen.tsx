import React from 'react';

/**
 * 页面底和排版（同 App 的 Screen，2026-12-22 起网页和 App 用同一套界面）：浅灰底，内容一栏。
 * 手机：占满一屏，内容区自己滚，footer（主按钮）贴在屏幕底部，离安全区 8px（同 App，同一台手机上按钮在同一处）。
 * 最宽 480px：手机竖屏（最宽的 iPhone 是 440px）都占满屏幕宽度，横屏时才限制。改这个数要连 Onboarding 和 WordHero 的 --col 一起改。
 * 电脑和平板（desk）：同样的内容和顺序，加宽到 600px、大一号；整页滚动，顶栏一直停在窗口顶部、footer 停在窗口底部（同手机）。
 * 以前电脑上 footer 跟在内容下面，一个词学下来 Continue 每一步都换位置（窗口高 900 时在 740、351、300、576），鼠标要追着点。
 *
 * 内容滚到顶栏、底栏时渐隐，不硬切一刀：看得出那边还有内容。渐隐的高度等于内容区自己的留白，滚到头时盖不到内容
 */
export default function Screen({ nav, footer, children, center = false, wide = false }: {
  nav?: React.ReactNode;
  footer?: React.ReactNode;
  children: React.ReactNode;
  /** 加载中、空状态这类只有一两行字的页面：内容居中 */
  center?: boolean;
  /** 横过来的手机上放宽到两栏（填字：左边题目、右边手写格） */
  wide?: boolean;
}) {
  return (
    <div className="flex justify-center min-h-[100dvh] bg-ios-bg text-ios-label">
      <div className={`w-full max-w-[480px] desk:max-w-[640px] h-[100dvh] flex flex-col ${wide ? 'flat:max-w-[720px]' : ''} ${center ? '' : 'desk:h-auto desk:min-h-[100dvh]'}`}>
        {nav && (
          // 顶栏里的菜单开着时（首页的账号菜单）顶栏在最上：点菜单外面收起，点底栏的主按钮也先收起，不会直接去学习
          <div className="relative desk:sticky desk:top-0 z-10 has-[[role=menu]]:z-20 shrink-0 bg-ios-bg pt-[env(safe-area-inset-top)] desk:pt-[max(0.75rem,3vh)] laptop:pt-2 after:pointer-events-none after:absolute after:inset-x-0 after:top-full after:h-4 short:after:h-3 after:bg-gradient-to-b after:from-ios-bg after:to-ios-bg/0">
            {nav}
          </div>
        )}
        {/* relative：里面 sr-only 的文字是绝对定位的，不圈在这里会把整页撑长 */}
        <div
          data-screen-scroll=""
          className={center
            ? 'relative flex-1 min-h-0 overflow-y-auto px-5 py-5 flex flex-col'
            : 'relative flex-1 desk:flex-[1_0_auto] min-h-0 overflow-y-auto overflow-x-hidden desk:overflow-visible px-5 py-5 short:py-3 desk:pt-6 laptop:pt-4 desk:pb-6 laptop:pb-3'}
        >
          {/* 居中用 my-auto，不用 justify-center：内容比屏幕高时（横屏、放大字体）后者会把开头顶出去，滚不回来 */}
          {center ? <div className="my-auto flex flex-col items-center gap-3 text-center">{children}</div> : children}
        </div>
        {footer && (
          <div className="relative z-10 shrink-0 bg-ios-bg px-5 pt-2 desk:pt-0 pb-[calc(env(safe-area-inset-bottom)+0.5rem)] desk:sticky desk:bottom-0 desk:pb-8 laptop:pb-3 before:pointer-events-none before:absolute before:inset-x-0 before:bottom-full before:h-5 short:before:h-3 desk:before:h-6 laptop:before:h-3 before:bg-gradient-to-t before:from-ios-bg before:to-ios-bg/0">
            {footer}
          </div>
        )}
      </div>
    </div>
  );
}
