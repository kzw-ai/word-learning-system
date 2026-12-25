import React, { useState } from 'react';
import { NoticeLine } from '@/components/app/icons';
import { useCarriedClickGuard } from '@/src/hooks/useClickSettle';


/**
 * 键盘上的回车写着「下一项」（enterKeyHint="next"）时真的移到下一格：下一格还空着就移过去，都填了就照常提交。
 * 拼音输入法确认候选词的那次回车不算
 */
const nextOnEnter = (event: React.KeyboardEvent<HTMLInputElement>) => {
  if (event.key !== 'Enter' || event.nativeEvent.isComposing || event.keyCode === 229) return;
  const fields = Array.from(event.currentTarget.form?.querySelectorAll<HTMLInputElement>('input:not([type="checkbox"])') ?? []);
  const next = fields[fields.indexOf(event.currentTarget) + 1];
  if (!next || next.value) return;
  event.preventDefault();
  next.focus();
};

/**
 * 登录、注册的输入框：白底加一圈细边（能动手的地方都是白底描边，同选择题的选项），标签在上面用灰字。
 * password：右侧一个「Show / Hide」。hint：要求写在标签右边，不写成占位字（一输入就看不到了）；标签已经说了是什么，也不再用占位字重复一遍。
 * error：这一格哪里不对，写在框下面，框描红边。字号不小于 16px：iOS Safari 聚焦更小的输入框会放大页面
 */
export function FormField({ id, label, hint, error, password = false, ...props }: Omit<React.InputHTMLAttributes<HTMLInputElement>, 'type'> & {
  id: string;
  label: string;
  hint?: string;
  error?: string | null;
  type?: 'text' | 'email';
  password?: boolean;
}) {
  const [shown, setShown] = useState(false);
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-end justify-between gap-3 text-note text-ios-secondary">
        <label htmlFor={id} className="shrink-0 font-semibold">{label}</label>
        {hint && <span id={`${id}-hint`} className="text-right text-balance">{hint}</span>}
      </div>
      {/* 出错的格子有光标时红框留着，外面再加一圈蓝：换成蓝框的话，两格都错时看着只错了一格。
          平时的描边和白底的对比度是 3.1，看得清哪里能填 */}
      <div className={`min-h-[54px] rounded-chip bg-ios-surface flex items-center ring-inset ring-[1.5px] focus-within:ring-2 ${error ? 'ring-ios-red focus-within:outline focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-ios-tint' : 'ring-[#8a92aa] focus-within:ring-ios-tint'}`}>
        <input
          id={id}
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          aria-invalid={error ? true : undefined}
          aria-describedby={[error && `${id}-error`, hint && `${id}-hint`].filter(Boolean).join(' ') || undefined}
          onKeyDown={props.enterKeyHint === 'next' ? nextOnEnter : undefined}
          {...props}
          type={password ? (shown ? 'text' : 'password') : props.type ?? 'text'}
          // scroll-mt：报错后光标移到这一格时，上面的标签也露出来，不停在顶栏后面
          className="scroll-mt-12 flex-1 min-w-0 self-stretch px-4 rounded-[inherit] bg-transparent text-body text-ios-label placeholder:text-ios-secondary outline-none"
        />
        {password && (
          <button
            type="button"
            onClick={() => setShown(!shown)}
            aria-label={shown ? 'Hide password' : 'Show password'}
            className="min-h-11 px-4 shrink-0 rounded-chip text-note font-semibold text-ios-tint hover:text-ios-tint-pressed focus:outline-none focus-visible:ring-2 focus-visible:ring-ios-tint"
          >
            {shown ? 'Hide' : 'Show'}
          </button>
        )}
      </div>
      {error && <NoticeLine id={`${id}-error`}>{error}</NoticeLine>}
    </div>
  );
}

/** 整张表的出错提示，紧挨着提交按钮：放在表单最上面的话，小屏上点完按钮看不到。服务器给的句子有的没句号，补上；sign-up 这类词不从连字符处拆行 */
export const FormError = ({ children }: { children: string }) => (
  <NoticeLine role="alert">
    {(/[.!?…]$/.test(children) ? children : `${children}.`).split(/(\w+-\w+)/).map((part, i) => (i % 2 ? <span key={i} className="whitespace-nowrap">{part}</span> : part))}
  </NoticeLine>
);

/** 按顺序把光标移到第一个出错的框 */
export const focusFirstError = (errors: Record<string, string | null | undefined>) => {
  const first = Object.keys(errors).find(id => errors[id]);
  if (first) document.getElementById(first)?.focus();
  return Boolean(first);
};

/**
 * 开关一行：文字在左、开关在右，整行都能点。里面是一个透明的勾选框，键盘和读屏照常用。
 * panel：和列表画板（ListRow）放在同一页时用一样的圆角和高度；默认的和输入框一样
 */
export function FormSwitch({ id, label, checked, onChange, disabled, panel = false }: {
  id: string;
  label: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
  panel?: boolean;
}) {
  return (
    // 整行是一个 label：点哪里都能拨，不认 :has() 的旧浏览器也能画焦点框（见 styles/mobile.css）
    <label className={`${panel ? 'min-h-[56px] rounded-panel' : 'min-h-[54px] rounded-chip'} bg-ios-bg relative px-4 py-2 flex items-center gap-3 has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ios-tint`}>
      <span className="flex-1 text-body leading-snug text-balance text-ios-label">{label}</span>
      <input
        id={id}
        type="checkbox"
        role="switch"
        checked={checked}
        disabled={disabled}
        onChange={e => onChange(e.target.checked)}
        className="peer absolute inset-0 w-full h-full opacity-0 cursor-pointer disabled:cursor-default"
      />
      <span aria-hidden="true" className={`w-[51px] h-[31px] p-[2px] shrink-0 rounded-full transition-colors peer-disabled:opacity-50 forced-colors:border ${checked ? 'bg-ios-tint' : 'bg-ios-tertiary'}`}>
        <span className={`block w-[27px] h-[27px] rounded-full bg-white shadow-[0_1px_3px_rgba(0,0,0,0.2)] forced-colors:bg-[ButtonText] transition-transform ${checked ? 'translate-x-[20px]' : ''}`} />
      </span>
    </label>
  );
}

/** 表单下面的去处：「No account yet? Sign up」，灰字里能点的那几个字是蓝色。destructive：删号，红字 */
export const FormLink = ({ children, action, onClick, destructive = false, disabled }: {
  children?: React.ReactNode;
  action: string;
  onClick: () => void;
  destructive?: boolean;
  disabled?: boolean;
}) => (
  <button
    type="button"
    onClick={useCarriedClickGuard(onClick)}
    disabled={disabled}
    className={`self-center min-h-11 px-4 rounded-chip text-note ${destructive ? 'text-ios-red' : 'text-ios-secondary'} enabled:hover:opacity-70 enabled:active:opacity-50 disabled:opacity-40 focus:outline-none focus-visible:ring-2 focus-visible:ring-ios-tint`}
  >
    {children ? <>{children} <span className="font-semibold text-ios-tint">{action}</span></> : action}
  </button>
);
