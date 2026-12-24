// 网页版 src/lib/studyCalendar.ts 的移植，改动两边要一起改
import { reviewMillis } from '@/lib/reviewTime';

/** 到期列表、看板接口带回来的日历（见后端 study_calendar）：练过题的时间、往后四周要复习的时间，都是 UTC */
export interface StudyCalendar {
  studied: string[];
  upcoming: string[];
}

const toDates = (times: string[] | undefined) =>
  (times ?? []).map(reviewMillis).filter((at): at is number => at !== null).map(at => new Date(at));

/** 换成当地的日子，给 Calendar 组件的 studied、next 用。旧接口没有日历时都是空的 */
export const calendarDates = (calendar: StudyCalendar | null | undefined) => ({
  studied: toDates(calendar?.studied),
  next: toDates(calendar?.upcoming),
});

/** 这一周哪几天学过、哪几天要复习，给读屏器的一句话 */
export const weekLabel = ({ studied, next }: { studied: Date[]; next: Date[] }, today: Date): string => {
  const week = Array.from({ length: 7 }, (_, i) =>
    new Date(today.getFullYear(), today.getMonth(), today.getDate() - ((today.getDay() + 6) % 7) + i));
  const names = (dates: Date[], from: Date) => week
    .filter(day => day >= from && dates.some(date => date.toDateString() === day.toDateString()))
    .map(day => day.toLocaleDateString('en-US', { weekday: 'long' }))
    .join(', ');
  const tomorrow = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1);
  const [done, coming] = [names(studied, week[0]), names(next, tomorrow)];
  return ['This week', done && `studied: ${done}`, coming && `next reviews: ${coming}`].filter(Boolean).join('; ');
};
