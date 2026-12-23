import React from 'react';
import { AlertCircle, Loader2 } from 'lucide-react';
import { SecondaryButton } from '@/components/app/PillButton';

/**
 * 没取到内容：全站同一张卡、同一个位置（顶栏下面）、同一个按钮。标题说没取到什么，下面说怎么办，
 * 不把接口返回的原文显示出来（「The service is unavailable」学习者看不懂，也不知道该怎么办）
 */
export function LoadError({ title, children = 'Check your connection and try again.', onRetry, loading = false, buttonRef }: {
  title: string;
  children?: React.ReactNode;
  onRetry: () => void;
  loading?: boolean;
  /** 电脑上按回车就重试的页面，把它当主按钮交给 useAnswerKeys */
  buttonRef?: React.Ref<HTMLButtonElement>;
}) {
  return (
    <div role="alert" className="bg-ios-surface rounded-2xl desk:rounded-[20px] px-6 py-8 desk:py-10 flex flex-col items-center text-center">
      <AlertCircle size={30} strokeWidth={2.2} className="text-ios-red" aria-hidden="true" />
      <p className="mt-3 text-[17px] desk:text-xl font-semibold leading-snug text-balance">{title}</p>
      <p className="mt-1 text-[15px] desk:text-[17px] leading-snug text-balance text-ios-secondary">{children}</p>
      <SecondaryButton ref={buttonRef} onCard className="mt-6 max-w-xs" onClick={onRetry} loading={loading}>Try again</SecondaryButton>
    </div>
  );
}

/** 正在取内容：过一小会儿才显示，网快的时候不闪一下 */
export const Loading = ({ children }: { children: React.ReactNode }) => (
  <div role="status" className="loading-late mt-16 desk:mt-20 flex flex-col items-center gap-3 text-[15px] desk:text-[17px] text-ios-secondary">
    <Loader2 size={26} className="animate-spin" aria-hidden="true" />
    {children}
  </div>
);
