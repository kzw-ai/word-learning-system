import React from 'react';
import { ArrowLeft, X } from 'lucide-react';
import { useCarriedClickGuard } from '@/src/hooks/useClickSettle';

/**
 * 顶栏（同 App）：高 52px，左边一个圆按钮（返回或退出），右边放这一页的附加操作或说明。
 * 标题不放在顶栏里，用 PageTitle 写在内容开头，大字、左对齐。
 * center：学习和练习页的进度条放这里，和退出按钮在同一行，省一行高度
 */
export default function NavBar({ left, center, right }: { left?: React.ReactNode; center?: React.ReactNode; right?: React.ReactNode }) {
  return (
    <div className="h-[52px] px-3 flex items-center gap-2">
      {left}
      <div className="flex-1 min-w-0">{center}</div>
      {right}
    </div>
  );
}

/** 顶栏左边的按钮：close 退出学习或练习（全屏任务），back 回上一页。图标没有字，label 给读屏器 */
export const NavIconButton = React.forwardRef<HTMLButtonElement, React.ButtonHTMLAttributes<HTMLButtonElement> & { kind: 'close' | 'back'; label: string }>(
  ({ kind, label, onClick, className = '', ...props }, ref) => {
    const Icon = kind === 'close' ? X : ArrowLeft;
    return (
      <button
        ref={ref}
        type="button"
        {...props}
        onClick={useCarriedClickGuard(onClick)}
        aria-label={label}
        title={label}
        className={`w-11 h-11 shrink-0 rounded-full inline-flex items-center justify-center text-ios-label hover:bg-ios-bg active:bg-ios-fill disabled:opacity-40 focus:outline-none focus-visible:ring-2 focus-visible:ring-ios-tint ${className}`}
      >
        <Icon size={26} strokeWidth={2.2} aria-hidden="true" />
      </button>
    );
  });
NavIconButton.displayName = 'NavIconButton';

/** 顶栏右边的文字按钮（How it works、Skip）：蓝字，能点 */
export const NavButton = React.forwardRef<HTMLButtonElement, React.ButtonHTMLAttributes<HTMLButtonElement>>(({ children, className = '', onClick, ...props }, ref) => (
  <button
    ref={ref}
    type="button"
    {...props}
    onClick={useCarriedClickGuard(onClick)}
    className={`min-h-11 min-w-11 px-2 inline-flex items-center justify-center rounded-lg text-note font-semibold text-ios-tint whitespace-nowrap hover:text-ios-tint-pressed active:opacity-60 disabled:text-ios-tertiary focus:outline-none focus-visible:ring-2 focus-visible:ring-ios-tint ${className}`}
  >
    {children}
  </button>
));
NavButton.displayName = 'NavButton';

/** 顶栏右侧的说明文字（不能点），比如「1 of 4」 */
export const NavNote = ({ children, label }: { children: React.ReactNode; label?: string }) => (
  <span className="shrink-0 pl-1 pr-2 text-note font-semibold text-ios-secondary tabular-nums whitespace-nowrap" aria-label={label}>{children}</span>
);
