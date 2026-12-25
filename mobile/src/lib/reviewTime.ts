// 网页版 src/lib/reviewTime.ts 的移植，改动两边要一起改
const parseUtc = (utc: string) => new Date(`${utc.trim().replace(' ', 'T')}Z`);

/** 毫秒数；没有、读不懂的为 null */
export const reviewMillis = (utc: string | null | undefined): number | null => {
  const at = utc ? parseUtc(utc).getTime() : NaN;
  return Number.isNaN(at) ? null : at;
};

/** 学习者自己的设备用 24 小时制还是 12 小时制 */
const hourCycle = (): 'h23' | 'h12' => {
  try {
    const { hourCycle: cycle } = new Intl.DateTimeFormat([], { hour: 'numeric' }).resolvedOptions() as { hourCycle?: string };
    return cycle === 'h23' || cycle === 'h24' ? 'h23' : 'h12';
  } catch {
    return 'h12';
  }
};

/** 几点几分；PM 不单独折到下一行，前面的 at 也跟着时间走。界面是英文，时间、日期也按英文写：跟着设备语言走的话，句子里会夹着「下午9:07」 */
const clockTime = (date: Date) =>
  date.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hourCycle: hourCycle() }).replace(/\s+/g, '\u00a0');

/** 学习上的下一天从什么时候开始：下一个清早 4 点（见 reviewRound/plan.ts 的 studyDay） */
export const nextStudyDay = (now: Date): Date => {
  const day = new Date(now.getTime() - 4 * 3600_000);
  return new Date(day.getFullYear(), day.getMonth(), day.getDate() + 1, 4);
};

/**
 * 今天复习过的词不再出现在今天的复习列表里（见 reviewedToday，清早 4 点换天）：服务器排在现在、换天以前的，下一次见到它是明天。
 * 按日期比，不看「是不是已经到了」：设备时钟和服务器差几分钟时，刚排在现在的也可能显得还没到
 */
export const formatHiddenReviewTime = (utc: string): string => {
  return parseUtc(utc).getTime() < nextStudyDay(new Date()).getTime() ? 'tomorrow' : formatReviewTime(utc);
};

// 后端给的复习时间是 SQLite 的 UTC 字符串（'2026-10-31 08:15:00'），按学习者本地时间显示
export const formatReviewTime = (utc: string): string => {
  const date = parseUtc(utc);
  if (Number.isNaN(date.getTime())) return 'soon';
  const today = new Date();
  // 已经到期（刚答错的词排在现在）：写时刻看不出是现在就该复习
  if (date.getTime() <= today.getTime()) return 'now';
  const tomorrow = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1);
  if (date.toDateString() === today.toDateString()) return `today at\u00a0${clockTime(date)}`;
  // 今天以后的只写哪一天：服务器排到当地那天清早（见后端 review_due_at），写成「tomorrow at 4:00 AM」像是要早起
  if (date.toDateString() === tomorrow.toDateString()) return 'tomorrow';
  return `on ${date.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}`;
};

/** 今天晚些时候：几点（「9:07 PM」）。已经到了、不是今天的、没有的为 null */
export const laterToday = (utc: string | null | undefined): string | null => {
  if (!utc) return null;
  const date = parseUtc(utc);
  const now = new Date();
  if (Number.isNaN(date.getTime()) || date.getTime() <= now.getTime() || date.toDateString() !== now.toDateString()) return null;
  return clockTime(date);
};
