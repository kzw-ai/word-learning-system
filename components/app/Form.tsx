import React, { useState } from 'react';

const BOX = 'bg-ios-surface rounded-xl desk:rounded-2xl min-h-[50px] desk:min-h-14';

/**
 * 登录、注册的输入框（同 App）：浅灰底上的白色圆角框，标签在上面用灰字。
 * password：右侧一个「Show / Hide」。hint：要求写在标签右边，不写成占位字（一输入就看不到了）。字号不小于 16px：iOS Safari 聚焦更小的输入框会放大页面
 */
export function FormField({ id, label, hint, password = false, ...props }: Omit<React.InputHTMLAttributes<HTMLInputElement>, 'type'> & {
  id: string;
  label: string;
  hint?: string;
  type?: 'text' | 'email';
  password?: boolean;
}) {
  const [shown, setShown] = useState(false);
  return (
    <div className="flex flex-col gap-1.5">
      <div className="px-1 flex items-baseline justify-between gap-3 text-[15px] desk:text-base text-ios-secondary">
        <label htmlFor={id} className="font-semibold">{label}</label>
        {hint && <span id={`${id}-hint`} className="text-sm desk:text-[15px]">{hint}</span>}
      </div>
      <div className={`${BOX} flex items-center focus-within:ring-2 focus-within:ring-ios-tint`}>
        <input
          id={id}
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          aria-describedby={hint ? `${id}-hint` : undefined}
          {...props}
          type={password ? (shown ? 'text' : 'password') : props.type ?? 'text'}
          className="flex-1 min-w-0 self-stretch px-4 rounded-[inherit] bg-transparent text-[17px] text-ios-label placeholder:text-ios-tertiary outline-none"
        />
        {password && (
          <button
            type="button"
            onClick={() => setShown(!shown)}
            aria-label={shown ? 'Hide password' : 'Show password'}
            className="min-h-11 px-4 shrink-0 rounded-xl text-[15px] font-semibold text-ios-tint hover:text-ios-tint-pressed focus:outline-none focus-visible:ring-2 focus-visible:ring-ios-tint"
          >
            {shown ? 'Hide' : 'Show'}
          </button>
        )}
      </div>
    </div>
  );
}

/** 开关一行：文字在左、开关在右，整行都能点。里面是一个透明的勾选框，键盘和读屏照常用 */
export function FormSwitch({ id, label, checked, onChange, disabled }: {
  id: string;
  label: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
}) {
  return (
    // 整行是一个 label：点哪里都能拨，不认 :has() 的旧浏览器也能画焦点框（见 styles/mobile.css）
    <label className={`${BOX} relative px-4 py-2 flex items-center gap-3 has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ios-tint`}>
      <span className="flex-1 text-base desk:text-[17px] leading-snug text-balance text-ios-label">{label}</span>
      <input
        id={id}
        type="checkbox"
        role="switch"
        checked={checked}
        disabled={disabled}
        onChange={e => onChange(e.target.checked)}
        className="peer absolute inset-0 w-full h-full opacity-0 cursor-pointer disabled:cursor-default"
      />
      <span aria-hidden="true" className={`w-[51px] h-[31px] p-0.5 shrink-0 rounded-full transition-colors peer-disabled:opacity-50 ${checked ? 'bg-ios-tint' : 'bg-[#c7c7cc]'}`}>
        <span className={`block w-[27px] h-[27px] rounded-full bg-white shadow-[0_1px_3px_rgba(0,0,0,0.2)] transition-transform ${checked ? 'translate-x-5' : ''}`} />
      </span>
    </label>
  );
}

/** 表单下面的去处：「No account yet? Sign up」，灰字里能点的那几个字是蓝色 */
export const FormLink = ({ children, action, onClick }: { children?: React.ReactNode; action: string; onClick: () => void }) => (
  <button
    type="button"
    onClick={onClick}
    className="self-center min-h-11 px-4 rounded-lg text-[15px] desk:text-base text-ios-secondary hover:opacity-70 active:opacity-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-ios-tint"
  >
    {children ? <>{children} <span className="font-semibold text-ios-tint">{action}</span></> : action}
  </button>
);
