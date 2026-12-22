import React from 'react';
import { Loader2 } from 'lucide-react';
import { useCarriedClickGuard } from '@/src/hooks/useClickSettle';

type Props = React.ButtonHTMLAttributes<HTMLButtonElement> & {
  /** 提交中：按钮保持原来的颜色，文字换成转圈，不能再点 */
  loading?: boolean;
};

const SHAPE = 'relative w-full min-h-[52px] desk:min-h-14 px-6 rounded-full inline-flex items-center justify-center text-[17px] desk:text-lg font-semibold transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-ios-tint focus-visible:ring-offset-2 focus-visible:ring-offset-ios-bg';

/** 转圈时文字还在（看不见，读屏器照常读出按钮叫什么），按钮宽窄不变 */
const Label = ({ loading, children }: { loading: boolean; children: React.ReactNode }) => (
  <>
    <span className={loading ? 'opacity-0' : undefined}>{children}</span>
    {loading && <Loader2 size={22} className="absolute animate-spin" aria-hidden="true" />}
  </>
);

/** 上一页（或刚才那个按钮）连点的第二下不收；type=submit 没有 onClick，由表单自己防重复提交 */
const useGuarded = (onClick: Props['onClick']): Props['onClick'] => {
  const accept = useCarriedClickGuard();
  return onClick && (event => { if (accept(event)) onClick(event); });
};

/** 主按钮（同 App）：蓝色胶囊形，文字句首大写。一屏只有一个 */
export const PrimaryButton = React.forwardRef<HTMLButtonElement, Props>(({ loading = false, disabled, className = '', children, onClick, ...props }, ref) => (
  <button
    ref={ref}
    type="button"
    {...props}
    onClick={useGuarded(onClick)}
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
    onClick={useGuarded(onClick)}
    disabled={disabled || loading}
    aria-busy={loading || undefined}
    className={`${SHAPE} ${onCard ? 'bg-ios-bg' : 'bg-ios-surface'} ${destructive ? 'text-ios-red' : 'text-ios-label'} hover:bg-ios-fill active:bg-ios-fill ${disabled && !loading ? 'opacity-40' : ''} ${className}`}
  >
    <Label loading={loading}>{children}</Label>
  </button>
));
SecondaryButton.displayName = 'SecondaryButton';
