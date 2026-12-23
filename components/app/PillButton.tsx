import React from 'react';
import { ChevronLeft, ChevronRight, Loader2 } from 'lucide-react';
import { useCarriedClickGuard } from '@/src/hooks/useClickSettle';

type Props = React.ButtonHTMLAttributes<HTMLButtonElement> & {
  /** 提交中：按钮保持原来的颜色，文字换成转圈，不能再点 */
  loading?: boolean;
};

const SHAPE = 'relative w-full min-h-[52px] desk:min-h-14 px-6 rounded-full inline-flex items-center justify-center text-[17px] desk:text-lg font-semibold motion-safe:enabled:active:scale-[0.98] focus:outline-none focus-visible:ring-2 focus-visible:ring-ios-tint focus-visible:ring-offset-2 focus-visible:ring-offset-ios-bg';

/** 转圈时文字还在（看不见，读屏器照常读出按钮叫什么），按钮宽窄不变 */
const Label = ({ loading, children }: { loading: boolean; children: React.ReactNode }) => (
  <>
    <span className={loading ? 'opacity-0' : undefined}>{children}</span>
    {loading && <Loader2 size={22} className="absolute animate-spin" aria-hidden="true" />}
  </>
);

/** 主按钮（同 App）：蓝色胶囊形，文字句首大写。一屏只有一个 */
export const PrimaryButton = React.forwardRef<HTMLButtonElement, Props>(({ loading = false, disabled, className = '', children, onClick, ...props }, ref) => (
  <button
    ref={ref}
    type="button"
    {...props}
    onClick={useCarriedClickGuard(onClick)}
    disabled={disabled || loading}
    aria-busy={loading || undefined}
    // 提交中仍用主色：灰底上的转圈几乎看不见，像一条空灰条
    className={`${SHAPE} ${disabled && !loading ? 'bg-ios-fill text-ios-secondary' : 'bg-ios-tint text-white hover:bg-ios-tint-pressed active:bg-ios-tint-pressed'} ${className}`}
  >
    <Label loading={loading}>{children}</Label>
  </button>
));
PrimaryButton.displayName = 'PrimaryButton';

/** 次要按钮：白色胶囊、黑字，和主按钮同形状但不抢眼 */
export const SecondaryButton = React.forwardRef<HTMLButtonElement, Props & {
  /** 放在白卡片、提示层里时用浅灰底，不然看不出是按钮 */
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
    className={`${SHAPE} ${onCard ? 'bg-ios-bg' : 'bg-ios-surface'} ${destructive ? 'text-ios-red' : 'text-ios-label'} hover:bg-ios-fill active:bg-ios-fill ${disabled && !loading ? 'opacity-40' : ''} ${className}`}
  >
    <Label loading={loading}>{children}</Label>
  </button>
));
SecondaryButton.displayName = 'SecondaryButton';

/** 主按钮旁边的圆形箭头按钮：上一个、下一个。和主按钮同高，白底黑箭头（同次要按钮） */
export const PageButton = ({ direction, label, onClick, disabled }: { direction: 'back' | 'forward'; label: string; onClick: () => void; disabled?: boolean }) => {
  const Arrow = direction === 'back' ? ChevronLeft : ChevronRight;
  return (
    <button
      type="button"
      onClick={useCarriedClickGuard(onClick)}
      disabled={disabled}
      aria-label={label}
      className="shrink-0 w-[52px] desk:w-14 min-h-[52px] desk:min-h-14 rounded-full bg-ios-surface text-ios-label inline-flex items-center justify-center hover:bg-ios-fill active:bg-ios-fill disabled:opacity-40 focus:outline-none focus-visible:ring-2 focus-visible:ring-ios-tint focus-visible:ring-offset-2 focus-visible:ring-offset-ios-bg"
    >
      <Arrow size={24} strokeWidth={2.4} className={direction === 'back' ? '-ml-0.5' : '-mr-0.5'} aria-hidden="true" />
    </button>
  );
};
