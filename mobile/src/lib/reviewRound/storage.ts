// 本机存储：一轮的进度、没交上的作答、当天的安排。按身份分键。和网页版不同的只有 LocalStore（见它的说明）
import AsyncStorage from '@react-native-async-storage/async-storage';
import { withStorageRetry } from '@/lib/storage';
import { today, unique } from './plan';
import { ROUND_FORMAT, ROUND_FORMAT_WITH_PUZZLES, type ReviewDay, type StoredRound } from './types';
import { wordsLeft } from './round';

/** 放了这么久的不再用：服务器认的作答时间最多往前推 31 天（ANSWER_MAX_DELAY） */
export const KEEP_MS = 30 * 24 * 3600_000;

const ROUND = 'reviewRound:';
const DAY = 'reviewRoundDay:';
export const ANSWER = 'reviewRoundAnswer:';
export const END = 'reviewRoundEnd:';
const ALL = [ROUND, DAY, ANSWER, END];

/** 本机存储要用到的几个方法（AsyncStorage） */
export interface Backend {
  getAllKeys: () => Promise<readonly string[]>;
  multiGet: (keys: readonly string[]) => Promise<readonly (readonly [string, string | null])[]>;
  setItem: (key: string, value: string) => Promise<void>;
  removeItem: (key: string) => Promise<void>;
}

/** 这个文件管的键都这样开头 */
const PREFIX = 'reviewRound';

/**
 * AsyncStorage 的一层包装。网页的 localStorage 是同步读写的，AsyncStorage 不是：打开 App 时把这些键整个读进内存（load），
 * 之后读都从内存读，写同时写内存和本机。读完以前不能用（总控、作答队列开始前都等 load）。
 * 写不进去（满了、存储出错）就只记在内存里，照常能做，只是 App 关掉就没了（persists 为 false，离开前要提醒）；
 * 之后每次写都顺便把没写进去的再写一遍。不直接抛错
 */
export class LocalStore {
  private readonly values = new Map<string, string>();
  /** 这次打开以后写过、删过的键：读本机读得慢时，不能拿旧的盖掉它们 */
  private readonly touched = new Set<string>();
  /** 没能写进本机（没能删掉）的键 */
  private readonly unsaved = new Set<string>();
  /** 还没写完的 */
  private readonly writing = new Set<Promise<void>>();
  private readonly listeners = new Set<() => void>();
  private loading: Promise<void> | null = null;
  private changes = 0;
  /** 本机存着的读进来了（或者读不出来，只能从空的开始） */
  loaded = false;

  constructor(private readonly backend: Backend = AsyncStorage) {}

  /** 读本机存着的。读过了直接返回；上次没读成的再读一次 */
  load(): Promise<void> {
    this.loading ??= this.read().catch(() => {
      this.loading = null;
    }).then(() => {
      this.loaded = true;
      this.changed();
    });
    return this.loading;
  }

  get(key: string): string | null {
    return this.values.get(key) ?? null;
  }

  set(key: string, value: string): void {
    this.values.set(key, value);
    this.write(key);
  }

  remove(key: string): void {
    this.values.delete(key);
    this.write(key);
  }

  keys(prefix: string): string[] {
    return Array.from(this.values.keys()).filter(key => key.startsWith(prefix)).sort();
  }

  /** 写进了本机（正在写的也算：离开这一页不耽误它写完） */
  persists(key: string): boolean {
    return this.values.has(key) && !this.unsaved.has(key);
  }

  /** 等正在写的都写完 */
  async settled(): Promise<void> {
    while (this.writing.size > 0) await Promise.all(Array.from(this.writing));
  }

  /** 没写进去的再写一遍（切到后台时调：接下来可能被系统关掉） */
  saveAgain(): void {
    Array.from(this.unsaved).forEach(key => this.save(key));
  }

  /** 内容有变化、读完了的时候通知，返回取消的函数。version 每次变化都不同（useSyncExternalStore 用） */
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  version = (): number => this.changes;

  private async read(): Promise<void> {
    const keys = (await withStorageRetry(() => this.backend.getAllKeys())).filter(key => key.startsWith(PREFIX));
    const saved = keys.length ? await withStorageRetry(() => this.backend.multiGet(keys)) : [];
    saved.forEach(([key, value]) => {
      if (value !== null && !this.touched.has(key)) this.values.set(key, value);
    });
  }

  private write(key: string): void {
    this.touched.add(key);
    this.unsaved.delete(key);
    this.save(key);
    this.saveAgain();
    this.changed();
  }

  /** 把这个键现在的值写进本机。写的先后就是调用的先后（AsyncStorage 按调用先后执行），后写的不会被先写的盖掉 */
  private save(key: string): void {
    const value = this.values.get(key);
    const latest = () => this.values.get(key) === value;
    const run = (value === undefined ? this.backend.removeItem(key) : this.backend.setItem(key, value)).then(() => {
      if (latest()) this.unsaved.delete(key);
    }, () => {
      if (latest()) this.unsaved.add(key);
    }).then(() => {
      this.writing.delete(run);
    });
    this.writing.add(run);
  }

  private changed(): void {
    this.changes += 1;
    Array.from(this.listeners).forEach(listener => listener());
  }
}

/** 解析存着的 JSON 对象；坏了的返回 null */
export const parseObject = (raw: string | null): Record<string, unknown> | null => {
  try {
    const value: unknown = JSON.parse(raw ?? 'null');
    return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : null;
  } catch {
    return null;
  }
};

const isText = (value: unknown): value is string => typeof value === 'string' && value !== '';
const isCount = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0;
const isList = (value: unknown): value is Record<string, unknown>[] =>
  Array.isArray(value) && value.every(item => typeof item === 'object' && item !== null);
const isTexts = (value: unknown): value is string[] => Array.isArray(value) && value.every(item => typeof item === 'string');
const isRecord = (value: unknown): value is Record<string, Record<string, unknown>> =>
  typeof value === 'object' && value !== null && !Array.isArray(value) && isList(Object.keys(value).map(key => (value as Record<string, unknown>)[key]));

const isKnownFormat = (format: unknown): boolean => format === ROUND_FORMAT || format === ROUND_FORMAT_WITH_PUZZLES;

/** 界面和续做要用到的都在、互相对得上，才接着用；差一样就整轮不要（作答另外存着，不受影响） */
const isUsable = (value: Record<string, unknown>): boolean => {
  const { words, questions, steps, marks, missed, current } = value;
  if (!isKnownFormat(value.format) || !isText(value.id) || !isText(value.startedAt) || Number.isNaN(Date.parse(value.startedAt))) return false;
  if (!isCount(value.createdAt) || !isCount(value.savedAt) || !isCount(value.at) || !isCount(value.streak)) return false;
  if (!isList(words) || !isRecord(questions) || !isList(steps) || !isRecord(marks) || !isTexts(missed)) return false;
  if (!isList([current]) || !isTexts((current as Record<string, unknown>).eliminated)) return false;
  const ids = words.map(word => word.wordId);
  return words.every(word => isCount(word.wordId) && isText(word.word) && isText(word.sessionId) && isCount(word.activeMs) && isCount(word.totalMs))
    && Object.keys(questions).every(id => {
      const question = questions[id];
      return question.id === id && isText(question.type) && isText(question.correctAnswer) && typeof question.question === 'string'
        && isTexts(question.options) && ids.indexOf(question.wordId) >= 0
        && (question.type !== 'part' || Boolean(question.part)) && (question.type !== 'order' || Boolean(question.order));
    })
    && steps.every(step => ids.indexOf(step.wordId) >= 0
      && (step.options === undefined || isTexts(step.options))
      && (step.kind === 'material' ? isText(step.module) : step.kind === 'question' && isText(step.questionId) && step.questionId in questions))
    && missed.concat(Object.keys(marks)).every(id => id in questions)
    && Object.keys(marks).every(id => isCount(marks[id].tries) && typeof marks[id].first === 'boolean')
    && value.at <= steps.length;
};

/** 读出这个人存着的各轮，先开的在前。坏了的删掉；格式版本不认得的（新版 App 存的、又装回了旧版）留着不动，30 天后清掉 */
export const readRounds = (store: LocalStore, userId: string): StoredRound[] => {
  const rounds: StoredRound[] = [];
  store.keys(`${ROUND}${userId}:`).forEach(key => {
    const value = parseObject(store.get(key));
    if (value && !isKnownFormat(value.format) && isCount(value.savedAt)) return;
    if (value && isUsable(value)) rounds.push(value as unknown as StoredRound);
    else store.remove(key);
  });
  return rounds.sort((a, b) => a.createdAt - b.createdAt);
};

export const writeRound = (store: LocalStore, userId: string, round: StoredRound): void =>
  store.set(`${ROUND}${userId}:${round.id}`, JSON.stringify(round));

export const deleteRound = (store: LocalStore, userId: string, roundId: string): void => store.remove(`${ROUND}${userId}:${roundId}`);

export const readDay = (store: LocalStore, userId: string): ReviewDay | null => {
  const value = parseObject(store.get(`${DAY}${userId}`));
  return value && isText(value.day) && Array.isArray(value.done) && value.done.every(isCount)
    ? value as unknown as ReviewDay
    : null;
};

export const writeDay = (store: LocalStore, userId: string, day: ReviewDay): void => store.set(`${DAY}${userId}`, JSON.stringify(day));

/** 没做完的，给首页、今日复习、看板显示「Continue your review」用 */
export interface UnfinishedRound {
  words: { wordId: number; word: string }[];
  /** 还剩几道题（含要重考的） */
  questionsLeft: number;
}

/** 没做完的几轮合起来算（点了其中一个词单独做，会分成两轮），先开的在前，接着做也是这个先后；没有为 null */
export const unfinishedOf = (store: LocalStore, userId: string, now: number): UnfinishedRound | null => {
  const rounds = readRounds(store, userId).filter(item => item.finishedAt === null && now - item.savedAt < KEEP_MS && wordsLeft(item).length > 0);
  if (rounds.length === 0) return null;
  const words = rounds.reduce<UnfinishedRound['words']>((all, round) => {
    const left = wordsLeft(round);
    return [...all, ...round.words.filter(({ wordId }) => left.indexOf(wordId) >= 0 && !all.some(other => other.wordId === wordId))
      .map(({ wordId, word }) => ({ wordId, word }))];
  }, []);
  return {
    words,
    questionsLeft: rounds.reduce((sum, round) => sum + round.missed.length
      + round.steps.slice(round.current.done ? round.at + 1 : round.at).filter(step => step.kind === 'question').length, 0)
  };
};

/**
 * 今天还要复习哪些词：没做完的里剩下的在前，再是到期列表里今天还没复习的（reviewed 是今天复习完的）。
 * 服务器的到期列表不知道没做完的：里面已经练到的词不在列表上了，只数列表会少
 */
export const stillToReview = (open: UnfinishedRound | null, due: number[], reviewed: number[]): number[] => {
  const started = open ? open.words.map(({ wordId }) => wordId) : [];
  return [...started, ...due.filter(id => started.indexOf(id) < 0 && reviewed.indexOf(id) < 0)];
};

/** 今天在混合轮里复习完的词 */
export const doneToday = (store: LocalStore, userId: string, now: number): number[] => unique(today(readDay(store, userId), now).done);

/** 访客注册以后换了身份：存着的都改到新账号名下。新账号已经有同名的（几乎不会）留新账号的 */
export const renameStored = (store: LocalStore, from: string, to: string): void => {
  if (from === to) return;
  ALL.forEach(prefix => {
    store.keys(`${prefix}${from}`).forEach(key => {
      const rest = key.slice(prefix.length + from.length);
      // 只要正好是这个人的键：身份后面是冒号，或者到此为止
      if (rest !== '' && rest[0] !== ':') return;
      const value = store.get(key);
      const target = `${prefix}${to}${rest}`;
      if (value !== null && store.get(target) === null) store.set(target, value);
      store.remove(key);
    });
  });
};

/** 删掉这个人存在本机的（删账号） */
export const forgetStored = (store: LocalStore, userId: string): void => {
  ALL.forEach(prefix => {
    store.keys(`${prefix}${userId}`).forEach(key => {
      const rest = key.slice(prefix.length + userId.length);
      if (rest === '' || rest[0] === ':') store.remove(key);
    });
  });
};

/** 清掉放了 30 天以上的一轮（不管谁的）。作答由 outbox.ts 按会话清 */
export const pruneRounds = (store: LocalStore, now: number): void => {
  store.keys(ROUND).forEach(key => {
    const savedAt = parseObject(store.get(key))?.savedAt;
    if (!isCount(savedAt) || now - savedAt >= KEEP_MS) store.remove(key);
  });
};
