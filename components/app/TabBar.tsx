import React from 'react';
import Link from 'next/link';
import { BookOpen, CalendarCheck, ChartNoAxesColumn, Settings } from 'lucide-react';
import { useCarriedClickGuard } from '@/src/hooks/useClickSettle';

export type Tab = 'learn' | 'review' | 'progress' | 'settings';

const TABS = [
  { key: 'learn', label: 'Learn', href: '/', icon: BookOpen },
  { key: 'review', label: 'Review', href: '/today-review', icon: CalendarCheck },
  { key: 'progress', label: 'Progress', href: '/learning-dashboard', icon: ChartNoAxesColumn },
  { key: 'settings', label: 'Settings', href: '/settings', icon: Settings },
] as const;

const TabLink = ({ label, href, icon: Icon, active }: Omit<(typeof TABS)[number], 'key'> & { active: boolean }) => (
  <Link
    href={href}
    onClick={useCarriedClickGuard<HTMLAnchorElement>()}
    aria-current={active ? 'page' : undefined}
    className={`min-w-0 flex flex-col items-center justify-center gap-[3px] rounded-full transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ios-tint ${active ? 'bg-ios-tint-bg text-ios-tint' : 'text-ios-secondary hover:text-ios-label'}`}
  >
    <Icon size={23} strokeWidth={active ? 2.5 : 2} className="shrink-0" aria-hidden="true" />
    <span className={`text-[12px] leading-none ${active ? 'font-semibold' : 'font-medium'}`}>{label}</span>
  </Link>
);

/** 底部标签栏（同 iOS 26 起的样子）：悬浮的白色胶囊，四个主页面一直在，点一下就到。当前这一页垫一块浅蓝、字和图标是蓝的，其余灰色 */
export default function TabBar({ current, fade = false }: {
  current: Tab;
  /** 上面没有主按钮时：内容滚到标签栏跟前渐隐，不硬切一刀 */
  fade?: boolean;
}) {
  return (
    <nav aria-label="Main" className={`relative z-10 shrink-0 px-4 pt-1 pb-[max(var(--safe-b),0.625rem)] bg-ios-surface ${fade ? 'before:pointer-events-none before:absolute before:inset-x-0 before:bottom-full before:h-6 before:bg-gradient-to-t before:from-ios-surface before:to-ios-surface/0' : ''}`}>
      <div className="h-[62px] p-1 grid grid-cols-4 rounded-full bg-ios-surface shadow-[0_0_0_1px_rgba(20,30,80,0.06),0_8px_24px_-6px_rgba(20,35,90,0.22)]">
        {TABS.map(({ key, ...tab }) => <TabLink key={key} {...tab} active={key === current} />)}
      </div>
    </nav>
  );
}
