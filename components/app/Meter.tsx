import React from 'react';

/** 一条进度：学过几个、掌握几个。读屏器念 label */
export const Meter = ({ value, max, label, className = '' }: { value: number; max: number; label: string; className?: string }) => (
  <div role="img" aria-label={label} className={`h-2.5 rounded-full bg-ios-fill overflow-hidden ${className}`}>
    {/* 学了一个也要看得见：最少占一个圆点 */}
    <div className="h-full rounded-full bg-ios-tint transition-[width] duration-500 motion-reduce:transition-none" style={{ width: value > 0 && max > 0 ? `max(0.625rem, ${Math.min(100, (value / max) * 100)}%)` : 0 }} />
  </div>
);

/** 一个大数字和它的说明，并排放两三个 */
export const Stat = ({ value, children }: { value: React.ReactNode; children: React.ReactNode }) => (
  <div className="min-w-0 flex-1">
    <p className="text-headline text-[24px] tabular-nums">{value}</p>
    <p className="text-note text-ios-secondary">{children}</p>
  </div>
);
