import React from 'react';
import { ChevronLeft, ChevronRight, Loader2 } from 'lucide-react';
import { noteClick, useCarriedClickGuard } from '@/src/hooks/useClickSettle';

type Props = React.ButtonHTMLAttributes<HTMLButtonElement> & {
  /** 提交中：按钮保持原来的颜色，文字换成转圈，不能再点 */
  loading?: boolean;
};

const PILL = 'relative w-full px-6 rounded-full inline-flex items-center justify-center text-body font-semibold transition-transform motion-safe:enabled:active:scale-[0.98] focus:outline-none focus-visible:ring-2 focus-visible:ring-offset-2';
const SHAPE = `${PILL} min-h-[54px] focus-visible:ring-ios-tint focus-visible:ring-offset-ios-surface`;
/** 深蓝画板里的：矮一点（画板四边已经留了空），焦点圈用白色，蓝的看不见 */
const SHAPE_ON_BRAND = `${PILL} min-h-[48px] focus-visible:ring-white focus-visible:ring-offset-ios-tint`;

/** 转圈时文字还在（看不见，读屏器照常读出按钮叫什么），按钮宽窄不变 */
const Label = ({ loading, children }: { loading: boolean; children: React.ReactNode }) => (
  <>
    <span className={loading ? 'opacity-0' : undefined}>{children}</span>
    {loading && <Loader2 size={22} className="absolute animate-spin" aria-hidden="true" />}
  </>
);

/** 主按钮（同 App）：蓝色胶囊形，文字句首大写。一屏只有一个 */
export const PrimaryButton = React.forwardRef<HTMLButtonElement, Props & {
  /** 放在深蓝画板（Panel tone="brand"）里时用白底蓝字：蓝按钮挨着蓝画板像两个按钮 */
  onBrand?: boolean;
}>(({ loading = false, disabled, onBrand = false, className = '', children, onClick, ...props }, ref) => (
  <button
    ref={ref}
    type="button"
    {...props}
    onClick={useCarriedClickGuard(onClick)}
    disabled={disabled || loading}
    aria-busy={loading || undefined}
    // 提交中仍用主色：灰底上的转圈几乎看不见，像一条空灰条
    className={`${onBrand
      ? `${SHAPE_ON_BRAND} ${disabled && !loading ? 'bg-white/25 text-white' : 'bg-white text-ios-tint hover:bg-ios-tint-bg active:bg-ios-tint-bg'}`
      : `${SHAPE} ${disabled && !loading ? 'bg-ios-fill text-ios-secondary' : 'bg-ios-tint text-white hover:bg-ios-tint-pressed active:bg-ios-tint-pressed'}`} ${className}`}
  >
    <Label loading={loading}>{children}</Label>
  </button>
));
PrimaryButton.displayName = 'PrimaryButton';

/** 次要按钮：浅灰胶囊、黑字，和主按钮同形状但不抢眼 */
export const SecondaryButton = React.forwardRef<HTMLButtonElement, Props & {
  /** 放在画板（浅灰底）里时用白底，不然看不出是按钮 */
  onCard?: boolean;
  /** 删除账号这类撤不回来的操作：红字 */
  destructive?: boolean;
}>(({ loading = false, disabled, onCard = false, destructive = false, className = '', children, onClick, ...props }, ref) => (
  <button
    ref={ref}
    type="button"
    {...props}
    onClick={useCarriedClickGuard(onClick)}
    disabled={disabled || loading}
    aria-busy={loading || undefined}
    className={`${SHAPE} ${onCard ? 'bg-ios-surface' : 'bg-ios-bg'} ${destructive ? 'text-ios-red' : 'text-ios-label'} hover:bg-ios-fill active:bg-ios-fill ${disabled && !loading ? 'opacity-40' : ''} ${className}`}
  >
    <Label loading={loading}>{children}</Label>
  </button>
));
SecondaryButton.displayName = 'SecondaryButton';

/** 题目下面的蓝字小按钮（I can’t listen right now、Write it instead）：没有底色，不和主按钮抢 */
export const TextButton = ({ className = 'mt-3', onClick, ...props }: React.ButtonHTMLAttributes<HTMLButtonElement>) => (
  <button
    type="button"
    {...props}
    onClick={event => { noteClick(event); onClick?.(event); }}
    className={`${className} mx-auto min-h-11 px-4 flex items-center rounded-full text-note font-semibold text-ios-tint enabled:hover:text-ios-tint-pressed enabled:active:opacity-60 disabled:text-ios-tertiary focus:outline-none focus-visible:ring-2 focus-visible:ring-ios-tint`}
  />
);

/** 主按钮旁边的圆形箭头按钮：上一个、下一个。和主按钮同高，浅灰底黑箭头（同次要按钮） */
export const PageButton = ({ direction, label, onClick, disabled }: { direction: 'back' | 'forward'; label: string; onClick: () => void; disabled?: boolean }) => {
  const Arrow = direction === 'back' ? ChevronLeft : ChevronRight;
  return (
    <button
      type="button"
      onClick={useCarriedClickGuard(onClick)}
      disabled={disabled}
      aria-label={label}
      className="shrink-0 w-[54px] min-h-[54px] rounded-full bg-ios-bg text-ios-label inline-flex items-center justify-center hover:bg-ios-fill active:bg-ios-fill disabled:opacity-40 focus:outline-none focus-visible:ring-2 focus-visible:ring-ios-tint focus-visible:ring-offset-2 focus-visible:ring-offset-ios-surface"
    >
      <Arrow size={24} strokeWidth={2.4} className={direction === 'back' ? '-ml-0.5' : '-mr-0.5'} aria-hidden="true" />
    </button>
  );
};
