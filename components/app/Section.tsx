import React from 'react';
import { ChevronRight, type LucideIcon } from 'lucide-react';
import { useCarriedClickGuard } from '@/src/hooks/useClickSettle';

/** 分组（同 App，参照 iOS 设置里的分组列表）：上面一行灰色小标题，图标只帮助扫读，不带颜色含义 */
export function Section({ title, icon: Icon, className = '', children }: { title: string; icon: LucideIcon; className?: string; children: React.ReactNode }) {
  return (
    <section aria-label={title} className={`flex flex-col gap-2 desk:gap-3 laptop:gap-2 ${className}`}>
      <h2 className="flex items-center gap-2 px-4 desk:px-5 text-[15px] desk:text-[17px] font-semibold text-ios-secondary">
        <span className="w-[22px] h-[22px] rounded-md bg-ios-fill inline-flex items-center justify-center shrink-0">
          <Icon size={13} strokeWidth={2.6} aria-hidden="true" />
        </span>
        {title}
      </h2>
      {children}
    </section>
  );
}

/** 白色卡片：没有边框和阴影，靠浅灰底衬出来 */
export const Card = ({ children, className = '' }: { children: React.ReactNode; className?: string }) => (
  <div className={`bg-ios-surface rounded-2xl desk:rounded-[20px] ${className}`}>{children}</div>
);

/** 分组列表的一行：灰色小图标、标签、右侧灰字和箭头。放在 Card 里，几行之间有细线 */
export function ListRow({ icon: Icon, label, detail, onClick, ...props }: React.ButtonHTMLAttributes<HTMLButtonElement> & {
  icon: LucideIcon;
  label: React.ReactNode;
  detail?: React.ReactNode;
}) {
  return (
    <button
      type="button"
      {...props}
      onClick={useCarriedClickGuard(onClick)}
      // 悬停的灰要比页面底色深：一样深的话白卡像缺了一块。图标的灰底这时换成白的
      className="group w-full min-h-[52px] desk:min-h-[64px] laptop:min-h-[52px] px-4 desk:px-5 py-2 flex items-center gap-3 desk:gap-4 text-left leading-snug text-[17px] narrow:text-base desk:text-lg border-t border-ios-separator first:border-t-0 hover:bg-ios-fill active:bg-ios-separator first:rounded-t-[inherit] last:rounded-b-[inherit] focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ios-tint"
    >
      <span className="w-7 h-7 desk:w-8 desk:h-8 rounded-[7px] bg-ios-fill group-hover:bg-ios-surface text-ios-secondary inline-flex items-center justify-center shrink-0">
        <Icon size={16} strokeWidth={2.2} aria-hidden="true" />
      </span>
      <span className="flex-1 min-w-0 text-ios-label">{label}</span>
      {detail !== undefined && <span className="text-ios-secondary tabular-nums whitespace-nowrap">{detail}</span>}
      <ChevronRight size={18} strokeWidth={2.4} className="text-ios-tertiary shrink-0 -ml-1" aria-hidden="true" />
    </button>
  );
}

/** 一页只有一张说明卡时用（都学完了、先复习还是学新词）：图标、标题、一两句话，居中 */
export const MessageCard = ({ icon, title, children, ...props }: Omit<React.HTMLAttributes<HTMLDivElement>, 'title'> & { icon?: React.ReactNode; title: React.ReactNode }) => (
  <div {...props} className="bg-ios-surface rounded-[22px] desk:rounded-3xl px-6 py-8 desk:py-10 flex flex-col items-center gap-2 desk:gap-3 text-center">
    {icon}
    <h2 className="text-[22px] desk:text-[26px] font-bold leading-tight text-ios-label text-balance">{title}</h2>
    <p className="text-[17px] desk:text-lg leading-snug text-ios-secondary text-balance">{children}</p>
  </div>
);
