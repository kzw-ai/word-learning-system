// 混合复习一轮的逻辑（不含界面）。网页 src/lib/reviewRound/ 的移植，文件名、函数名都一样，改动两边要一起改。
//
// 复习页：useReviewRound（useReviewRound.ts）给出现在该显示什么（RoundView）和几个动作。
// 别的页面用这个文件里的几个函数：有没有没做完的一轮、今天在混合轮里复习完了哪些词、补交没交上的作答、换身份时改名。
//
// 文件分工：
//   plan.ts        这一轮放哪几个词，今天出不出新题
//   order.ts       几个词轮着来的排法
//   round.ts       一轮的状态怎么变（纯函数）
//   clock.ts       整轮一个计时器，时间归到各个词
//   outbox.ts      作答队列
//   events.ts      行为事件
//   storage.ts     本机存储
//   api.ts page.ts 接口、切前后台
//   controller.ts  把上面这些接起来
//
// 和网页不同的：本机存储换成 AsyncStorage，打开 App 时读进内存（storage.ts 的 LocalStore）；没有「别的标签页」那一套；
// 主动退出登录不删本机存着的（自己的手机，同练习页的作答队列），只有删账号才删；注册时交接访客的作答（见 register.tsx）
import * as Crypto from 'expo-crypto';
import { activeNow } from '@/lib/activeClock';
import { getActiveAuthUserId, isAuthTransitioning } from '@/lib/authHeaders';
import { shuffled } from '@/lib/exercise/questions';
import { goQuiet, isQuiet } from '@/lib/exercise/quiet';
import { LOCAL_STEP_TIMEOUT_MS } from '@/lib/storage';
import { isMissing, reviewApi, type ReviewApi } from './api';
import { ReviewRoundController, type RoundOptions } from './controller';
import { AnswerOutbox } from './outbox';
import { isPageVisible, watchPage } from './page';
import { unique } from './plan';
import { doneToday, forgetStored, LocalStore, renameStored, stillToReview, unfinishedOf, type UnfinishedRound } from './storage';

export type { AnswerInput, CheckMark, RoundOptions } from './controller';
export type { AnswerOutcome } from './round';
export type { UnfinishedRound } from './storage';
export type {
  ContrastLink, ExtraQuestionType, MaterialModule, ReviewQuestion, ReviewQuestionType, RoundNote, RoundProgress, RoundView, SegmentState, WordInfo,
  WordSummary
} from './types';
export { stillToReview };

const store = new LocalStore();
// 一打开就读：走到首页、复习页时早就有了
void store.load();
const outboxes = new Map<string, AnswerOutbox>();
/** 正在注册、交接给新账号的访客：这期间不再按访客交作答，服务器并完以后才到的就落在没人用的访客名下了 */
const handovers = new Set<string>();

const wait = (ms: number) => new Promise<void>(resolve => {
  setTimeout(resolve, ms);
});

/** 现在的登录凭证是这个人的，能交他的作答 */
const isCurrent = (userId: string): boolean => userId === getActiveAuthUserId() && !isAuthTransitioning() && !handovers.has(userId);

/** 一个人只有一条队列 */
const outboxFor = (userId: string): AnswerOutbox => {
  let outbox = outboxes.get(userId);
  if (!outbox) {
    outbox = new AnswerOutbox(userId, {
      store,
      // 先存本机、再交：交到一半 App 被关掉也还在。存储卡住时不一直等
      post: async (path, body) => {
        await Promise.race([store.settled(), wait(LOCAL_STEP_TIMEOUT_MS)]);
        if (!isCurrent(userId)) throw new Error('The signed-in identity changed before the answer was sent');
        return reviewApi.post(path, body);
      },
      isCurrent,
      now: Date.now,
      later: (run, ms) => {
        const timer = setTimeout(run, ms);
        return () => clearTimeout(timer);
      }
    });
    outboxes.set(userId, outbox);
  }
  return outbox;
};

/** 现在做不了混合复习（后端还没有这个接口，或者关着）：记十分钟，这期间直接逐词复习，不用每个词都再问一遍 */
const OFF_FOR_MS = 10 * 60_000;
let offUntil = 0;
export const roundsOff = (): boolean => Date.now() < offUntil;

const api: ReviewApi = {
  ...reviewApi,
  round: async (...args) => {
    try {
      const payload = await reviewApi.round(...args);
      offUntil = payload.enabled ? 0 : Date.now() + OFF_FOR_MS;
      return payload;
    } catch (error) {
      // 服务器出错（5xx）的不记：下一个词可能就好了
      if (isMissing(error)) offUntil = Date.now() + OFF_FOR_MS;
      throw error;
    }
  }
};

/** 建一个总控，用 useReviewRound 时不用自己调 */
export const createReviewRound = (options: RoundOptions): ReviewRoundController => new ReviewRoundController(options, {
  api,
  store,
  outbox: outboxFor(options.userId),
  now: Date.now,
  ticks: () => performance.now(),
  foreground: activeNow,
  shuffle: shuffled,
  newId: () => Crypto.randomUUID(),
  isVisible: isPageVisible,
  watch: watchPage,
  // 同 TimeTracker
  deviceType: () => 'mobile',
  pageUrl: () => '/review',
  delay: wait,
  isQuiet,
  goQuiet
});

/** 本机存着的有没有变化：界面用 useRoundProgress，不直接用这两个 */
export const { subscribe: subscribeReviewData, version: reviewDataVersion } = store;

/** 本机有没有没做完的（几轮合起来算）：有就把「Start reviewing」换成「Continue your review」，进 /review 会从最早的那轮接着做 */
export const unfinishedRound = (userId: string): UnfinishedRound | null => unfinishedOf(store, userId, Date.now());

/**
 * 今天在混合轮里复习完的词，加上做过、作答还没交上的：和 reviewedToday 一起，从到期列表、首页的数里去掉。
 * 开新的一轮时也不放它们，两边不去掉的话会显示「还有 2 个」、点进去却没有
 */
export const reviewedInRounds = (userId: string): number[] =>
  unique([...doneToday(store, userId, Date.now()), ...outboxFor(userId).pendingWords()]);

/** 有没交上的作答就补交。知道是谁了、回到前台时各调一次，不用等学习者再进复习页 */
export const deliverReviewAnswers = (userId: string): void => {
  store.saveAgain();
  void outboxFor(userId).flush();
};

/** 等本机存着的读完；存储卡住时不一直等，不然退出、注册会停在那里 */
const loadWithin = () => Promise.race([store.load(), wait(LOCAL_STEP_TIMEOUT_MS)]);

/** 补交，最多等 waitMs。返回还有几个词的作答没交上 */
const deliverWithin = async (userId: string, waitMs: number): Promise<number> => {
  const outbox = outboxFor(userId);
  await Promise.race([outbox.flush(), wait(waitMs)]);
  return outbox.waitingWords().length;
};

/**
 * 退出登录之前调：先补交，最多等 4 秒，返回还有几个词的没交上（0 是都交上了，不用问）。
 * 和网页不同：退出以后没交上的仍留在本机，下次用这个账号登录时补交，不会丢
 */
export const reviewAnswersLeft = async (userId: string): Promise<number> => {
  await loadWithin();
  // 只剩时长没报上的，不值得让人等
  return deliverWithin(userId, outboxFor(userId).pending() > 0 ? 4_000 : 1_000);
};

/**
 * 访客注册之前调：把他的作答都交上，注册时服务器才能并进新账号。全交上了返回结束交接的函数（注册完、不注册了都要调），
 * 这期间不再按访客交；没交完返回 null，先不注册
 */
export const holdReviewAnswers = async (guestId: string, waitMs = 15_000): Promise<(() => void) | null> => {
  await loadWithin();
  // 读不出来就不知道有没有没交的
  if (!store.loaded) return null;
  if (outboxFor(guestId).pending() > 0 && await deliverWithin(guestId, waitMs) > 0) return null;
  handovers.add(guestId);
  return () => {
    handovers.delete(guestId);
  };
};

/** 访客注册成功、记录并进新账号以后调：没做完的一轮、没交上的作答都改到新账号名下 */
export const moveReviewData = async (from: string, to: string): Promise<void> => {
  await store.load();
  renameStored(store, from, to);
};

/** 删账号时调 */
export const forgetReviewData = async (userId: string): Promise<void> => {
  await loadWithin();
  forgetStored(store, userId);
};
