/** 一行一行往里放，要排几行 */
export const lineCount = (widths: number[], room: number, gap: number): number => {
  let lines = 1;
  let used = 0;
  for (const width of widths) {
    if (used > 0 && used + gap + width > room) {
      lines += 1;
      used = 0;
    }
    used += (used > 0 ? gap : 0) + width;
  }
  return lines;
};

/**
 * 几块东西折成几行时每行差不多宽，最后一行不只剩一两块（网页用 CSS 的 text-balance，RN 只有整段文字能这样排）。
 * 行数不变，返回最窄能收到多宽；一行放得下的返回 null
 */
export const balancedWidth = (widths: number[], room: number, gap: number): number | null => {
  const lines = lineCount(widths, room, gap);
  if (lines === 1) return null;
  let low = Math.max(...widths);
  let high = room;
  while (high - low > 0.5) {
    const middle = (low + high) / 2;
    if (lineCount(widths, middle, gap) > lines) low = middle;
    else high = middle;
  }
  return high;
};
