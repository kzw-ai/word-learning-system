// 混合复习一轮的前端逻辑（不含界面）。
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
//   api.ts page.ts 接口、页面事件
//   controller.ts  把上面这些接起来
import { isIdentityCurrent } from '@/src/context/LearningContext';
import { activeNow } from '@/src/lib/activeClock';
import { goQuiet, isQuiet } from '@/src/lib/exercise/quiet';
import { reviewApi } from './api';
import { ReviewRoundController, type RoundOptions } from './controller';
import { AnswerOutbox } from './outbox';
import { isPageVisible, watchPage } from './page';
import { unique } from './plan';
import { doneToday, forgetStored, LocalStore, renameStored, resumeMoves, stillToReview, tabKey, unfinishedOf, type UnfinishedRound } from './storage';

export type { AnswerInput, CheckMark, RoundOptions } from './controller';
export type { AnswerOutcome } from './round';
export type { UnfinishedRound } from './storage';
export type {
  ContrastLink, ExtraQuestionType, MaterialModule, ReviewQuestion, ReviewQuestionType, RoundNote, RoundProgress, RoundView, SegmentState, WordInfo,
  WordSummary
} from './types';
export { stillToReview };

const store = new LocalStore();
// 上次注册时没改完名的
resumeMoves(store);
const outboxes = new Map<string, AnswerOutbox>();

/**
 * 正在注册的访客，值是开始的时刻：从发注册请求到改好名，服务器可能已经把他的记录并进新账号，再按访客交就被拒收、
 * 或者落在没人用的访客名下。记在共用的存储里，别的标签页也停。注册到一半页面被关掉的，过一分钟不算
 */
const handoverKey = (userId: string) => `reviewRoundHandover:${userId}`;
const HANDOVER_MS = 60_000;
const isHandingOver = (userId: string): boolean => {
  const since = Number(store.get(handoverKey(userId)));
  return since > 0 && Math.abs(Date.now() - since) < HANDOVER_MS;
};

/** 一个人在这一页里只有一条队列 */
const outboxFor = (userId: string): AnswerOutbox => {
  let outbox = outboxes.get(userId);
  if (!outbox) {
    const created = new AnswerOutbox(userId, {
      store,
      post: reviewApi.post,
      isCurrent: id => isIdentityCurrent(id) && !isHandingOver(id),
      now: Date.now,
      later: (run, ms) => {
        const timer = setTimeout(run, ms);
        return () => clearTimeout(timer);
      }
    });
    outboxes.set(userId, created);
    if (typeof window !== 'undefined') {
      const again = () => {
        if (created.pending() > 0) void created.flush();
      };
      window.addEventListener('online', again);
      // 别的标签页没注册成：这边停着的接着交
      window.addEventListener('storage', ({ key, newValue }) => {
        if (key === handoverKey(userId) && newValue === null) again();
      });
    }
    outbox = created;
  }
  return outbox;
};

const newId = (): string => (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
  ? crypto.randomUUID()
  : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`);

const shuffle = <T>(items: T[]): T[] => {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
};

/** 建一个总控，用 useReviewRound 时不用自己调 */
export const createReviewRound = (options: RoundOptions): ReviewRoundController => new ReviewRoundController(options, {
  api: reviewApi,
  store,
  outbox: outboxFor(options.userId),
  now: Date.now,
  ticks: () => performance.now(),
  foreground: activeNow,
  shuffle,
  newId,
  isVisible: isPageVisible,
  watch: watchPage,
  // 同 TimeTracker.getDeviceType
  deviceType: () => (/Mobi|Android/i.test(navigator.userAgent) ? 'mobile' : 'web'),
  pageUrl: () => window.location.pathname,
  delay: ms => new Promise(resolve => setTimeout(resolve, ms)),
  isQuiet,
  goQuiet
});

/** 本机有没有没做完的（几轮合起来算）：有就把「Start reviewing」换成「Continue your review」，进 /review 会从最早的那轮接着做 */
export const unfinishedRound = (userId: string): UnfinishedRound | null => unfinishedOf(store, userId, Date.now());

/**
 * 今天在混合轮里复习完的词，加上做过、作答还没交上的：和 reviewedToday 一起，从到期列表、首页的数里去掉。
 * 开新的一轮时也不放它们，两边不去掉的话会显示「还有 2 个」、点进去却没有
 */
export const reviewedInRounds = (userId: string): number[] =>
  unique([...doneToday(store, userId, Date.now()), ...outboxFor(userId).pendingWords()]);

/** 有没交上的作答就补交。网站一打开（身份定了以后）调一次，不用等学习者再进复习页 */
export const deliverReviewAnswers = (userId: string): void => void outboxFor(userId).flush();

const LEAVING = { 'sign-out': 'Sign out', switch: 'Switch accounts' };

/**
 * 退出登录、换登别的账号之前调：之后本机的记录要清掉（可能是公用电脑），凭证也没了。先补交，最多等几秒；
 * 还有交不上的，说清楚会丢几个词的、问一句。都交上了的不问，也不等。
 * 不走返回 false；走的话返回同意丢掉的那几条作答的键（都交上了是空的），清本机记录时给 forgetReviewData。
 * stillHere：等的时候可能已经离开了那一页，不能在别的页面上弹框，按不走算
 */
export const confirmReviewSent = async (
  userId: string, leaving: keyof typeof LEAVING, stillHere: () => boolean = () => true
): Promise<string[] | false> => {
  // 别的标签页正做着复习的先停手，和「在别的标签页打开了」一样：问完、等退出的时候又答了题，会跟着一起清掉。
  // 没退成的话，在那边点「Continue here」接着做
  store.set(tabKey(userId), newId());
  const outbox = outboxFor(userId);
  // 只剩时长没报上的，不值得让人等
  const waitMs = outbox.pending() > 0 ? 4_000 : 1_000;
  await Promise.race([outbox.flush(), new Promise(resolve => setTimeout(resolve, waitMs))]);
  const count = outbox.waitingWords().length;
  const lost = outbox.waitingKeys();
  if (count === 0) return lost;
  return stillHere() && window.confirm(
    `Your answers for ${count} ${count === 1 ? 'word' : 'words'} haven’t been sent yet. ${LEAVING[leaving]} anyway? They’ll be lost.`) && lost;
};

/**
 * 访客注册之前调：先不按他交作答，路上的那一条等它有结果。返回结束交接的函数：改好名、或者没注册成都要调。
 * 没交上的不用先交完，改名以后按新账号交
 */
export const holdReviewAnswers = async (guestId: string): Promise<() => void> => {
  store.set(handoverKey(guestId), String(Date.now()));
  const outbox = outboxFor(guestId);
  await outbox.idle();
  return () => {
    store.remove(handoverKey(guestId));
    if (outbox.pending() > 0) void outbox.flush();
  };
};

/** 访客注册成功、记录并进新账号以后调：没做完的一轮、没交上的作答都改到新账号名下 */
export const moveReviewData = (from: string, to: string): void => renameStored(store, from, to);

/**
 * 删账号、在公用电脑上退出时调。退出时给 agreed（confirmReviewSent 返回的）：没问过他的作答（等退出的响应时，在别的标签页
 * 又接着做、答了题）不清，现在没有凭证交不了，留到下次登录这个账号
 */
export const forgetReviewData = (userId: string, agreed?: string[]): void =>
  forgetStored(store, userId, agreed && outboxFor(userId).waitingKeys().filter(key => agreed.indexOf(key) < 0));
