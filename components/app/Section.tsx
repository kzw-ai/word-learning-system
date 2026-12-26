import React from 'react';
import { ChevronRight, type LucideIcon } from 'lucide-react';
import { useCarriedClickGuard } from '@/src/hooks/useClickSettle';

const TONES = { plain: 'bg-ios-bg', brand: 'bg-ios-tint text-white' };

/**
 * 画板：白页面上的一块底，托住这一页的主角（大字、日历、题干）或一组列表。没有边框和阴影，高度跟着内容走，不留一大块空的。
 * tone brand：深蓝实底，一屏最多一块，只给正在学的词（里面的汉字放在白色田字格上，见 WordTiles）和今天要复习几个；里面的字用白色
 */
export const Panel = React.forwardRef<HTMLDivElement, React.HTMLAttributes<HTMLDivElement> & { tone?: keyof typeof TONES }>(({ children, tone = 'plain', className = '', ...props }, ref) => (
  <div ref={ref} {...props} className={`${TONES[tone]} rounded-panel ${className}`}>{children}</div>
));
Panel.displayName = 'Panel';

/** 分组：小标题下面跟内容。action 放标题右边（蓝字，能点） */
export function Section({ title, action, className = '', children }: { title: string; action?: React.ReactNode; className?: string; children: React.ReactNode }) {
  return (
    <section aria-label={title} className={`flex flex-col gap-2.5 ${className}`}>
      <div className="flex items-baseline justify-between gap-3">
        <h2 className="text-lead font-bold text-ios-label">{title}</h2>
        {action}
      </div>
      {children}
    </section>
  );
}

/** 列表的一行：图标、标签、右侧灰字和箭头。放在 Panel 里，几行之间有细线 */
export function ListRow({ icon: Icon, label, detail, onClick, destructive = false, chevron = true, ...props }: React.ButtonHTMLAttributes<HTMLButtonElement> & {
  icon?: LucideIcon;
  label: React.ReactNode;
  detail?: React.ReactNode;
  /** 删除账号这类撤不回来的操作：红字 */
  destructive?: boolean;
  /** 点了不是去下一页（退出登录）时不放箭头 */
  chevron?: boolean;
}) {
  return (
    <button
      type="button"
      {...props}
      onClick={useCarriedClickGuard(onClick)}
      className="group w-full pl-4 text-left text-body flex items-center gap-3.5 hover:bg-ios-fill active:bg-ios-fill disabled:opacity-50 first:rounded-t-[inherit] last:rounded-b-[inherit] focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ios-tint"
    >
      {Icon && <Icon size={22} strokeWidth={2} className={`shrink-0 ${destructive ? 'text-ios-red' : 'text-ios-secondary'}`} aria-hidden="true" />}
      {/* 细线从文字左边开始，不贯穿整行 */}
      <span className="flex-1 min-w-0 min-h-[56px] py-2 pr-4 flex items-center gap-3 border-t border-ios-separator group-first:border-t-0">
        <span className={`flex-1 min-w-0 leading-snug ${destructive ? 'text-ios-red' : 'text-ios-label'}`}>{label}</span>
        {detail !== undefined && <span className="text-ios-secondary tabular-nums whitespace-nowrap">{detail}</span>}
        {chevron && <ChevronRight size={18} strokeWidth={2.4} className="-ml-1 -mr-1 text-ios-tertiary shrink-0" aria-hidden="true" />}
      </span>
    </button>
  );
}

/** 一页只有一段说明时用（都学完了、没有到期的）：图标、标题、一两句话，居中 */
export const MessageCard = ({ icon, title, children, ...props }: Omit<React.HTMLAttributes<HTMLDivElement>, 'title'> & { icon?: React.ReactNode; title: React.ReactNode }) => (
  <Panel {...props} className="px-6 py-10 short:py-7 flex flex-col items-center gap-2 text-center">
    {icon}
    <h2 className="mt-1 text-headline text-ios-label text-balance">{title}</h2>
    <p className="text-body text-ios-secondary text-balance">{children}</p>
  </Panel>
);
