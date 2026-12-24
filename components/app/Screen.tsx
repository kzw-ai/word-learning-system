import React from 'react';
import TabBar, { type Tab } from '@/components/app/TabBar';

/**
 * 页面外壳（同 App 的 Screen）：白底，顶栏、内容、底栏从上到下。内容区自己滚，底栏贴住屏幕底部。
 * 手机占满屏幕；电脑和平板上整个应用装在一个手机大小的面板里（styles/globals.css 的 .app-shell），这里不用管，排版一样。
 * 内容区里的那一层至少和内容区一样高、是纵向 flex：页面的 main 写 flex-1，让画板用 flex-1 撑满，按钮和选项落在拇指够得到的下半屏，下面不空着。
 * 内容滚到顶栏、底栏时渐隐，不硬切一刀：看得出那边还有内容
 */
export default function Screen({ nav, footer, sheet, tab, children, center = false, wide = false }: {
  nav?: React.ReactNode;
  /** 主按钮。各页的主按钮都在屏幕底部同一处 */
  footer?: React.ReactNode;
  /** 代替 footer 的结果面板（答完一题从底部升起），自己带颜色和圆角，见 ResultSheet */
  sheet?: React.ReactNode;
  /** 四个主页面（学习、复习、进度、设置）：底部放标签栏，写当前是哪一个。学习、练习这类全屏任务不放 */
  tab?: Tab;
  children: React.ReactNode;
  /** 加载中、空状态这类只有一两行字的页面：内容居中 */
  center?: boolean;
  /** 横过来的手机上放宽到两栏（填字：左边题目、右边手写格） */
  wide?: boolean;
}) {
  return (
    <div className={`mx-auto w-full max-w-[480px] ${wide ? 'flat:max-w-[720px]' : ''} h-[var(--app-h)] flex flex-col bg-ios-surface text-ios-label`}>
      {nav && (
        <div className="relative z-10 has-[[role=menu]]:z-20 shrink-0 bg-ios-surface pt-[var(--safe-t)] after:pointer-events-none after:absolute after:inset-x-0 after:top-full after:h-3 after:bg-gradient-to-b after:from-ios-surface after:to-ios-surface/0">
          {nav}
        </div>
      )}
      {/* relative：里面 sr-only 的文字是绝对定位的，不圈在这里会把整页撑长 */}
      <div data-screen-scroll="" className="relative flex-1 min-h-0 overflow-y-auto overflow-x-hidden">
        {/* 居中用 my-auto，不用 justify-center：内容比屏幕高时（横屏、放大字体）后者会把开头顶出去，滚不回来 */}
        <div className={`min-h-full flex flex-col px-5 pt-3 pb-5 short:pb-3 ${nav ? '' : 'pt-[calc(var(--safe-t)+0.75rem)]'}`}>
          {center ? <div className="my-auto flex flex-col items-center gap-3 text-center">{children}</div> : children}
        </div>
      </div>
      {sheet || (footer && (
        <div className={`relative z-10 shrink-0 bg-ios-surface px-5 pt-1 ${tab ? 'pb-3' : 'pb-[calc(var(--safe-b)+0.5rem)]'} before:pointer-events-none before:absolute before:inset-x-0 before:bottom-full before:h-5 short:before:h-3 before:bg-gradient-to-t before:from-ios-surface before:to-ios-surface/0`}>
          {footer}
        </div>
      ))}
      {tab && <TabBar current={tab} fade={!sheet && !footer} />}
    </div>
  );
}
