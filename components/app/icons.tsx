import React from 'react';
import { AlertCircle, Info } from 'lucide-react';

/** 喇叭（Material Symbols 的 volume_up，Apache 2.0；和 App 安卓版同一个图标） */
export const SpeakerIcon = ({ size = 22 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
    <path d="M3 9v6h4l5 5V4L7 9H3zm13.5 3c0-1.77-1.02-3.29-2.5-4.03v8.05c1.48-.73 2.5-2.25 2.5-4.02zM14 3.23v2.06c2.89.86 5 3.54 5 6.71s-2.11 5.85-5 6.71v2.06c4.01-.91 7-4.49 7-8.77s-2.99-7.86-7-8.77z" />
  </svg>
);

/** 答对、答错：实心圆里一个白色的勾或叉。颜色只用在这个图标上，旁边的字是黑的 */
export const ResultIcon = ({ correct, className = 'w-[22px] h-[22px]', label }: { correct: boolean; className?: string; label?: string }) => (
  <svg viewBox="0 0 24 24" className={`shrink-0 ${correct ? 'text-ios-green' : 'text-ios-red'} ${className}`} role={label ? 'img' : undefined} aria-label={label} aria-hidden={label ? undefined : true}>
    <circle cx="12" cy="12" r="11" fill="currentColor" />
    <path
      d={correct ? 'M7.2 12.4l3.2 3.2 6.4-6.8' : 'M8.4 8.4l7.2 7.2M15.6 8.4l-7.2 7.2'}
      fill="none" stroke="#fff" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"
    />
  </svg>
);

/** 连对的小火苗（Material Symbols 的 local_fire_department，Apache 2.0） */
export const FlameIcon = ({ size = 16 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" className="text-ios-warm shrink-0" aria-hidden="true">
    <path d="M19.48 12.35c-1.57-4.08-7.16-4.3-5.81-10.23.1-.44-.37-.78-.75-.55C9.29 3.71 6.68 8 8.87 13.62c.18.46-.36.89-.75.59-1.81-1.37-2-3.34-1.84-4.75.06-.52-.62-.77-.91-.34C4.69 10.16 4 11.84 4 14.37c.38 5.6 5.11 7.32 6.81 7.54 2.43.31 5.06-.14 6.95-1.87 2.08-1.93 2.84-5.01 1.72-7.69z" />
  </svg>
);

/** 出错、提醒前面的小图标：红色只在图标上，旁边的字是黑的 */
export const NoticeLine = ({ children, className = '', ...props }: React.HTMLAttributes<HTMLParagraphElement>) => (
  <p {...props} className={`flex items-start gap-1.5 text-note font-semibold text-ios-label ${className}`}>
    <AlertCircle size={18} strokeWidth={2.4} className="shrink-0 mt-px text-ios-red" aria-hidden="true" />
    <span className="text-balance">{children}</span>
  </p>
);

/** 只是说一声、没有出错的（换了一道题、少了几个词）：图标是灰的，不和「答错了」一个样 */
export const InfoLine = ({ children, className = '', ...props }: React.HTMLAttributes<HTMLParagraphElement>) => (
  <p {...props} className={`flex items-start gap-1.5 text-note font-semibold text-ios-label ${className}`}>
    <Info size={18} strokeWidth={2.4} className="shrink-0 mt-px text-ios-secondary" aria-hidden="true" />
    <span className="text-balance">{children}</span>
  </p>
);

/** 都学完了、都复习完了（Material Symbols 的 verified，Apache 2.0）：是成就，用暖橙色 */
export const DoneIcon = ({ size = 48 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" className="text-ios-warm shrink-0" aria-hidden="true">
    <path d="M23 12l-2.44-2.79.34-3.69-3.61-.82-1.89-3.2L12 2.96 8.6 1.5 6.71 4.69 3.1 5.5l.34 3.7L1 12l2.44 2.79-.34 3.7 3.61.82L8.6 22.5l3.4-1.47 3.4 1.46 1.89-3.19 3.61-.82-.34-3.69L23 12zm-12.91 4.72l-3.8-3.81 1.48-1.48 2.32 2.33 5.85-5.87 1.48 1.48-7.33 7.35z" />
  </svg>
);
