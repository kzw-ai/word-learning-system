import React from 'react';

// 「一」夹在英文里像破折号（The character —）：垫一小块和字同色的淡底，看得出是一个字。上下收回来，不把行撑高
const LIKE_A_DASH = 'relative inline-flex items-center justify-center w-[1.3em] h-[1.3em] -my-[0.3em] align-middle before:absolute before:inset-0 before:rounded-[0.3em] before:bg-current before:opacity-10';

/** 英文里夹的中文词：黑体，和旁边的英文一样粗 */
export const Zh = ({ children, className = '' }: { children: React.ReactNode; className?: string }) => (
  <span lang="zh-CN" className={`font-zh tracking-normal text-[1.02em] leading-none whitespace-nowrap ${children === '一' ? LIKE_A_DASH : ''} ${className}`}>{children}</span>
);

/** 每页开头的大标题：左对齐，下面可以跟一句灰字说明。一页只有一个 h1 */
export const PageTitle = ({ children, sub, className = '' }: { children: React.ReactNode; sub?: React.ReactNode; className?: string }) => (
  <div className={className}>
    <h1 className="text-title short:text-[25px] text-balance text-ios-label">{children}</h1>
    {sub && <p className="mt-1.5 short:mt-1 text-body text-balance text-ios-secondary">{sub}</p>}
  </div>
);
