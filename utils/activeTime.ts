/**
 * 有效学习时长：两次操作（触屏、滑动、滚动、鼠标、键盘）之间的间隔，最多算一个上限。
 *
 * 读内容、想、听发音都不会产生操作，很多页面只有一个 Continue 按钮，所以不能把「没操作」当成离开；
 * 页面开着、人走开了的时候，间隔会很长。超出上限的部分只算进总时长。
 */

/** 学习页（字、词、搭配、例句）：几行字加一个发音 */
export const DEFAULT_IDLE_CAP_SECONDS = 90;

export function activeGapMs(gapMs: number, capMs: number): number {
  return Math.min(Math.max(0, gapMs), capMs);
}
