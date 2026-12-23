import React from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useCarriedClickGuard } from '@/src/hooks/useClickSettle';

/**
 * 顶栏（同 App，参照 iOS 导航栏）：标题居中，两侧是不带边框的文字按钮。
 * 两侧等宽让标题居中；窄屏上一侧放不下时标题往另一侧让，不重叠。
 * 导航控件只用黑灰，蓝色留给页面里的主要操作和内容里能点的东西。
 */
export default function NavBar({ title, left, right }: { title: React.ReactNode; left?: React.ReactNode; right?: React.ReactNode }) {
  return (
    <div className="flex items-center gap-2 min-h-11 px-3 desk:px-5">
      <div className="flex-1 basis-0 min-w-fit flex items-center">{left}</div>
      <h1 className="text-[17px] narrow:text-base narrow:tracking-tight desk:text-xl font-semibold text-ios-label truncate min-w-0">{title}</h1>
      <div className="flex-1 basis-0 min-w-fit flex items-center justify-end">{right}</div>
    </div>
  );
}

export const NavButton = React.forwardRef<HTMLButtonElement, React.ButtonHTMLAttributes<HTMLButtonElement> & {
  /** back 在文字前加「‹」，forward 在文字后加「›」 */
  direction?: 'back' | 'forward';
}>(({ direction, children, className = '', onClick, ...props }, ref) => (
    <button
      ref={ref}
      type="button"
      {...props}
      onClick={useCarriedClickGuard(onClick)}
      className={`min-h-11 min-w-11 px-1 inline-flex items-center gap-0.5 rounded-lg text-[17px] text-ios-label whitespace-nowrap hover:opacity-60 active:opacity-50 disabled:text-ios-tertiary disabled:hover:opacity-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-ios-tint ${className}`}
    >
      {direction === 'back' && <ChevronLeft size={22} strokeWidth={2.4} className="-ml-1" aria-hidden="true" />}
      {children}
      {direction === 'forward' && <ChevronRight size={22} strokeWidth={2.4} className="-mr-1" aria-hidden="true" />}
    </button>
));
NavButton.displayName = 'NavButton';

/** 顶栏右侧的说明文字（不能点），比如「1 of 4」。右边和下面卡片的右边对齐 */
export const NavNote = ({ children, label }: { children: React.ReactNode; label?: string }) => (
  <span className="mr-2 desk:mr-0 text-[15px] desk:text-[17px] font-semibold text-ios-secondary tabular-nums whitespace-nowrap" aria-label={label}>{children}</span>
);
