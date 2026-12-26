import React from 'react';
import { Check, X } from 'lucide-react';

/** tried：选择题第一次选错的那一项，不能再选，正确答案还没揭晓 */
export type OptionState = 'idle' | 'picked' | 'right' | 'wrong' | 'tried' | 'dimmed';

const EDGE = 'shadow-[inset_0_0_0_1.5px_theme(colors.ios.edge),0_3px_0_theme(colors.ios.edge)]';

const LOOK: Record<OptionState, string> = {
  // 白底、描边、厚底边：和浅灰的题干分得开，一看就能按；按下去沉三个像素，底边消失
  idle: `bg-ios-surface text-ios-label ${EDGE} enabled:active:translate-y-[3px] enabled:active:shadow-[inset_0_0_0_1.5px_theme(colors.ios.edge)] enabled:hover:bg-ios-bg`,
  // 选中和答完以后字还是黑的，颜色只在底、圈和勾叉上：汉字染了色认得更慢
  picked: 'bg-ios-tint-bg text-ios-label ring-2 ring-inset ring-ios-tint',
  right: 'bg-ios-green-bg text-ios-label ring-2 ring-inset ring-ios-green',
  wrong: 'bg-ios-red-bg text-ios-label ring-2 ring-inset ring-ios-red',
  tried: 'bg-ios-red-bg text-ios-secondary',
  dimmed: 'bg-ios-surface text-ios-tertiary shadow-[inset_0_0_0_1.5px_theme(colors.ios.separator)]',
};

// 中文选项（外面包一层 lang="zh-CN"）用黑体：认读的字和手机、路牌、菜单上看到的一样
const HANZI = '[&>[lang]]:font-zh [&>[lang]]:font-medium';

/**
 * 选择题的一个选项：两列的大方块，中文用黑体大字。选中蓝圈，答对绿、答错红，角上一个勾或叉（不只靠颜色分）。
 * long：选项是英文意思或四个字以上的中文时用一列的长条，字小一号。
 * 方块的最小高度可以由外面的 --opt 定（练习页按屏幕高矮算，见 QuestionCard）
 */
export const OptionTile = React.forwardRef<HTMLButtonElement, React.ButtonHTMLAttributes<HTMLButtonElement> & {
  state?: OptionState;
  long?: boolean;
  /** 三个字的词：字小一号，勾叉小一点、贴着角，答完不压在字上 */
  tight?: boolean;
  /** 电脑上按数字键选：显示 1 到 4 */
  hotkey?: number;
}>(({ state = 'idle', long = false, tight = false, hotkey, children, className = '', ...props }, ref) => {
  const marked = state === 'right' || state === 'wrong' || state === 'tried';
  return (
    <button
      ref={ref}
      type="button"
      {...props}
      className={`relative w-full rounded-tile flex items-center transition-[transform,box-shadow] duration-75 focus:outline-none focus-visible:ring-2 focus-visible:ring-ios-tint ${long
        ? 'min-h-[60px] short:min-h-[52px] pl-5 mouse:pl-9 pr-12 py-2.5 text-left text-lead font-medium [&>[lang]]:text-[26px] [&>[lang]]:leading-tight'
        : 'min-h-[var(--opt,100px)] short:min-h-[var(--opt,72px)] px-3 py-1 justify-center text-center text-[30px] short:text-[26px] leading-tight'} ${tight ? '!text-[26px] [@media(min-width:360px)_and_(max-width:389px)]:!text-[23px] narrow:!text-[20px] flat:!text-[22px]' : ''} ${HANZI} ${LOOK[state]} ${className}`}
    >
      {children}
      {hotkey !== undefined && !marked && (
        <span aria-hidden="true" className={`hidden mouse:block absolute left-3 font-sans text-cap font-semibold text-ios-secondary ${long ? 'top-1/2 -translate-y-1/2' : 'top-2'}`}>{hotkey}</span>
      )}
      {marked && (
        <span className={`pop-in absolute ${long ? 'right-3.5 top-1/2 -mt-3' : tight ? 'top-1 right-1' : 'top-2.5 right-2.5'} ${tight ? 'w-5 h-5' : 'w-6 h-6'} rounded-full text-white inline-flex items-center justify-center ${state === 'right' ? 'bg-ios-green' : 'bg-ios-red'}`}>
          {state === 'right' ? <Check size={15} strokeWidth={3.2} aria-hidden="true" /> : <X size={15} strokeWidth={3.2} aria-hidden="true" />}
        </span>
      )}
    </button>
  );
});
OptionTile.displayName = 'OptionTile';
