import React from 'react';
import { ResultIcon } from '@/components/app/icons';

/**
 * 答完一题从底部升起的结果面板：代替 Screen 的 footer（传给 sheet）。绿底答对、红底答错，
 * 大勾或大叉和一句话，中间放正确的词或整条搭配，最下面是 Continue（和底栏的主按钮在同一处，不用挪手）。
 * 内容多时面板最高占屏幕的六成，自己滚，Continue 一直看得见。横过来的手机上按钮放右边，不占高度（小一点的手机上窄一些，地方留给左边的字）
 */
const ResultSheet = React.forwardRef<HTMLDivElement, Omit<React.HTMLAttributes<HTMLDivElement>, 'title'> & {
  correct: boolean;
  title: React.ReactNode;
  children?: React.ReactNode;
  action: React.ReactNode;
}>(({ correct, title, children, action, ...props }, ref) => (
  <div
    ref={ref}
    {...props}
    className={`sheet-up relative z-10 shrink-0 max-h-[62%] flex flex-col flat:flex-row flat:items-end rounded-t-[28px] outline-none ${correct ? 'bg-ios-green-bg' : 'bg-ios-red-bg'}`}
  >
    <div className="min-h-0 flat:max-h-full flat:flex-1 overflow-y-auto px-5 pt-5 short:pt-4 pb-4 short:pb-2.5">
      <h2 className="flex items-center gap-3 text-[25px] short:text-[22px] leading-tight font-bold tracking-[-0.01em] text-ios-label">
        <ResultIcon correct={correct} className="pop-in w-9 h-9 short:w-8 short:h-8" />
        {title}
      </h2>
      {children && <div className="mt-3 short:mt-2">{children}</div>}
    </div>
    <div className="shrink-0 flat:w-[clamp(220px,34vw,300px)] px-5 pt-1 pb-[calc(var(--safe-b)+0.5rem)]">{action}</div>
  </div>
));
ResultSheet.displayName = 'ResultSheet';
export default ResultSheet;
