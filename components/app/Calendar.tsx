import React from 'react';

/**
 * 日历上的圆圈：全站表示「哪天学、哪天复习」的同一套记号，图例也用它，颜色不会对不上。
 * today 实心蓝；studied 浅蓝实底（那天学过）；next 空心蓝圈（要复习，还没到）。做过的是实的、没到的是空的，不看图例也分得开
 */
const MARKS = {
  today: 'bg-ios-tint text-white',
  studied: 'bg-ios-tint-bg text-ios-tint',
  next: 'bg-ios-surface text-ios-tint ring-[1.5px] ring-inset ring-ios-tint'
};
const dayKey = (d: Date) => `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
const LETTERS = ['M', 'T', 'W', 'T', 'F', 'S', 'S'];
/** 这一天所在那一周的周一 */
const monday = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate() - ((d.getDay() + 6) % 7));

/** 从这一周画起，画几周才看得到这一天。按天数四舍五入：夏令时换钟的那一周差一小时 */
export const weeksTo = (day: Date, today: Date): number => Math.round((monday(day).getTime() - monday(today).getTime()) / 604_800_000) + 1;

/** 图例，放在小标题右边（Section 的 action）。只写图上有的记号；读屏器听日历自己的那句话，不念这个 */
export const CalendarLegend = ({ studied, next }: { studied: boolean; next: boolean }) => (
  <p className="shrink-0 flex gap-4 narrow:gap-3 text-note narrow:text-cap text-ios-secondary whitespace-nowrap" aria-hidden="true">
    {studied && <span className="flex items-center gap-1.5"><span className={`w-3.5 h-3.5 rounded-full ${MARKS.studied}`} />Studied</span>}
    {next && <span className="flex items-center gap-1.5"><span className={`w-3.5 h-3.5 rounded-full ${MARKS.next}`} />To review</span>}
  </p>
);

/** weeks=1：首页的这一周；weeks=3：小结、复习页，看得到两个多星期 */
export default function Calendar({ today, next = [], studied = [], weeks = 1, label }: {
  today: Date;
  next?: Date[];
  studied?: Date[];
  weeks?: number;
  /** 给读屏器的一句话，说清图上标了什么；图本身不逐格念 */
  label: string;
}) {
  const start = monday(today);
  const nextKeys = new Set(next.map(dayKey));
  const studiedKeys = new Set(studied.map(dayKey));
  // 用像素：七个圆圈要排得进一行，浏览器字号调到两倍时跟着放大会互相盖住
  const size = `w-[40px] h-[40px] narrow:w-[34px] narrow:h-[34px] ${weeks > 1 ? 'short:w-[32px] short:h-[32px]' : ''}`;
  return (
    <div role="img" aria-label={label} className="grid grid-cols-7 gap-y-1.5 short:gap-y-1 justify-items-center tabular-nums text-[16px] font-medium">
      {LETTERS.map((letter, i) => <span key={i} className="text-cap leading-5 text-ios-secondary">{letter}</span>)}
      {Array.from({ length: weeks * 7 }, (_, i) => new Date(start.getFullYear(), start.getMonth(), start.getDate() + i)).map(day => {
        const key = dayKey(day);
        const look = key === dayKey(today) ? `${MARKS.today} font-semibold`
          : nextKeys.has(key) ? `pop-in ${MARKS.next} font-semibold`
            : studiedKeys.has(key) ? `${MARKS.studied} font-semibold` : 'text-ios-secondary';
        return <span key={key} className={`${size} rounded-full flex items-center justify-center ${look}`}>{day.getDate()}</span>;
      })}
    </div>
  );
}
