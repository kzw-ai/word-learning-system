// 整轮只有一个计时器：任何一刻的时间只算给一个词，几个词的时长加起来就是这一轮的时长
import { DEFAULT_IDLE_CAP_SECONDS, splitGap } from '@/utils/activeTime';

/**
 * 规则同 TimeTracker：两次操作之间最多算 90 秒有效时长；切到后台、锁屏的那段不算有效，只算进总时长。
 * now 用不会倒退的时钟（毫秒）。时间先攒着，take() 取走
 */
export class RoundClock {
  private wordId: number | null = null;
  private lastActive: number;
  private lastTotal: number;
  private spent: { wordId: number; activeMs: number; totalMs: number }[] = [];

  constructor(
    private readonly now: () => number,
    private visible: boolean,
    private readonly capMs: number = DEFAULT_IDLE_CAP_SECONDS * 1000
  ) {
    this.lastActive = this.lastTotal = now();
  }

  /** 从现在起算给哪个词；null 是不计（小结、取题） */
  focus(wordId: number | null): void {
    this.settle();
    this.wordId = wordId;
  }

  /** 有操作：点、滑、按键、滚动 */
  activity(): void {
    if (this.visible) this.settleActive();
  }

  /** 切到后台、锁屏。最后一次操作之后的那段也算上 */
  hide(): void {
    this.settle();
    this.visible = false;
  }

  /** 回到前台 */
  show(): void {
    if (this.visible) return;
    this.visible = true;
    this.lastActive = this.now();
  }

  /** 取走到现在为止攒下的时间 */
  take(): { wordId: number; activeMs: number; totalMs: number }[] {
    this.settle();
    const spent = this.spent;
    this.spent = [];
    return spent;
  }

  private settle(): void {
    if (this.visible) this.settleActive();
    const at = this.now();
    this.add(0, Math.max(0, at - this.lastTotal));
    this.lastTotal = at;
  }

  private settleActive(): void {
    const at = this.now();
    this.add(splitGap(at - this.lastActive, this.capMs).activeMs, 0);
    this.lastActive = at;
  }

  private add(activeMs: number, totalMs: number): void {
    const { wordId } = this;
    if (wordId === null || activeMs + totalMs === 0) return;
    const entry = this.spent.find(item => item.wordId === wordId);
    if (entry) {
      entry.activeMs += activeMs;
      entry.totalMs += totalMs;
    } else {
      this.spent.push({ wordId, activeMs, totalMs });
    }
  }
}
