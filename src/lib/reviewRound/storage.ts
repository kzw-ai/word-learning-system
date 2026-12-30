// 本机存储：一轮的进度、没交上的作答、当天的安排。按身份分键
import { today, unique } from './plan';
import { ROUND_FORMAT, ROUND_FORMAT_WITH_PUZZLES, ROUND_FORMAT_WITH_UPPER, type ReviewDay, type StoredRound } from './types';
import { wordsLeft } from './round';

/** 放了这么久的不再用：服务器认的作答时间最多往前推 31 天（ANSWER_MAX_DELAY） */
export const KEEP_MS = 30 * 24 * 3600_000;

const ROUND = 'reviewRound:';
const DAY = 'reviewRoundDay:';
const TAB = 'reviewRoundTab:';
export const ANSWER = 'reviewRoundAnswer:';
export const END = 'reviewRoundEnd:';
const UNSAVED = 'reviewRoundUnsaved:';
/** 改名没改完的：旧键 → 新键，一个键一条，只搬这一个。下次打开接着搬（见 resumeMoves） */
const MOVE = 'reviewRoundMove:';
const ALL = [ROUND, DAY, TAB, ANSWER, END, UNSAVED];

/**
 * localStorage 的一层包装。写不进去（满了、浏览器不让存）就记在这一页的内存里，照常能做，只是关掉页面就没了
 * （persists 为 false，离开前要提醒）。不直接抛错
 */
export class LocalStore {
  /** 没能写进存储的键；null 是没能删掉的 */
  private readonly memory = new Map<string, string | null>();
  /** 改了名、新键还没能写进存储的：新键 → 旧键。旧的先留在存储里 */
  private readonly movedFrom = new Map<string, string>();

  constructor(private readonly storage: () => Storage | null = () => (typeof window === 'undefined' ? null : window.localStorage)) {}

  get(key: string): string | null {
    const kept = this.memory.get(key);
    if (kept !== undefined) return kept;
    try {
      return this.storage()?.getItem(key) ?? null;
    } catch {
      return null;
    }
  }

  set(key: string, value: string): void {
    this.change(key, value, storage => storage.setItem(key, value));
  }

  remove(key: string): void {
    this.change(key, null, storage => storage.removeItem(key));
  }

  /** 改名。新的存住了才删旧的；存不下时旧的留在存储里（哪怕不是最新的），记下它要改成哪个，这一页当它没有了 */
  move(from: string, to: string): void {
    const value = this.get(from);
    if (value === null) return;
    this.set(to, value);
    if (this.persists(to) || !this.isStored(from)) {
      this.remove(from);
      if (this.get(`${MOVE}${from}`) !== null) this.remove(`${MOVE}${from}`);
      return;
    }
    this.memory.set(from, null);
    this.movedFrom.set(to, from);
    this.set(`${MOVE}${from}`, to);
  }

  keys(prefix: string): string[] {
    const found: string[] = [];
    try {
      const storage = this.storage();
      for (let i = 0; storage && i < storage.length; i += 1) {
        const key = storage.key(i);
        if (key !== null && !this.memory.has(key)) found.push(key);
      }
    } catch {
      // 读不了：只有内存里的
    }
    this.memory.forEach((value, key) => {
      if (value !== null) found.push(key);
    });
    return found.filter(key => key.indexOf(prefix) === 0).sort();
  }

  /** 这个键真的存进了浏览器 */
  persists(key: string): boolean {
    return !this.memory.has(key) && this.get(key) !== null;
  }

  /** 存储里有这个键，不管内存里有没有更新的 */
  private isStored(key: string): boolean {
    try {
      return (this.storage()?.getItem(key) ?? null) !== null;
    } catch {
      return false;
    }
  }

  private change(key: string, value: string | null, write: (storage: Storage) => void): void {
    try {
      const storage = this.storage();
      if (!storage) throw new Error('no storage');
      write(storage);
      this.memory.delete(key);
    } catch {
      this.memory.set(key, value);
      return;
    }
    const old = this.movedFrom.get(key);
    if (old !== undefined) {
      this.movedFrom.delete(key);
      // 又有人用了旧的名字（退出以后还是同一个访客）：那是新的内容，不删
      if (this.get(old) === null) this.remove(old);
      this.remove(`${MOVE}${old}`);
    }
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

const KNOWN_FORMATS: unknown[] = [ROUND_FORMAT, ROUND_FORMAT_WITH_PUZZLES, ROUND_FORMAT_WITH_UPPER];
const isKnownFormat = (format: unknown): boolean => KNOWN_FORMATS.indexOf(format) >= 0;

/** 五级的两种题：界面要用整句和英文，打整词还要知道哪些词也说得通 */
const hasFace = ({ face, sentence, translation, also }: Record<string, unknown>): boolean =>
  face === undefined || (isText(sentence) && typeof translation === 'string' && (face === 'sentence' || (face === 'typed' && isTexts(also))));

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
        && isTexts(question.options) && ids.indexOf(question.wordId) >= 0 && hasFace(question)
        && (question.type !== 'part' || Boolean(question.part)) && (question.type !== 'order' || Boolean(question.order));
    })
    && steps.every(step => ids.indexOf(step.wordId) >= 0
      && (step.options === undefined || isTexts(step.options))
      && (step.kind === 'material' ? isText(step.module) : step.kind === 'question' && isText(step.questionId) && step.questionId in questions))
    && missed.concat(Object.keys(marks)).every(id => id in questions)
    && Object.keys(marks).every(id => isCount(marks[id].tries) && typeof marks[id].first === 'boolean')
    && value.at <= steps.length;
};

/** 读出这个人存着的各轮，先开的在前。坏了的删掉；格式版本不认得的（新版网页存的、又退回了旧版）留着不动，30 天后清掉 */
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

/**
 * 有作答没记上（题目更新过、没有了，再发也一样）的词又放回来：不算今天复习完，服务器还排着要复习的话马上又排得进来，
 * 重做时取的是新题。一天只放回来一次：万一新取的题它也认不得，不能一遍遍重做
 */
export const comesAgain = (day: ReviewDay, wordId: number, sessionId: string): ReviewDay => {
  const before = day.again?.[wordId];
  return before && before !== sessionId ? day
    : { ...day, done: day.done.filter(id => id !== wordId), again: { ...day.again, [wordId]: sessionId } };
};

/** 记下这一节有作答没记上。跟着会话存，不跟着日子：隔天接着做完的，小结里照样要说 */
export const markUnsaved = (store: LocalStore, userId: string, wordId: number, sessionId: string, now: number): void => {
  if (isUnsaved(store, userId, sessionId)) return;
  store.set(`${UNSAVED}${userId}:${sessionId}`, JSON.stringify({ wordId, savedAt: now }));
  writeDay(store, userId, comesAgain(today(readDay(store, userId), now), wordId, sessionId));
};

export const isUnsaved = (store: LocalStore, userId: string, sessionId: string): boolean => store.get(`${UNSAVED}${userId}:${sessionId}`) !== null;

/** 有作答没记上、还没重新排进来的词 */
export const unsavedWords = (store: LocalStore, userId: string): number[] =>
  store.keys(`${UNSAVED}${userId}:`).map(key => parseObject(store.get(key))?.wordId).filter((id): id is number => typeof id === 'number');

/** 又排进来了，前面那几节的记号不用留了 */
export const forgetUnsaved = (store: LocalStore, userId: string, wordIds: number[]): void =>
  store.keys(`${UNSAVED}${userId}:`).filter(key => wordIds.indexOf(Number(parseObject(store.get(key))?.wordId)) >= 0).forEach(key => store.remove(key));

/** 同一个人同时只有一个页面在做：最后打开的那个。别的页面发现这里不是自己了就停手，免得两边互相盖掉进度 */
export const tabKey = (userId: string): string => `${TAB}${userId}`;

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

/** 正好是这个人的键：身份后面是冒号，或者到此为止。返回身份后面的部分，不是他的返回 null */
const restOf = (key: string, prefix: string, userId: string): string | null => {
  if (key.indexOf(`${prefix}${userId}`) !== 0) return null;
  const rest = key.slice(prefix.length + userId.length);
  return rest === '' || rest[0] === ':' ? rest : null;
};
const isKeyOf = (key: string, userId: string): boolean => ALL.some(prefix => restOf(key, prefix, userId) !== null);

/** 访客注册以后换了身份：存着的都改到新账号名下。新账号已经有同名的（几乎不会）留新账号的 */
export const renameStored = (store: LocalStore, from: string, to: string): void => {
  if (from === to) return;
  store.keys('reviewRound').filter(key => isKeyOf(key, from)).forEach(key => {
    const prefix = ALL.filter(name => restOf(key, name, from) !== null)[0];
    const target = `${prefix}${to}${restOf(key, prefix, from)}`;
    if (prefix === TAB || store.get(target) !== null) store.remove(key);
    else store.move(key, target);
  });
};

/** 上次存不下、没搬完的键接着搬：打开时调一次 */
export const resumeMoves = (store: LocalStore): void => store.keys(MOVE).forEach(key => {
  const from = key.slice(MOVE.length);
  const to = store.get(key)!;
  if (store.get(from) !== null && store.get(to) === null) {
    store.move(from, to);
    return;
  }
  store.remove(from);
  store.remove(key);
});

/**
 * 删掉这个人存在本机的（删账号、在公用电脑上退出）。给了 agreed（他同意丢掉的那几条作答的键）的，没交上的作答只删这几条：
 * 别的可能是刚刚在别的标签页答的，没问过他
 */
export const forgetStored = (store: LocalStore, userId: string, agreed?: string[]): void => {
  const mine = (key: string) => isKeyOf(key, userId) && (!agreed || key.indexOf(ANSWER) !== 0 || agreed.indexOf(key) >= 0);
  store.keys('reviewRound').filter(mine).forEach(key => store.remove(key));
  // 要搬到他名下、还没搬完的也一样
  store.keys(MOVE).filter(key => mine(store.get(key)!)).forEach(key => {
    store.remove(key.slice(MOVE.length));
    store.remove(key);
  });
};

/** 清掉放了 30 天以上的一轮、没记上的记号（不管谁的）。作答由 outbox.ts 按会话清 */
export const pruneRounds = (store: LocalStore, now: number): void => {
  store.keys(ROUND).concat(store.keys(UNSAVED)).forEach(key => {
    const savedAt = parseObject(store.get(key))?.savedAt;
    if (!isCount(savedAt) || now - savedAt >= KEEP_MS) store.remove(key);
  });
};
