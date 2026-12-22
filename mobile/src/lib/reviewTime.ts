// 网页版 src/lib/reviewTime.ts 的移植，改动两边要一起改
const parseUtc = (utc: string) => new Date(`${utc.trim().replace(' ', 'T')}Z`);

/**
 * 今天复习过的词不再出现在今天的复习列表里（见 reviewedToday）：服务器排在现在、今天晚些时候的，下一次见到它是明天。
 * 按日期比，不看「是不是已经到了」：设备时钟和服务器差几分钟时，刚排在现在的也可能显得还没到
 */
export const formatHiddenReviewTime = (utc: string): string => {
  const now = new Date();
  const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  return parseUtc(utc).getTime() < tomorrow.getTime() ? 'tomorrow' : formatReviewTime(utc);
};

// 后端给的复习时间是 SQLite 的 UTC 字符串（'2026-10-31 08:15:00'），按学习者本地时间显示
export const formatReviewTime = (utc: string): string => {
  const date = parseUtc(utc);
  if (Number.isNaN(date.getTime())) return 'soon';
  // PM 不单独折到下一行
  const time = date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }).replace(/\s+/g, '\u00a0');
  const today = new Date();
  // 已经到期（刚答错的词排在现在）：写时刻看不出是现在就该复习
  if (date.getTime() <= today.getTime()) return 'now';
  const tomorrow = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1);
  if (date.toDateString() === today.toDateString()) return `today at ${time}`;
  if (date.toDateString() === tomorrow.toDateString()) return `tomorrow at ${time}`;
  return `on ${date.toLocaleDateString([], { month: 'short', day: 'numeric' })} at ${time}`;
};

/** 单独一行显示：句子里用的「on Dec 24 at 4:00 PM」「tomorrow」去掉 on、改成大写开头 */
export const asLabel = (time: string): string => time.replace(/^on /, '').replace(/^./, c => c.toUpperCase());
