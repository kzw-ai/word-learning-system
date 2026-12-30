// 混合复习一轮的总控：取题或接着做、收答案、计时、存进度、交作答、小结。界面只看 getView()，只调下面几个动作
import { pickNow, studyDay, today, unique, wantsExtras } from './plan';
import { RoundClock } from './clock';
import { isRightChoice, partAnswerText } from '@/src/lib/exercise/kinds';
import { gradeWholeWord, isWholeWord } from '@/src/lib/exercise/upper';
import { reviewMillis } from '@/src/lib/reviewTime';
import { isMissingOrBroken, isOffline, type ReviewApi } from './api';
import { EventLog } from './events';
import type { AnswerOutbox, SessionStart } from './outbox';
import type { PageHandlers } from './page';
import {
  addTime, advance, createRound, currentStep, isAnswered, isExtra, nextRestart, progressOf, questionAt, removeWords, splitOff, summaryOf,
  showHint, takeAnswer, withoutListening, wordsLeft, wordsToRestart, writeAgain,
  type AnswerOutcome, type Shuffle
} from './round';
import {
  comesAgain, deleteRound, doneToday, forgetUnsaved, isUnsaved, pruneRounds, readDay, readRounds, stillToReview, tabKey, unfinishedOf,
  unsavedWords, writeDay, writeRound,
  type LocalStore
} from './storage';
import type { ContrastLink, RoundItemPayload, RoundNote, RoundPayload, RoundView, RoundWord, StoredRound, WordInfo } from './types';

/** 开始前先补交上次没交上的，最多等这么久 */
const DELIVER_WAIT_MS = 8_000;
/** 小结里的下次复习时间这些最多等这么久，查不到就不显示 */
const DETAILS_WAIT_MS = 3_000;
/** 要的词取不到时另取几次别的词补上 */
const MAX_FETCHES = 4;
/** 切到后台超过这么久（或者换了天），回来要重新看一遍手上的词还用不用做 */
const AWAY_MS = 10 * 60_000;
/** 到了要重新来的时刻，晚这么久再去取：设备的钟比服务器快一点时，服务器还没把这些词算作到期 */
const RESTART_SLACK_MS = 60_000;
/** 回来时网多半还没连上：查不到的过这么久再查，几次都不行就算了 */
const RECHECK_WAITS_MS = [0, 5_000, 20_000, 60_000];

export interface ControllerDeps {
  api: ReviewApi;
  store: LocalStore;
  outbox: AnswerOutbox;
  /** 设备时间（毫秒） */
  now: () => number;
  /** 不会倒退的时钟（毫秒），计学习时长 */
  ticks: () => number;
  /** 只在前台走的时钟（毫秒），计每道题的用时 */
  foreground: () => number;
  shuffle: Shuffle;
  newId: () => string;
  isVisible: () => boolean;
  watch: (handlers: PageHandlers) => () => void;
  deviceType: () => string;
  /** 现在的页面地址，行为事件里带上 */
  pageUrl: () => string;
  delay: (ms: number) => Promise<void>;
  /** 学习者说过现在不方便听（练习页里说的也算，见 src/lib/exercise/quiet.ts）：不出听音题 */
  isQuiet: () => boolean;
  goQuiet: () => void;
}

export interface RoundOptions {
  userId: string;
  /** 只复习这几个词；不给就从到期列表里挑 */
  words?: number[];
  /** 今天已经在旧的练习页复习过的词（reviewedToday）。每次用时现问：页面开着过了清早 4 点，昨天的就不算了 */
  exclude?: () => number[];
  /** 从辨析页回来：显示刚做完那一轮的小结。没有就照常开始 */
  showSummary?: boolean;
}

/** 点 Check 那一刻定下的用时。手写判分要等笔画数据时，先 check() 再判分，等的时间不算进这道题 */
export interface CheckMark {
  key: string;
  seconds: number;
  endedAt: number;
  foreground: number;
}

export interface AnswerInput {
  /** 选的那一项；填字题是写的（打的）字，手写判错时是 writtenAnswerText 给的说明 */
  answer: string;
  /** 填字题界面判好的对错（gradeTyped、gradeWritten）。选择题、打整词不用给，按答案判。打整词打成别的说得通的词、只打了拼音的不要交（见 gradeWholeWord） */
  correct?: boolean;
  /** 补部件：answer 是选的部件 */
  byPart?: boolean;
  /** 选好以后又改了几次 */
  hesitations?: number;
  mark?: CheckMark;
}

type Summary = Extract<RoundView, { phase: 'summary' }>;

/** 手上不用再做的词：restart 隔了天要按新会话重新来的，elsewhere 在别的设备上复习过的 */
interface Outdated {
  restart: number[];
  elsewhere: number[];
}

const atMost = <T>(task: Promise<T>, limit: Promise<void>, otherwise: T): Promise<T> =>
  Promise.race([task.catch(() => otherwise), limit.then(() => otherwise)]);

export class ReviewRoundController {
  private view: RoundView = { phase: 'loading' };
  private readonly listeners = new Set<() => void>();
  private round: StoredRound | null = null;
  private readonly clock: RoundClock;
  private readonly events: EventLog;
  private timer = { key: '', startedAt: 0, foreground: 0 };
  /** 每次重新开始、离开都加一：之前还在等的请求回来就不再用 */
  private run = 0;
  /** 这个页面的记号，见 storage.ts 的 tabKey */
  private readonly tab: string;
  private words: number[];
  private showSummary: boolean;
  private oneByOne: number[] = [];
  /** 刚去掉了几个词，跟着下一屏说一声为什么 */
  private note: RoundNote | null = null;
  /** 查出来不用做了、还没去掉的：正在做别的词，等这道题做完再去掉 */
  private outdated: Outdated | null = null;
  private hiddenAt: number | null = null;
  /** 已经排好到这个时刻看一遍有没有词要重新来 */
  private restartTimer: number | null = null;
  private stopWatching: (() => void) | null = null;
  private stopListening: (() => void) | null = null;
  private stopOutbox: (() => void) | null = null;

  constructor(private readonly options: RoundOptions, private readonly deps: ControllerDeps) {
    this.words = unique(options.words ?? []);
    this.showSummary = options.showSummary === true;
    this.tab = deps.newId();
    this.clock = new RoundClock(deps.ticks, deps.isVisible());
    this.events = new EventLog({
      userId: options.userId, post: deps.api.post, now: deps.now, pageUrl: deps.pageUrl, hasSession: id => deps.outbox.hasSession(id)
    });
  }

  /** 现在该显示什么。没有变化时返回同一个对象 */
  getView = (): RoundView => this.view;

  /** 有变化时通知，返回取消的函数 */
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  /** 开始：接着做没做完的一轮，没有就开新的一轮。取不到以后重试（retry）也是它 */
  start = (): Promise<void> => this.begin(null);

  private async begin(note: RoundNote | null): Promise<void> {
    const run = (this.run += 1);
    // 等请求的时候也可能被别的标签页拿走
    const alive = () => run === this.run && this.owns();
    const { store, outbox, now, delay } = this.deps;
    const { userId } = this.options;
    this.round = null;
    this.note = note;
    this.outdated = null;
    this.stopClock();
    this.stopListening?.();
    this.show({ phase: 'loading' });
    this.watch();
    this.stopOutbox = this.stopOutbox ?? outbox.subscribe(this.dropSuperseded);
    store.set(tabKey(userId), this.tab);
    pruneRounds(store, now());
    const finished = readRounds(store, userId).filter(round => round.finishedAt !== null);
    // 只管这一次：没有可看的小结时也要清掉，不然做完这轮点「Review 2 more words」又回到同一个小结
    const { showSummary } = this;
    this.showSummary = false;
    if (showSummary && finished.length) {
      this.round = finished[finished.length - 1];
      void this.summarise(run);
      return;
    }
    finished.forEach(round => deleteRound(store, userId, round.id));
    // 服务器还不知道的作答先补交：不然排哪几个词、考哪几种题都是按旧的算
    await atMost(outbox.flush(), delay(DELIVER_WAIT_MS), 'stopped');
    if (!alive()) return;
    try {
      if (await this.resume(alive) || !alive()) return;
      await this.open(alive);
    } catch (error) {
      if (alive()) this.show({ phase: 'failed', reason: isOffline(error) ? 'offline' : 'server' });
    }
  }

  /** 小结之后接着复习下一轮 */
  nextRound = (): Promise<void> => this.start();

  /** 在这个标签页接着做（从别的标签页拿过来） */
  takeOver = (): Promise<void> => this.start();

  /** 往下走：看完材料、看完结果。给 key（当时 view 的 key）时，连点第二下不会多走一步 */
  next = (key?: string): void => {
    const { round, view } = this;
    if (!round || !('key' in view) || (key !== undefined && key !== view.key) || !this.owns()) return;
    if (this.startsOver(this.deps.now())) return;
    const moved = advance(round, this.deps.now(), this.deps.shuffle);
    if (moved === round) return;
    this.note = null;
    if (!this.dropOutdated(moved)) this.move(moved);
  };

  /** 定下这道题的用时。判分要等的时候先调它，再把结果交给 answer */
  check = (): CheckMark => {
    const foreground = this.deps.foreground();
    return {
      key: this.timer.key,
      seconds: Math.max(0, (foreground - this.timer.foreground) / 1000),
      endedAt: this.deps.now(),
      foreground
    };
  };

  /** 判不了（笔画数据取不到，改用打字）：这道题接着计时，等的这段不算 */
  uncheck = (mark: CheckMark): void => {
    if (mark.key === this.timer.key) this.timer.foreground += Math.max(0, this.deps.foreground() - mark.foreground);
  };

  /** 交答案。again：第一次选错，划掉再选；ignored：没收（连点、题已经换了、这个词隔了天要重新来） */
  answer = ({ answer, correct, byPart = false, hesitations = 0, mark = this.check() }: AnswerInput): AnswerOutcome | 'ignored' => {
    const { round, view } = this;
    if (!round || view.phase !== 'question' || mark.key !== view.key || !this.owns()) return 'ignored';
    if (this.startsOver(mark.endedAt)) return 'ignored';
    const { question } = view;
    const isCorrect = isWholeWord(question) ? gradeWholeWord(answer, question) === 'right' : question.type === 'fill_word' && !byPart
      ? correct ?? [question.correctAnswer, ...question.options].indexOf(answer) >= 0 : isRightChoice(question, answer, byPart);
    const taken = takeAnswer(round, answer, isCorrect, mark.endedAt, byPart);
    if (!taken) return 'ignored';
    const word = this.wordOf(question.wordId);
    const { tries } = taken;
    // 先记作答、再存进度：正好在中间关掉的话，顶多这道题再问一次（后端按重放处理），不会丢作答
    this.deps.outbox.add(this.sessionStart(word), {
      attemptId: this.deps.newId(),
      questionId: question.id,
      questionType: question.type,
      questionContent: question.question,
      userAnswer: byPart ? partAnswerText(question, answer) : answer,
      correctAnswer: question.correctAnswer,
      isCorrect,
      startTime: new Date(this.timer.startedAt).toISOString(),
      endTime: new Date(mark.endedAt).toISOString(),
      tzOffset: new Date(mark.endedAt).getTimezoneOffset(),
      responseTimeSeconds: mark.seconds,
      hesitationCount: hesitations,
      confidenceLevel: Math.max(1, 5 - hesitations),
      attemptCount: tries,
      isFirstAttempt: tries === 1,
      isRetry: tries > 1,
      // 照着再打的那次答案就在眼前，不算用了提示
      ...(isWholeWord(question) ? { hintUsed: round.current.hint === true && !round.current.copying, contentVersion: question.contentVersion } : {}),
      ...(isExtra(question) ? { selectedAnswer: answer, options: question.options, materialVersion: round.materialVersion } : {})
    });
    this.move(taken.round);
    return taken.outcome;
  };

  /** 填字题答错以后照着再写一遍 */
  writeAgain = (): void => {
    if (this.round && this.owns()) this.move(writeAgain(this.round));
  };

  /** 打整词：点了「给第一个字」 */
  showHint = (): void => {
    const { round } = this;
    if (!round || !this.owns() || this.startsOver(this.deps.now())) return;
    const hinted = showHint(round);
    if (hinted !== round) this.move(hinted);
  };

  /** 「现在不方便听」：这一轮剩下的听音题都换成看词选意思，没有的去掉；同一次打开里之后的轮、练习页也不再出 */
  cannotListen = (): void => {
    this.deps.goQuiet();
    this.dropListening(false);
  };

  /** 这一道出不了（听音的录音放不出来、补部件的笔画取不到）：只换这一道。已经在看结果的、已经不在这道题上的不换，返回换了没有 */
  cannotAsk = (): boolean => {
    const { view } = this;
    if (view.phase !== 'question' || ['listen', 'part'].indexOf(view.question.type) < 0 || view.stage === 'result') return false;
    this.dropListening(true);
    return true;
  };

  /** 关掉页面会丢作答（浏览器不让存、又没交上）：离开前要问一句 */
  hasUnsaved = (): boolean => !this.deps.outbox.isSafe();

  /** 记一条行为事件（听发音、点按钮这些，名字照练习页的），算在现在这个词的会话上。看小结时没有哪个词，不记 */
  track = (type: string, target?: string, data?: Record<string, unknown>): void => {
    const step = this.round && currentStep(this.round);
    if (step) this.events.add(this.wordOf(step.wordId).sessionId, type, target, data);
  };

  /** 离开这一页（换身份也算）：存进度、报时长。之后这个对象不再用 */
  leave = (): void => {
    this.run += 1;
    this.report();
    void this.deps.outbox.flush().then(() => this.events.flush());
    this.stopWatching?.();
    this.stopWatching = null;
    this.stopListening?.();
    this.stopListening = null;
    this.stopOutbox?.();
    this.stopOutbox = null;
    this.round = null;
    this.restartTimer = null;
    this.stopClock();
  };

  // ---- 接着做、开新的一轮 ----

  /** 接着做没做完的一轮；没有（或者剩下的词都不用做了）返回 false */
  private async resume(alive: () => boolean): Promise<boolean> {
    const { store, now, shuffle } = this.deps;
    const { userId } = this.options;
    for (;;) {
      const stored = this.pickStored();
      if (!stored) return false;
      let round = stored.current.done ? advance(stored, now(), shuffle) : stored;
      let outdated: Outdated = { restart: wordsToRestart(round, now()), elsewhere: [] };
      let checkLater = false;
      try {
        outdated = await this.findOutdated(round);
      } catch (error) {
        // 查不了也接着做，题都在本机。没连上的过一会儿在后台补查；服务器一直出错、没有这个接口（只回滚了后端）的不查了（换设备做过的可能性很小）
        checkLater = isOffline(error);
      }
      if (!alive()) return true;
      round = this.drop(round, outdated);
      // 存着的一轮里有听音题，学习者在练习页说过现在不方便听
      if (this.deps.isQuiet()) round = withoutListening(round, now(), shuffle);
      if (wordsLeft(round).length > 0) {
        this.words = this.words.filter(id => !round.words.some(word => word.wordId === id));
        this.move(round);
        if (checkLater) void this.recheck();
        return true;
      }
      // 剩下的都不用做了：上次做的那些算做完，不再显示小结，直接开新的一轮
      this.finish(round);
      deleteRound(store, userId, round.id);
    }
  }

  /** 要接着做的是哪一轮。指定了词、它在没做完的一轮里：单独分出来做，其余的留着以后接着做 */
  private pickStored(): StoredRound | null {
    const { store, now, newId, shuffle } = this.deps;
    const { userId } = this.options;
    const rounds = readRounds(store, userId).filter(round => round.finishedAt === null);
    if (!this.words.length) return rounds[0] ?? null;
    for (const round of rounds) {
      const left = wordsLeft(round);
      const wanted = left.filter(id => this.words.indexOf(id) >= 0);
      if (wanted.length === 0) continue;
      if (wanted.length === left.length) return round;
      const { picked, rest } = splitOff(round, wanted, newId(), now(), shuffle);
      writeRound(store, userId, picked);
      writeRound(store, userId, rest);
      return picked;
    }
    return null;
  }

  /** 还没做完的词里，哪些不用接着做了 */
  private async findOutdated(round: StoredRound): Promise<Outdated> {
    const { api, now } = this.deps;
    const left = wordsLeft(round);
    // 还没答过的也带上会话号：请求在路上时刚答了它，不能当成在别处做的
    const sessions = round.words.filter(word => left.indexOf(word.wordId) >= 0).map(({ wordId, sessionId }) => ({ wordId, sessionId }));
    const elsewhere = sessions.length ? await api.superseded(this.options.userId, sessions, round.startedAt) : [];
    // 隔了天要重新来的也问：在别处做过的，日程按那边的排，不说「重新来」（请求在路上时可能过了清早 4 点，回来才算）
    return { restart: wordsToRestart(round, now()).filter(id => elsewhere.indexOf(id) < 0), elsewhere };
  }

  /** 页面放在后台回来：手上的词可能在别的设备上做过了、或者隔了天。悄悄地查，查出来以前照常做，不打断 */
  private async recheck(): Promise<void> {
    const { run } = this;
    // 隔了天要重新来的，本机就算得出来，不等网。等的时候在旧会话里又答了一题的话，这个词就成了今天答过的，再也算不出来，会多拖一天
    if (this.round) this.markOutdated({ restart: wordsToRestart(this.round, this.deps.now()), elsewhere: [] });
    for (const wait of RECHECK_WAITS_MS) {
      if (wait) await this.deps.delay(wait);
      const { round } = this;
      if (run !== this.run || !round || round.finishedAt !== null) return;
      try {
        const outdated = await this.findOutdated(round);
        if (run !== this.run || !this.round || this.round.finishedAt !== null || !this.owns()) return;
        this.markOutdated(outdated);
        return;
      } catch (error) {
        if (!isOffline(error)) return;
      }
    }
  }

  /**
   * 一直开着没切走也会过换日的时刻：往下走、交答案之前先看一遍，要重新来的记下。等答了再看就晚了，
   * 旧会话里又答一题，这个词就成了今天答过的，再也算不出来。正在做的就是它时当场换掉，返回 true
   */
  private startsOver(now: number): boolean {
    const { round } = this;
    if (round) this.markOutdated({ restart: wordsToRestart(round, now), elsewhere: [] });
    return this.round !== round;
  }

  /** 到了那个时刻自己看一遍，不等人答完一题才换。定时器不一定准时（电脑睡着过），所以上面照样每次都看 */
  private watchRestart(round: StoredRound): void {
    const { now, delay } = this.deps;
    const at = nextRestart(round, now());
    if (at === null || at === this.restartTimer) return;
    this.restartTimer = at;
    void delay(at - now() + RESTART_SLACK_MS).then(() => {
      if (this.restartTimer !== at) return;
      this.restartTimer = null;
      if (this.round && this.round.finishedAt === null && this.owns()) this.startsOver(now());
    });
  }

  /** 记下不用再做的词，和前面记下、还没去掉的合在一起 */
  private markOutdated({ restart, elsewhere }: Outdated): void {
    const { round, outdated } = this;
    if (!round) return;
    const done = unique([...(outdated?.elsewhere ?? []), ...elsewhere]);
    this.outdated = { restart: unique([...(outdated?.restart ?? []), ...restart]).filter(id => done.indexOf(id) < 0), elsewhere: done };
    const step = currentStep(round);
    const mine = step && [...this.outdated.restart, ...this.outdated.elsewhere].indexOf(step.wordId) >= 0;
    // 正在做的就是它、还没看结果：再写下去也是白写，马上换。别的情况等往下走的时候再去掉
    if (mine && !round.current.done) this.dropOutdated(round);
  }

  /** 交上作答以后才知道，这一轮取了以后那个词已经在别的设备上复习完了：这边再做也不算，剩下的不用做了 */
  private dropSuperseded = (): void => {
    const { round } = this;
    if (!round || round.finishedAt !== null) return;
    const elsewhere = round.words.filter(({ sessionId }) => this.deps.outbox.isSuperseded(sessionId)).map(({ wordId }) => wordId);
    if (elsewhere.length > 0 && this.owns()) this.markOutdated({ restart: [], elsewhere });
  };

  /** 去掉不用再做的词，换到剩下的；一个都不剩就重新开始。没有要去掉的返回 false */
  private dropOutdated(round: StoredRound): boolean {
    const outdated = this.outdated;
    this.outdated = null;
    if (!outdated) return false;
    const left = wordsLeft(round);
    const ids = [...outdated.restart, ...outdated.elsewhere].filter(id => left.indexOf(id) >= 0);
    if (ids.length === 0) return false;
    const rest = this.drop(this.withTime(round), outdated);
    if (rest.words.some(({ wordId }) => isAnswered(rest, wordId)) || wordsLeft(rest).length > 0) {
      this.move(rest);
      return true;
    }
    deleteRound(this.deps.store, this.options.userId, round.id);
    void this.begin(this.note);
    return true;
  }

  /** 去掉不用再做的词，把它们用掉的时间报上去，记下为什么 */
  private drop(round: StoredRound, { restart, elsewhere }: Outdated): StoredRound {
    const left = wordsLeft(round);
    // 查出来以后又做完了的不算
    const again = restart.filter(id => left.indexOf(id) >= 0);
    const done = elsewhere.filter(id => left.indexOf(id) >= 0);
    const wordIds = [...again, ...done];
    if (wordIds.length === 0) return round;
    this.note = done.length ? { kind: 'elsewhere', words: done.length } : { kind: 'new-day', words: again.length };
    this.reportWords(round, round.words.filter(word => wordIds.indexOf(word.wordId) >= 0), false);
    return removeWords(round, wordIds, this.deps.now(), this.deps.shuffle);
  }

  private async open(alive: () => boolean): Promise<void> {
    const { api, store, outbox, now, newId } = this.deps;
    const { userId, exclude } = this.options;
    const asked = studyDay(now());
    const due = await api.due(userId);
    if (!alive()) return;
    // 请求在路上时过了清早 4 点：取回来的是昨天的列表
    if (studyDay(now()) !== asked) return this.open(alive);
    const day = today(readDay(store, userId), now());
    // 没做完的那几轮里的词不又排进来
    const started = unfinishedOf(store, userId, now())?.words.map(({ wordId }) => wordId) ?? [];
    const hidden = [...(exclude?.() ?? []), ...day.done, ...outbox.pendingWords(), ...started];
    const open = due.words.filter(id => hidden.indexOf(id) < 0);
    // 指定的词也只放到期的：做完以后刷新页面，地址里还写着它，不能又从头考一遍。一个都不剩就按没指定，先接没做完的
    const chosen = this.words.length > 0;
    this.words = this.words.filter(id => open.indexOf(id) >= 0);
    if (chosen && this.words.length === 0 && started.length > 0) {
      if (await this.resume(alive) || !alive()) return;
      // 没做完的也都不用做了：到期列表可能又有它们，重新来一遍
      return this.open(alive);
    }
    if (open.length === 0) {
      this.show({ phase: 'empty', nextReviewAt: due.nextReviewAt, note: this.note });
      return;
    }
    const wanted = this.words.length ? this.words : open;
    const size = pickNow(wanted).length;
    const items: RoundItemPayload[] = [];
    const missing: number[] = [];
    let queue = wanted;
    let first: { startedAt: string; version: string | null } | null = null;
    // 第一次练习还没做完的、题坏了的取不到：拿后面的补上，不然一轮会越来越短
    for (let i = 0; i < MAX_FETCHES && items.length < size && queue.length > 0; i += 1) {
      const ids = queue.slice(0, size - items.length);
      queue = queue.slice(ids.length);
      let payload: RoundPayload;
      try {
        payload = await api.round(userId, ids, wantsExtras(day), this.deps.isQuiet());
      } catch (error) {
        if (!isMissingOrBroken(error)) throw error;
        // 只回滚了后端、没有这个接口，或者它一直出错：已经取到几个就用几个，一个都没有就退回逐词，不能让复习整个停下
        missing.push(...ids);
        break;
      }
      if (!alive()) return;
      if (!payload.enabled) {
        this.show({ phase: 'one-by-one', words: wanted, reason: 'off' });
        return;
      }
      const got = payload.data.filter(item => item.questions.length > 0);
      items.push(...got);
      missing.push(...ids.filter(id => !got.some(item => item.wordId === id)));
      // 从取到期列表的时候算起：列表取回来以后、取题以前在别的设备上复习完的，也认得出来
      first = first ?? { startedAt: due.asOf ?? payload.startedAt, version: payload.version };
    }
    if (!alive()) return;
    if (items.length === 0 || !first) {
      this.show({ phase: 'one-by-one', words: missing, reason: 'unavailable' });
      return;
    }
    this.oneByOne = missing;
    // 刚做过、作答没记上的词又来了：说一声为什么
    const unsaved = unsavedWords(store, userId);
    const again = items.map(({ wordId }) => wordId).filter(id => unsaved.indexOf(id) >= 0);
    if (again.length > 0) this.note = this.note ?? { kind: 'updated', words: again.length };
    forgetUnsaved(store, userId, again);
    // 指定的词超过一轮的：留给下一轮
    if (this.words.length) this.words = queue;
    const at = now();
    this.move(createRound({
      id: newId(),
      items,
      startedAt: first.startedAt,
      version: first.version,
      now: at,
      // 编号里不带身份：会话编号会写进日志，访客编号是凭证（见 selfPath）
      sessionIdFor: wordId => `review_${wordId}_${at}_${newId().replace(/[^a-z0-9]/gi, '').slice(0, 16)}`,
      quiet: this.deps.isQuiet()
    }));
  }

  // ---- 每一步 ----

  /** 换到新的状态：时间归账、存进度、换显示 */
  private move(next: StoredRound): void {
    const { deps } = this;
    const step = currentStep(next);
    let round = this.withTime(next);
    if (step && round.words.some(word => word.wordId === step.wordId && word.openedAt === null)) {
      const openedAt = new Date(deps.now()).toISOString();
      round = { ...round, words: round.words.map(word => (word.wordId === step.wordId && word.openedAt === null ? { ...word, openedAt } : word)) };
    }
    if (!step) {
      this.clock.focus(null);
      this.round = this.finish(round);
      this.save();
      void this.summarise(this.run);
      return;
    }
    this.clock.focus(step.wordId);
    this.round = round;
    this.save();
    this.watchRestart(round);
    const view = this.stepView(round);
    // 换了题、划掉一项再选、照着再写，都重新计时
    if ('key' in view && view.key !== this.timer.key) {
      this.timer = { key: view.key, startedAt: deps.now(), foreground: deps.foreground() };
    }
    this.show(view);
  }

  private stepView(round: StoredRound): RoundView {
    const step = currentStep(round)!;
    const { current } = round;
    const word = this.info(round, step.wordId);
    const progress = progressOf(round);
    const at = `${round.id}:${round.at}`;
    if (step.kind === 'material') {
      const isLook = ({ kind }: { kind: string }) => kind === 'material';
      const look = { at: round.steps.slice(0, round.at + 1).filter(isLook).length, total: round.steps.filter(isLook).length };
      return { phase: 'material', key: `${at}:${step.wordId}`, word, module: step.module, look, progress, note: this.note };
    }
    const question = questionAt(round, step);
    const mark = round.marks[question.id];
    const stage = current.copying ? 'copy' : current.done ? 'result' : current.eliminated.length ? 'again' : 'answer';
    return {
      phase: 'question',
      // 题、步骤、第几次交都在里面：旧的点击拿着旧的 key，不会算到新的一步上
      key: `${at}:${question.id}:${mark?.tries ?? 0}:${stage}`,
      word,
      question,
      stage,
      eliminated: current.eliminated,
      hinted: isWholeWord(question) && (current.hint === true || question.startWithHint === true),
      result: current.done && mark
        ? { ...current.done, firstTry: mark.tries === 1, comesBack: round.missed.indexOf(question.id) >= 0 }
        : null,
      repeat: Boolean(step.repeat),
      streak: round.streak,
      progress,
      note: this.note
    };
  }

  private info(round: StoredRound, wordId: number): WordInfo {
    const { word, pinyin, audio, definition, reviewsRemaining, missedTypes, notes } = round.words.find(item => item.wordId === wordId)!;
    return { wordId, word, pinyin, audio, definition, reviewsRemaining, missedTypes, ...(notes ? { notes } : {}) };
  }

  private wordOf(wordId: number): RoundWord {
    return this.round!.words.find(word => word.wordId === wordId)!;
  }

  private dropListening(onlyCurrent: boolean): void {
    if (!this.round || this.round.finishedAt !== null || !this.owns()) return;
    this.move(withoutListening(this.round, this.deps.now(), this.deps.shuffle, onlyCurrent));
  }

  // ---- 时长、存储 ----

  private sessionStart({ sessionId, wordId, openedAt }: RoundWord): SessionStart {
    return {
      sessionId,
      wordId,
      // 和练习页一样记成一节练习：复习次数、看板都按它算
      sessionType: 'exercise',
      moduleType: 'exercise',
      startTime: openedAt ?? new Date(this.deps.now()).toISOString(),
      deviceType: this.deps.deviceType(),
      roundStartedAt: this.round!.startedAt
    };
  }

  private withTime(round: StoredRound): StoredRound {
    return this.clock.take().reduce((all, { wordId, activeMs, totalMs }) => addTime(all, wordId, activeMs, totalMs), round);
  }

  /** 不再计时，没归账的不要了 */
  private stopClock(): void {
    this.clock.focus(null);
    this.clock.take();
  }

  private save(): void {
    if (!this.round) return;
    this.round = { ...this.round, savedAt: this.deps.now() };
    writeRound(this.deps.store, this.options.userId, this.round);
  }

  /** 报这几个词到现在为止的累计时长。没交过作答的词服务器上没有会话，不报 */
  private reportWords(round: StoredRound, words: RoundWord[], completed: boolean): void {
    words.filter(word => isAnswered(round, word.wordId)).forEach(({ sessionId, activeMs, totalMs }) => {
      this.deps.outbox.end(sessionId, {
        endTime: new Date(this.deps.now()).toISOString(),
        durationSeconds: Math.round(totalMs / 1000),
        activeTimeSeconds: Math.round(activeMs / 1000),
        completed
      });
    });
  }

  /** 离开、关页面：存下时长和进度，按没做完报。做完了的在 finish 里报过 */
  private report(): void {
    if (!this.round || this.round.finishedAt !== null || !this.owns()) return;
    this.round = this.withTime(this.round);
    this.save();
    this.reportWords(this.round, this.round.words, false);
  }

  /** 一轮做完：报时长，记下今天复习完的词 */
  private finish(round: StoredRound): StoredRound {
    const { store, now } = this.deps;
    const { userId } = this.options;
    this.reportWords(round, round.words, true);
    const day = today(readDay(store, userId), now());
    // 最后一次「第一次作答」是今天的才算今天复习过：昨天答完、今天只补了重考的，日程按昨天排，今天可能又到期。
    const done = round.words.filter(word => word.lastFirstAnswerAt !== null && studyDay(word.lastFirstAnswerAt) === studyDay(now())).map(word => word.wordId);
    // 有作答没记上的又放回来：服务器还排在今天的才会再来（只再来一次）
    writeDay(store, userId, round.words.filter(({ sessionId }) => isUnsaved(store, userId, sessionId))
      .reduce((all, { wordId, sessionId }) => comesAgain(all, wordId, sessionId), { ...day, done: unique([...day.done, ...done]) }));
    return { ...round, finishedAt: round.finishedAt ?? now() };
  }

  // ---- 小结 ----

  private async summarise(run: number): Promise<void> {
    const round = this.round!;
    const { api, outbox, store, now, delay } = this.deps;
    const { userId, exclude } = this.options;
    const sessions = round.words.map(word => word.sessionId);
    let summary: Summary = {
      phase: 'summary',
      words: summaryOf(round),
      saving: 'saving',
      details: 'loading',
      contrasts: [],
      dueLeft: null,
      oneByOne: this.oneByOne,
      note: this.note
    };
    const alive = () => run === this.run && this.round === round;
    const update = (change: Partial<Summary>) => {
      summary = { ...summary, ...change };
      this.show(summary);
    };
    update({});
    await outbox.flush();
    void this.events.flush();
    while (alive() && outbox.pending(sessions) > 0) {
      // 没交上：存着，会自己再试；交上以后再查下次复习时间
      if (summary.saving !== 'waiting') update({ saving: 'waiting' });
      await new Promise<void>(resolve => {
        this.stopListening?.();
        const stop = outbox.subscribe(() => {
          stop();
          resolve();
        });
        this.stopListening = () => {
          stop();
          resolve();
        };
      });
    }
    if (!alive()) return;
    update({ saving: 'saved' });
    const limit = delay(DETAILS_WAIT_MS);
    const [nextReviews, due, contrasts] = await Promise.all([
      atMost<Record<number, string | null>>(api.nextReviews(userId), limit, {}),
      atMost<number[] | null>(api.due(userId).then(({ words }) => words), limit, null),
      Promise.all(round.words.map(({ wordId }) => atMost<ContrastLink | null>(api.contrast(wordId), limit, null)))
    ]);
    if (!alive()) return;
    const reviewed = [...(exclude?.() ?? []), ...doneToday(store, userId, now())];
    const open = unfinishedOf(store, userId, now());
    // 服务器已经排到以后的：这一节算上了，没记上的那道不用再提
    forgetUnsaved(store, userId, round.words.map(({ wordId }) => wordId).filter(id => (reviewMillis(nextReviews[id]) ?? 0) > now()));
    // 作答没记上、服务器又还排着今天复习的才说会再来
    const again = round.words.filter(({ wordId, sessionId }) => isUnsaved(store, userId, sessionId) && (due ?? []).indexOf(wordId) >= 0).length;
    update({
      details: 'ready',
      ...(again > 0 ? { note: { kind: 'updated' as const, words: again } } : {}),
      words: summary.words.map(word => ({ ...word, nextReviewAt: nextReviews[word.wordId] ?? null })),
      // 到期列表没查到时，至少本机没做完的知道
      dueLeft: due || open ? stillToReview(open, due ?? [], reviewed).length : null,
      // 两个词是一对时只带出一次
      contrasts: contrasts.filter((link, i): link is ContrastLink =>
        link !== null && contrasts.findIndex(other => other?.pairId === link.pairId) === i)
    });
  }

  // ---- 页面 ----

  /** 还是这个标签页在做。不是了就停手：显示「在别处打开了」，不再写进度 */
  private owns(): boolean {
    const { store } = this.deps;
    if (store.get(tabKey(this.options.userId)) === this.tab) return true;
    // 做完了停在小结、手上没有题的：没有什么要让出去，留着给人看
    if (this.view.phase !== 'elsewhere' && ['summary', 'empty', 'failed', 'one-by-one'].indexOf(this.view.phase) < 0) {
      this.run += 1;
      this.round = null;
      this.stopClock();
      this.show({ phase: 'elsewhere' });
    }
    return false;
  }

  private watch(): void {
    if (this.stopWatching) return;
    const saveTime = () => {
      this.clock.hide();
      if (!this.round || this.round.finishedAt !== null || !this.owns()) return;
      this.round = this.withTime(this.round);
      this.save();
    };
    this.stopWatching = this.deps.watch({
      onActivity: () => this.clock.activity(),
      // 切到后台就存：手机上接下来可能直接被系统关掉，不再有别的通知
      onHide: () => {
        this.hiddenAt = this.hiddenAt ?? this.deps.now();
        saveTime();
        void this.events.flush(true);
      },
      onShow: () => {
        this.clock.show();
        this.comeBack();
      },
      // 断网时留在这一页接着做的，这些词可能已经在别的设备上做过了
      onOnline: () => {
        if (this.round && this.round.finishedAt === null) void this.recheck();
      },
      onExit: () => {
        this.report();
        this.deps.outbox.flushOnExit();
        void this.events.flush(true);
      },
      onStorage: key => {
        if (key === null || key === tabKey(this.options.userId)) this.owns();
      }
    });
  }

  /** 从后台回来：换了天，或者离开得久 */
  private comeBack(): void {
    const { hiddenAt } = this;
    this.hiddenAt = null;
    const now = this.deps.now();
    if (hiddenAt === null || (now - hiddenAt <= AWAY_MS && studyDay(now) === studyDay(hiddenAt))) return;
    // 停在「没有要复习的」、没取到：现在可能有了，重新取。别的标签页正做着一轮时不去抢
    if (this.view.phase === 'empty' || this.view.phase === 'failed') {
      if (this.owns() || !unfinishedOf(this.deps.store, this.options.userId, now)) void this.start();
    } else if (this.round && this.round.finishedAt === null) void this.recheck();
  }

  private show(view: RoundView): void {
    this.view = view;
    Array.from(this.listeners).forEach(listener => listener());
  }
}
