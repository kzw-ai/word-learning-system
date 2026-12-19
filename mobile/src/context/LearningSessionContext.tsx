// 源文件：src/context/LearningSessionContext.tsx（网页版）。RN 版：localStorage → AsyncStorage。
import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { AppState, View } from 'react-native';
import { useLearningContext } from './LearningContext';
import { fetchLearningState, saveLearningState } from '@/lib/apiClient';
import { getLocalWithRetry, removeLocalWithRetry, setLocal } from '@/lib/storage';
import { todayReviewKey } from '@/lib/reviewDay';

export interface LearningSessionState {
  wordId?: number | null;
  word?: string | null;
  module?: string | null;
  vksLevel?: string | null;
  /** 从「今日复习」进入时为 true：学完一个词后回到复习列表继续下一个，只存本地。 */
  reviewMode?: boolean | null;
  /** 今天已经复习过的词（当天有效），只存本地。 */
  reviewedWordIds?: number[] | null;
  reviewDate?: string | null;
  /** 这一轮从哪一步进入（VKS 自评或复习推荐决定），只存本地。 */
  entryModule?: string | null;
  /** 照哪条推荐开始学这个词（adaptive_recommendation.id）。 */
  recommendationId?: number | null;
  lastUpdated?: string | null;
}

interface LearningSessionContextValue {
  session: LearningSessionState;
  /** 本地状态是否已读入（首帧 false，读完后 true）。追踪器等它就绪才建会话。 */
  hydrated: boolean;
  /** 服务器上的学习状态是否已恢复完（取回、失败或超时）。 */
  restored: boolean;
  /** 服务器状态确实取回了（不含超时与失败）。 */
  serverStateLoaded: boolean;
  updateSession: (session: Partial<LearningSessionState>) => void;
  clearSession: () => void;
  /** 登记 / 撤销「用户正在这一页学这个词」（见 useStudyingMark）；owner 标明是哪一页，撤销时只撤自己的 */
  markStudying: (owner: object, wordId: number | null, keepWhenHidden?: () => boolean) => void;
  /** 首页、看板、复习列表这类不在学的页面挂上（见 useNotStudyingPage），返回卸载时调用的函数 */
  enterNotStudyingPage: () => () => void;
  /**
   * 服务器上的学习位置并了进来、词或步骤变了（seq 每次加一）。停在学习步骤页上的要跟到服务器记的那一步
   * （见 useFollowServerMove）：不然那一页取到新词的数据后会按自己的步骤记位置，把另一台设备上的进度退回去
   */
  /** selfCheck：换到了另一个词、那边还没自评（服务器上这个词没有步骤），要跟到这个词的自评页 */
  serverMove: { seq: number; module: string | null; guardId: number; wordId: number | null; selfCheck: boolean } | null;
  /** 跟随组件处理完一次 serverMove（跳完、离开了原页或不用跳）时调用：解除这一次的「步骤页不记自己的步骤」 */
  settleServerMove: (guardId: number) => void;
  /** 正在跟随到哪个词、哪一步（还没跟过去）；没有时为 null。见 useFollowingAway */
  followTarget: () => { wordId: number | null; module: string | null } | null;
  /** 守卫解除了几次。变了说明 followTarget() 的结果可能变了（各页借此重新渲染） */
  followEpoch: number;
  /** 用户在页面上动了（触摸）：回来的窗口结束（见 RESUME_SYNC_MS）。根布局在最外层接住所有触摸后调用 */
  noteUserActivity: () => void;
}

const DEFAULT_SESSION: LearningSessionState = {
  wordId: null,
  word: null,
  module: null,
  vksLevel: null,
  reviewMode: null,
  reviewedWordIds: null,
  reviewDate: null,
  entryModule: null,
  recommendationId: null,
  lastUpdated: null,
};

const LearningSessionContext = createContext<LearningSessionContextValue | undefined>(undefined);

const storageKeyForUser = (userId: string) => `learningSession:${userId}`;

/** 清理某个用户的本地学习位置镜像（注册并库、退出或永久删号时调用） */
export const clearLocalSession = async (userId: string | null | undefined) => {
  if (!userId) return;
  // 偶发删不掉先重试：留下的话，再登这个账号会恢复本该清掉的位置
  await removeLocalWithRetry(storageKeyForUser(userId));
};

const loadSessionFromStorage = async (userId: string): Promise<LearningSessionState> => {
  try {
    const raw = await getLocalWithRetry(storageKeyForUser(userId));
    if (!raw) return DEFAULT_SESSION;
    const parsed = JSON.parse(raw) as LearningSessionState;
    if (parsed && typeof parsed === 'object') {
      return {
        wordId: parsed.wordId ?? null,
        word: parsed.word ?? null,
        module: parsed.module ?? null,
        vksLevel: parsed.vksLevel ?? null,
        reviewMode: parsed.reviewMode ?? null,
        reviewedWordIds: Array.isArray(parsed.reviewedWordIds) ? parsed.reviewedWordIds : null,
        reviewDate: parsed.reviewDate ?? null,
        entryModule: parsed.entryModule ?? null,
        recommendationId: typeof parsed.recommendationId === 'number' ? parsed.recommendationId : null,
        lastUpdated: parsed.lastUpdated ?? null,
      };
    }
  } catch (error) {
    console.warn('Failed to parse learning session from storage', error);
  }
  return DEFAULT_SESSION;
};

const persistSessionToStorage = async (userId: string, session: LearningSessionState) => {
  try {
    await setLocal(storageKeyForUser(userId), JSON.stringify(session));
  } catch (error) {
    console.warn('Failed to persist learning session', error);
  }
};

/** 只存本机、不同步到服务器的字段（服务器的学习位置没有它们） */
const LOCAL_ONLY_KEYS = new Set<string>(['reviewMode', 'reviewedWordIds', 'reviewDate', 'entryModule']);

/** 服务器返回的学习位置 */
type ServerLearningState = NonNullable<Awaited<ReturnType<typeof fetchLearningState>>>;

/** 学习页撤销「正在学」后保留的交接时间：同一个词翻到下一步，新页取到数据一般用不了这么久（同网页） */
const STUDY_HANDOVER_MS = 15_000;

/** 学着的页面切到后台以后，这么久以内还算在学：切到微信回一条消息就回来，不该因为这时重试恰好返回就换词（同网页） */
const HIDDEN_GRACE_MS = 30_000;
// 在后台待过宽限时间再回来：这之后一小段时间里到的服务器位置也照常采用（人离开过，另一台设备上的更新）。
// iOS 上后台的定时器不跑，宽限到期的检查要在回来时补做；回前台时立刻重取的结果也在这段时间里到（同网页）
const RESUME_SYNC_MS = 20_000;
// 并进来的服务器位置换了词或步骤、步骤页还没跟过去时，这一页不记自己的步骤，最长这么久（跟随组件处理完就提前解除）
const FOLLOW_GUARD_MS = 10_000;

export const LearningSessionProvider: React.FC<React.PropsWithChildren<{}>> = ({ children }) => {
  const { userId } = useLearningContext();
  const [session, setSession] = useState<LearningSessionState>(DEFAULT_SESSION);
  const [hydratedFor, setHydratedFor] = useState<string | null>(null);
  const hydrated = Boolean(userId) && hydratedFor === userId;
  const [restoredFor, setRestoredFor] = useState<string | null>(null);
  const restored = Boolean(userId) && restoredFor === userId;
  const [serverStateFor, setServerStateFor] = useState<string | null>(null);
  const serverStateLoaded = Boolean(userId) && serverStateFor === userId;
  const [serverMove, setServerMove] = useState<{ seq: number; module: string | null; guardId: number; wordId: number | null; selfCheck: boolean } | null>(null);
  // 守卫解除了几次：各页据此重新看要不要建计时会话（见 useFollowingAway）
  const [followEpoch, setFollowEpoch] = useState(0);
  // 刚并进来的服务器位置（词或步骤变了的），提交后由下面的 effect 发出 serverMove
  const serverMergedRef = useRef<{ state: LearningSessionState; guardId: number; selfCheck: boolean } | null>(null);
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // 防抖中、还没发出的那次保存（见 syncToBackend）：App 切走时立刻发出
  const pendingSaveRef = useRef<(() => void) | null>(null);
  // 这次打开的 App 是哪个来源、记下了第几次保存：服务器按顺序号定同一来源的先后（见 saveLearningState）
  const clientIdRef = useRef('');
  if (!clientIdRef.current) clientIdRef.current = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
  const saveSeqRef = useRef(0);
  const saveChainRef = useRef<Promise<void>>(Promise.resolve());
  const userIdRef = useRef(userId);
  // 用户此刻正在学的词（学习页、练习页显示出词或题以后登记，离开时撤销）。服务器位置重试才取到、又是另一个词时，
  // 只有正在学才保留本机的，免得打断；停在首页、看板时照常按时间合并。撤销后留一小段交接时间（owner 为 null、
  // until 为截止时刻），同一个词翻到下一步时新页取到数据前不留空档（同网页）
  const studyingRef = useRef<{ owner: object | null; wordId: number; keepWhenHidden?: () => boolean; until: number } | null>(null);
  // 因为用户正在学而暂不采用的服务器位置：离开学习页（交接时间过了没人接手）以后再按时间比较一次（同网页）
  // away：App 在后台超过宽限时间时取到、先存着的（见取位置的 effect；同网页）
  const pendingServerRef = useRef<{ userId: string; state: ServerLearningState; away?: boolean } | null>(null);
  const releaseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // App 从什么时候起不在前台（在前台时为 null）。切走不久的还算在学，见 HIDDEN_GRACE_MS
  const hiddenAtRef = useRef<number | null>(null);
  const graceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // 在后台待过宽限时间、刚回来：到这个时刻之前不算在学（见 RESUME_SYNC_MS）
  const resumedUntilRef = useRef(0);
  // 后台时只记在本机、还没上传的步骤（见 updateSession），回到前台再补传
  const deferredSyncRef = useRef(false);
  // 守卫到期的定时器：跟随组件没处理到时，到点解除守卫并让各页重新看
  const guardTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // 刚并进来、步骤页还没跟过去的服务器位置（见 FOLLOW_GUARD_MS）；id 区分是哪一次
  const followGuardRef = useRef<{ id: number; wordId: number | null; module: string | null; until: number } | null>(null);
  const guardIdRef = useRef(0);
  // 挂着的「不在学」页面数（首页、看板、复习列表）。离开学习页回到这些页面时，交接时间不用再等（同网页）
  const notStudyingPagesRef = useRef(0);
  // 离开超过宽限时间再回来时重取服务器位置（由取位置的 effect 提供，见下）
  const resyncRef = useRef<(() => void) | null>(null);

  // 此刻算不算有人在本机学：交接时间过了不算；App 不在前台不算（切走以后，另一台设备上学的才是新的），
  // 练习页有作答没存上时例外（换词会把它们丢掉）
  const studyingNow = useCallback(() => {
    const studying = studyingRef.current;
    if (!studying) return null;
    if (studying.owner === null && Date.now() > studying.until) return null;
    // 在后台待久了刚回来：人离开过，这时到的服务器位置（另一台设备上的）照常采用；有作答会丢的除外
    if (Date.now() < resumedUntilRef.current && !studying.keepWhenHidden?.()) return null;
    if (AppState.currentState === 'background' && !studying.keepWhenHidden?.()) {
      const hiddenAt = hiddenAtRef.current;
      if (hiddenAt === null || Date.now() - hiddenAt > HIDDEN_GRACE_MS) return null;
    }
    return studying;
  }, []);

  // 页面上有会丢的东西（练习页填了的答案、没存上的作答、正在收尾、小结页）：不管在不在前台、是不是刚回来都算在学
  const protectedStudy = useCallback(() => {
    const studying = studyingRef.current;
    return studying && studying.owner !== null && studying.keepWhenHidden?.() ? studying : null;
  }, []);

  // 把取回的服务器位置并进这个身份的学习位置：与「当前」会话比较，请求较慢时用户可能已经开始了新的学习
  // fromFetch：这是刚取回来的（false 是早先暂存、现在才拿出来比较的那份）
  const applyServerState = useCallback((uid: string, serverState: ServerLearningState, retried: boolean, fromFetch = true) => {
    const serverTime = serverState.lastUpdated ? new Date(serverState.lastUpdated).getTime() : 0;
    // 下面这些不看 prev，在更新函数外先定下来（同网页）
    // 第一次取到的照旧按时间比较，只有页面上有会丢的东西（填了的答案、没存上的作答、正在收尾、小结页）时也先存着
    let studying = retried ? studyingNow() : protectedStudy();
    // App 切走以后另一台设备上才有的记录：人已经去了那台设备，不再替这一页留着（有会丢的东西除外）。
    // 不然这一页随后补记的步骤按补记那一刻算时间，会盖过那台设备更晚的进度
    const hiddenAt = AppState.currentState === 'background' ? hiddenAtRef.current : null;
    if (studying && !studying.keepWhenHidden?.() && hiddenAt !== null && serverTime > hiddenAt) studying = null;
    // 回来以后等的就是这一次取到的：用过就结束（之后到的按平常算）。回来那一刻拿出来比较的暂存旧位置不算：
    // 它关了窗口的话，随后重取到的另一台设备的新位置就被当成「正在学」而存起来，不采用（同网页）
    if (fromFetch) resumedUntilRef.current = 0;
    setSession(prev => {
      const localTime = prev.lastUpdated ? new Date(prev.lastUpdated).getTime() : 0;
      if (serverTime <= localTime) return prev;
      // 重试才取到、服务器上是另一个词，而用户此刻正在本机的学习页、练习页上学着别的词：不换词，先存着。这期间各页
      // 不记学习位置，本地的时间停在旧值，服务器那份看着新，可用户正在学（可能正在练习、有作答还没存上），
      // 换掉会打断它；本机接下来记的位置会传上去，以此刻在学的为准。只是停在首页、看板，学习页还没显示出词，
      // 或 App 切到了后台的，照常按时间合并。第一次请求晚到的也照旧按时间比较（同网页）
      // 同一个词、服务器记的是另一步，也一样：采用了就会把页面带到那一步（见 useFollowServerMove），打断正在学的这一步
      const otherStep = Boolean(serverState.module) && serverState.module !== prev.module;
      if (studying && serverState.wordId && (serverState.wordId !== studying.wordId || otherStep)) {
        pendingServerRef.current = { userId: uid, state: serverState };
        return prev;
      }
      const wordId = serverState.wordId ?? prev.wordId;
      const sameWord = wordId === prev.wordId;
      const merged: LearningSessionState = {
        ...prev,
        wordId,
        // 词形跟着词走：服务器换了词又没带词形时不能沿用本地那个词的，不然词和词形对不上还会被传上去
        word: serverState.word ?? (sameWord ? prev.word : null),
        // 步骤也跟着词走：服务器换了词又没带步骤（那边在看板选了新词、停在自评页），不能沿用本地那个词的步骤，
        // 不然这边停在旧词的练习页就直接练起新词、跳过自评（见 useFollowServerMove 的 selfCheck，同网页）
        module: serverState.module ?? (sameWord ? prev.module : null),
        vksLevel: serverState.vksLevel ?? (sameWord ? prev.vksLevel : null),
        recommendationId: serverState.recommendationId ?? null,
        // 入口步骤（这一轮从哪一步开始）也跟着词走：换了词不能沿用上一个词的
        entryModule: sameWord ? prev.entryModule : null,
        reviewMode: sameWord ? prev.reviewMode : null,
        lastUpdated: serverState.lastUpdated ?? prev.lastUpdated,
      };
      persistSessionToStorage(uid, merged);
      if (merged.wordId !== prev.wordId || merged.module !== prev.module) {
        guardIdRef.current += 1;
        const guardId = guardIdRef.current;
        const selfCheck = !sameWord && !merged.module && merged.wordId != null;
        serverMergedRef.current = { state: merged, guardId, selfCheck };
        // 要跟去自评页时，守卫里的目标步骤记成 entrance（学习位置本身仍是没有步骤）：各步骤页据此知道自己正被带走，
        // 不给新词取题、建计时会话，字页不做单字词跳转（见 useFollowingAway）
        followGuardRef.current = {
          id: guardId, wordId: merged.wordId ?? null, module: merged.module ?? (selfCheck ? 'entrance' : null),
          until: Date.now() + FOLLOW_GUARD_MS,
        };
      }
      return merged;
    });
  }, [studyingNow, protectedStudy]);

  useEffect(() => {
    userIdRef.current = userId;
    if (saveTimerRef.current) {
      clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    pendingSaveRef.current = null;
  }, [userId]);

  // 身份确定或切换后：立刻清空旧用户内存态再读本地，再从服务器取回（较新的覆盖本地），3 秒超时兜底。
  useEffect(() => {
    if (!userId) {
      setSession(DEFAULT_SESSION);
      setHydratedFor(null);
      setRestoredFor(null);
      setServerStateFor(null);
      return;
    }
    let cancelled = false;
    setSession(DEFAULT_SESSION);
    // 上一个身份（或这个身份上一轮）的「读完、恢复完、取到了」都不算数：身份往返（访客 → 账号 → 访客）时
    // 它们可能还停在这个身份上，这一轮的服务器位置还没取回，各页就当作取到了开始写
    setHydratedFor(null);
    setRestoredFor(null);
    setServerStateFor(null);
    studyingRef.current = null;
    pendingServerRef.current = null;
    serverMergedRef.current = null;
    followGuardRef.current = null;
    resumedUntilRef.current = 0;
    deferredSyncRef.current = false;
    if (guardTimerRef.current) {
      clearTimeout(guardTimerRef.current);
      guardTimerRef.current = null;
    }
    if (releaseTimerRef.current) {
      clearTimeout(releaseTimerRef.current);
      releaseTimerRef.current = null;
    }
    // 这一轮作废（换了身份、卸载）以后，在途的请求回来、定时器到点都不能再改状态。只核对身份拦不住：
    // 身份往返时 userIdRef 又等于这个身份，上一轮的回调会把这一轮还没取到的状态提前标成取到、恢复完
    let finished = false;
    const finishRestore = () => {
      if (cancelled || finished || userIdRef.current !== userId) return;
      finished = true;
      setRestoredFor(userId);
    };
    let restoreTimer: ReturnType<typeof setTimeout> | null = null;

    // 没取到（断网、后端出错）就隔一阵再取，越往后隔得越久，App 回到前台时立刻再取。各页要等服务器位置
    // 取到了才写学习位置，不重试的话，打开时断一下网，这次运行就再也不记学到了哪一步
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    let failures = 0;
    let loading = false;
    let loaded = false;
    // 请求在途时又该取了（回到前台）：等它结束，失败的话马上再取一次，不等退避
    let again = false;
    // 本地那份读完才取：先取回的服务器位置合并在空状态上，随后又被读出的本地那份整个盖掉
    let localRead = false;
    // 取到过以后，离开超过宽限时间又回来而再取的（见 resync）
    let resyncing = false;
    // 这一次回前台已经发过请求了（切到后台时复位）：同一次回前台的另一个触发（iOS 先 inactive 再 active、两个监听
    // 各触发一次）不再发，也不算「又该取了」。那个请求很快就失败了也一样：已经排好了退避重试，不重复发、退避不跳级
    let returnFetched = false;
    // 离开一阵回来时，在途的是离开前发出的请求：它取到的可能是离开期间的旧位置，成功了也要再取一次（见 resync）
    let refetchAfter = false;
    // 回前台时有请求在途（离开前发出的），这次回来就等它：它结束后马上再取的那一次算这次回来发的（切到后台时复位）
    let returnWaiting = false;

    const load = async (fromReturn = false) => {
      if (!localRead || loaded || cancelled) return;
      if (fromReturn && returnFetched) return;
      if (loading) {
        again = true;
        if (fromReturn) returnWaiting = true;
        return;
      }
      loading = true;
      if (fromReturn) returnFetched = true;
      let retryNow = false;
      let refetch = false;
      // 失败过以后重取到的、离开一阵回来再取的：这时可能已经过了好一阵，用户在本机学着本地的那个词
      const retried = failures > 0 || resyncing;
      if (retryTimer) {
        clearTimeout(retryTimer);
        retryTimer = null;
      }
      try {
        const serverState = await fetchLearningState(userId);
        if (cancelled || userIdRef.current !== userId) return;
        // 离开前发出、回来以后才到的：是离开期间的旧快照，不用，接着再取一次（同网页）。用了的话可能先把页面带走，
        // 随后取到的新位置反而跟不过去；还没取到过的，也不能凭它就当作取到了（见下）
        const stale = refetchAfter;
        refetchAfter = false;
        loaded = !stale;
        resyncing = stale;
        refetch = stale;
        again = false;
        // 退避从头算：之后离开一阵回来再取失败时，等 5 秒而不是接着上次的 40、60 秒
        failures = 0;
        // 各页要等取到了才记学习位置：旧的这份不算，提前放开的话，页面按「现在」记下本机这一步，随后重取到的
        // 另一台设备的位置反而显得旧、被丢掉
        if (stale) return;
        // 先前暂存的服务器位置作废：服务器上的位置只往前走，刚取到的不会比它旧（这一份是否暂存，下面重新判断）
        if (pendingServerRef.current?.userId === userId) pendingServerRef.current = null;
        setServerStateFor(userId);
        if (!serverState || (!serverState.wordId && !serverState.module)) return;
        // App 在后台已经超过宽限时间（退避重试取到的）：回来时一定会重取（见切前后台的处理），这一份先存着、不并进来。
        // 并进来会在后台就把页面带走（例如带去看板），回来以后重取到的最新位置反而跟不过去（跟随只从学习步骤页发生；
        // 同宽限定时器、同网页）。重取到了以新的为准；没取到就留着，离开学习页时照旧再比较。这期间这一页自动补记的
        // 步骤只记本机（见 updateSession）。页面上有会丢的东西的照旧（下面也是先存着、不跳）；停在首页、看板这类不在学
        // 的页面上的也照旧并进来（这些页面不跟着跳，见 useFollowServerMove）
        const hiddenAt = AppState.currentState === 'background' ? hiddenAtRef.current : null;
        if (hiddenAt !== null && Date.now() - hiddenAt > HIDDEN_GRACE_MS && notStudyingPagesRef.current === 0 && !protectedStudy()) {
          pendingServerRef.current = { userId, state: serverState, away: true };
          return;
        }
        applyServerState(userId, serverState, retried);
      } catch (error) {
        if (cancelled) return;
        // 失败了：下面马上再取或按退避再取，取到的都是回来以后的
        refetchAfter = false;
        console.warn('Failed to fetch learning state from server:', error);
        failures += 1;
        if (again) {
          again = false;
          retryNow = true;
        } else {
          retryTimer = setTimeout(() => void load(), Math.min(60_000, 5_000 * 2 ** (failures - 1)));
        }
      } finally {
        loading = false;
        if (restoreTimer) clearTimeout(restoreTimer);
        finishRestore();
        // 马上再取的：这次回来等的就是它的话，算这次回来发的（同一次回来的另一个触发不再发）
        const asReturn = returnWaiting;
        returnWaiting = false;
        if (retryNow || refetch) void load(asReturn);
      }
    };

    const appState = AppState.addEventListener('change', next => {
      if (next === 'active') void load(true);
      // 又离开了：下一次回前台是另一回事
      else if (next === 'background') {
        returnFetched = false;
        returnWaiting = false;
      }
    });
    // 已经取到过的，离开超过宽限时间再回来也再取一次：离开的这段时间里另一台设备可能学了别的。按重取处理：
    // 页面上有会丢的东西就先存着，其余按时间比较（同网页）。只取一次，取到就停；失败了照常退避重试
    const resync = () => {
      if (cancelled || !localRead) return;
      // 在途的是离开前发出的（这次回来还没发过）：它结束后再取一次
      if (loading && !returnFetched) refetchAfter = true;
      if (loaded) {
        loaded = false;
        resyncing = true;
      }
      void load(true);
    };
    resyncRef.current = resync;
    (async () => {
      const localSession = await loadSessionFromStorage(userId);
      if (cancelled || userIdRef.current !== userId) return;
      setSession(localSession);
      setHydratedFor(userId);
      localRead = true;
      restoreTimer = setTimeout(finishRestore, 3000);
      await load();
    })();
    return () => {
      cancelled = true;
      if (restoreTimer) clearTimeout(restoreTimer);
      if (retryTimer) clearTimeout(retryTimer);
      appState.remove();
      if (resyncRef.current === resync) resyncRef.current = null;
    };
  }, [userId, applyServerState, protectedStudy]);

  const syncToBackend = useCallback((state: LearningSessionState) => {
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    saveTimerRef.current = null;
    const uid = userIdRef.current;
    if (!uid) return;
    // 这个位置记下的时刻和顺序号：真正发出时告诉服务器它是多久以前、第几次记下的。排在慢请求后面、或挂起后才发出的，
    // 服务器上已经有另一台设备更晚记下的位置就不写，免得旧位置盖掉新进度（同网页）
    const recordedAt = Date.now();
    saveSeqRef.current += 1;
    const origin = { recordedAt, clientId: clientIdRef.current, seq: saveSeqRef.current };
    const send = () => {
      // 已经发过，或被之后的保存取代了
      if (pendingSaveRef.current !== send) return;
      pendingSaveRef.current = null;
      if (saveTimerRef.current) {
        clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
      saveChainRef.current = saveChainRef.current.then(() =>
        saveLearningState(uid, {
          wordId: state.wordId,
          word: state.word,
          module: state.module,
          vksLevel: state.vksLevel,
          recommendationId: state.recommendationId ?? null,
        }, origin)
      ).catch(error => console.warn('Failed to save learning state to server:', error));
    };
    pendingSaveRef.current = send;
    // App 不在前台就不等：iOS 很快挂起 JS，定时器要等回来才跑。那时才发的这份旧位置会盖掉这期间另一台设备记下的新位置
    if (AppState.currentState !== 'active') {
      send();
      return;
    }
    saveTimerRef.current = setTimeout(send, 1000);
  }, []);

  const updateSession = useCallback((partial: Partial<LearningSessionState>) => {
    setSession(prev => {
      // 刚并进来的服务器位置换了词或步骤、步骤页还没跟过去：还挂着的这一页按自己的步骤记，会把另一台设备上的进度
      // 退回去（服务器位置和「已取到」同一次渲染到达时，步骤页的 effect 比发出 serverMove 的 effect 先跑），不记（同网页）
      const guard = followGuardRef.current;
      if (
        guard && Date.now() < guard.until && partial.lastUpdated === undefined &&
        (prev.wordId ?? null) === guard.wordId && partial.module !== undefined && partial.module !== guard.module &&
        (partial.wordId === undefined || partial.wordId === guard.wordId)
      ) {
        return prev;
      }
      const timestamp = partial.lastUpdated ?? new Date().toISOString();
      const defined = Object.fromEntries(
        Object.entries(partial).filter(([, value]) => value !== undefined)
      ) as Partial<LearningSessionState>;
      // VKS / 推荐都是针对「某个词」的：换词却没给新值时不沿用上一个词的。
      if (defined.wordId !== undefined && defined.wordId !== prev.wordId && defined.vksLevel === undefined) {
        defined.vksLevel = null;
      }
      if (defined.wordId !== undefined && defined.wordId !== prev.wordId && defined.recommendationId === undefined) {
        defined.recommendationId = null;
      }
      const unchanged = partial.lastUpdated === undefined && Object.entries(defined).every(
        ([key, value]) => JSON.stringify(value) === JSON.stringify(prev[key as keyof LearningSessionState] ?? null)
      );
      if (unchanged) return prev;
      // 只改本机字段（复习模式、今天复习过的词）：不是学习位置的变化，不刷新时间、不上传。
      // 刷新了的话，本机的旧位置会被当成比服务器新，另一台设备上的新进度随后到了也被丢掉，还会被这份旧位置覆盖
      // 按实际变了的字段判断：一起传进来但没变的（例如词页修入口步骤时带着的同一个 module）不算（同网页）
      const changedKeys = Object.keys(defined).filter(
        key => JSON.stringify(defined[key as keyof LearningSessionState]) !== JSON.stringify(prev[key as keyof LearningSessionState] ?? null)
      );
      const localOnly = partial.lastUpdated === undefined && changedKeys.every(key => LOCAL_ONLY_KEYS.has(key));
      // App 在后台，而暂存着另一台设备在切走以后才记下的位置（这一页有会丢的东西，没换过去）：这一页自动补记的步骤
      // 只记在本机，不刷新时间、不上传。回到前台（人回来了）再补传；没回来就以那台设备的为准（同网页）
      const pending = pendingServerRef.current;
      const hiddenAt = AppState.currentState === 'background' ? hiddenAtRef.current : null;
      const pendingTime = pending?.state.lastUpdated ? new Date(pending.state.lastUpdated).getTime() : 0;
      // 在后台超过宽限时间时取到、先存着的那份（见取位置的 effect）比本机这份新：也一样。它可能是切走以前记下的（例如
      // 一直没取到、切走以后才第一次取到，这一页这时才补记自己的步骤），按「现在」上传就会把它盖掉（同网页）
      const prevTime = prev.lastUpdated ? new Date(prev.lastUpdated).getTime() : 0;
      const deferred = !localOnly && partial.lastUpdated === undefined && hiddenAt !== null &&
        pending !== null && pending.userId === userIdRef.current &&
        (pendingTime > hiddenAt || (pending.away === true && pendingTime > prevTime));
      const next: LearningSessionState = { ...prev, ...defined, lastUpdated: localOnly || deferred ? prev.lastUpdated : timestamp };
      if (userIdRef.current) {
        persistSessionToStorage(userIdRef.current, next);
        if (deferred) deferredSyncRef.current = true;
        else if (!localOnly) syncToBackend(next);
      }
      return next;
    });
  }, [syncToBackend]);

  const clearSession = useCallback(() => {
    // 暂存的服务器位置也不要了：不然交接期一到，又把清掉的位置补回来
    pendingServerRef.current = null;
    setSession(DEFAULT_SESSION);
    persistSessionToStorage(userId, DEFAULT_SESSION);
    saveChainRef.current = saveChainRef.current.then(() =>
      saveLearningState(userId, {
        wordId: null,
        word: null,
        module: null,
        vksLevel: null,
        recommendationId: null,
      })
    ).catch(() => {});
  }, [userId]);

  useEffect(() => {
    return () => {
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
      pendingSaveRef.current = null;
      if (releaseTimerRef.current) clearTimeout(releaseTimerRef.current);
      if (guardTimerRef.current) clearTimeout(guardTimerRef.current);
    };
  }, []);

  // 暂存的服务器位置：此刻没人在学（离开了学习页，或切到后台超过宽限时间）就按时间比较一次
  const tryApplyPending = useCallback(() => {
    const pending = pendingServerRef.current;
    if (!pending || studyingNow()) return;
    pendingServerRef.current = null;
    if (pending.userId === userIdRef.current) applyServerState(pending.userId, pending.state, true, false);
  }, [studyingNow, applyServerState]);

  // 交接时间提前结束：已经确定离开了学习页（回到了首页、看板等）
  const finishHandover = useCallback(() => {
    if (studyingRef.current?.owner !== null) return;
    if (releaseTimerRef.current) {
      clearTimeout(releaseTimerRef.current);
      releaseTimerRef.current = null;
    }
    studyingRef.current = null;
    tryApplyPending();
  }, [tryApplyPending]);

  const enterNotStudyingPage = useCallback(() => {
    notStudyingPagesRef.current += 1;
    // 没有交接中的学习页（例如从自评页过来）：在后台时先存着、回来又没重取到的那份，这时拿出来比较（见取位置的 effect）
    if (!studyingRef.current) tryApplyPending();
    else finishHandover();
    return () => {
      notStudyingPagesRef.current = Math.max(0, notStudyingPagesRef.current - 1);
    };
  }, [finishHandover, tryApplyPending]);

  // 用户在页面上动了（触摸）：在接着学，回来的窗口结束，迟到的服务器位置不再把人带走（同网页的点击、按键）
  const noteUserActivity = useCallback(() => {
    resumedUntilRef.current = 0;
  }, []);

  // 把后台时只记在本机的位置按此刻补传
  const flushDeferred = useCallback(() => {
    setSession(prev => {
      const next = { ...prev, lastUpdated: new Date().toISOString() };
      if (userIdRef.current) {
        persistSessionToStorage(userIdRef.current, next);
        syncToBackend(next);
      }
      return next;
    });
  }, [syncToBackend]);

  // 记下 App 切到后台的时刻；在后台待过宽限时间还没回来，再看暂存的服务器位置
  useEffect(() => {
    // 只有进了后台才算离开；inactive（下拉通知中心、系统弹窗、来电界面）用户还在这一页上
    if (AppState.currentState === 'background') hiddenAtRef.current = Date.now();
    const sub = AppState.addEventListener('change', next => {
      if (graceTimerRef.current) {
        clearTimeout(graceTimerRef.current);
        graceTimerRef.current = null;
      }
      // 切走（iOS 先 inactive 再 background）：防抖中的保存立刻发出，不等回来（见 syncToBackend）
      if (next !== 'active') pendingSaveRef.current?.();
      if (next !== 'background') {
        const hiddenAt = hiddenAtRef.current;
        hiddenAtRef.current = null;
        // 在后台待过了宽限时间：iOS 上后台的定时器可能根本没跑，回来这一刻补做到期的检查
        if (hiddenAt !== null && Date.now() - hiddenAt > HIDDEN_GRACE_MS) {
          // 页面上有会丢的东西就不开这个窗口：回来以后交完这道题，迟到的位置也不该把练习换掉
          if (!studyingRef.current?.keepWhenHidden?.()) resumedUntilRef.current = Date.now() + RESUME_SYNC_MS;
          // 离开得久，另一台设备可能接着学了：重取一次。后台只记在本机的步骤也不再按「现在」补传：和没有这种步骤的
          // 受保护页面一样不刷时间，留着它原来的时间和重取到的那份比（离开不满宽限时间的才按「人回来接着用」补传）。
          // 暂存的服务器位置是离开前取到的，这时先不拿出来：它可能先把页面带走，随后重取到的最新位置反而跟不过去。
          // 重取到了就以新的为准（见取位置的 effect）；没取到就留着，离开学习页时照旧再比较（同网页）
          if (resyncRef.current) {
            deferredSyncRef.current = false;
            resyncRef.current();
          } else {
            tryApplyPending();
          }
        }
        // 后台时只记在本机的步骤：人回来了、暂存的那份也没换过来（这一页还在用），以这台设备此刻为准补传
        if (deferredSyncRef.current) {
          deferredSyncRef.current = false;
          if (pendingServerRef.current) flushDeferred();
        }
        return;
      }
      // 又切走了：上一次回来的窗口作废，这一次按宽限时间算
      resumedUntilRef.current = 0;
      if (hiddenAtRef.current === null) hiddenAtRef.current = Date.now();
      graceTimerRef.current = setTimeout(() => {
        graceTimerRef.current = null;
        // 回来时会重取（见上）：暂存的那份是离开前取到的，这时拿出来可能先把页面带走，回来以后取到的最新位置反而
        // 跟不过去。留给回来以后的重取决定（同网页）
        if (!resyncRef.current) tryApplyPending();
      }, HIDDEN_GRACE_MS + 100);
    });
    return () => {
      sub.remove();
      if (graceTimerRef.current) clearTimeout(graceTimerRef.current);
    };
  }, [tryApplyPending, flushDeferred]);

  const markStudying = useCallback((owner: object, wordId: number | null, keepWhenHidden?: () => boolean) => {
    if (wordId !== null) {
      if (releaseTimerRef.current) {
        clearTimeout(releaseTimerRef.current);
        releaseTimerRef.current = null;
      }
      studyingRef.current = { owner, wordId, keepWhenHidden, until: 0 };
      return;
    }
    if (!studyingRef.current || studyingRef.current.owner !== owner) return;
    // 撤销：留一段交接时间，同一学习流程里换页时新页取到数据前不留空档。到时没有页面接手，就算离开了学习页，
    // 再看暂存的服务器位置（同网页）
    studyingRef.current = { ...studyingRef.current, owner: null, keepWhenHidden: undefined, until: Date.now() + STUDY_HANDOVER_MS };
    if (releaseTimerRef.current) clearTimeout(releaseTimerRef.current);
    // 已经在首页、看板这类页面上了（新页先挂上、旧页后卸载，转场动画时常见）：不用等交接
    if (notStudyingPagesRef.current > 0) {
      releaseTimerRef.current = null;
      finishHandover();
      return;
    }
    releaseTimerRef.current = setTimeout(() => {
      releaseTimerRef.current = null;
      if (studyingRef.current?.owner !== null) return;
      studyingRef.current = null;
      tryApplyPending();
    }, STUDY_HANDOVER_MS);
  }, [tryApplyPending, finishHandover]);

  // 这次渲染的会话来自刚并进来的服务器位置（之后没被别的写入盖过）：通知学习步骤页跟过去
  useEffect(() => {
    const pendingMove = serverMergedRef.current;
    if (!pendingMove) return;
    serverMergedRef.current = null;
    const merged = pendingMove.state;
    const releaseGuard = () => {
      if (followGuardRef.current?.id !== pendingMove.guardId) return;
      followGuardRef.current = null;
      setFollowEpoch(epoch => epoch + 1);
    };
    if (merged.wordId !== session.wordId || merged.module !== session.module || merged.lastUpdated !== session.lastUpdated) {
      releaseGuard();
      return;
    }
    setServerMove(prev => ({
      seq: (prev?.seq ?? 0) + 1, module: session.module ?? null, guardId: pendingMove.guardId,
      wordId: session.wordId ?? null, selfCheck: pendingMove.selfCheck,
    }));
    // 跟随组件没处理到：守卫到点也解除，并让各页重新看（建计时会话、单字词分流）（同网页）
    const guard = followGuardRef.current;
    if (guard?.id === pendingMove.guardId) {
      if (guardTimerRef.current) clearTimeout(guardTimerRef.current);
      guardTimerRef.current = setTimeout(() => {
        guardTimerRef.current = null;
        releaseGuard();
      }, Math.max(0, guard.until - Date.now()) + 50);
    }
  }, [session]);

  const settleServerMove = useCallback((guardId: number) => {
    // 只解除这一次的：前一次跳转晚结束，不能把后一次的守卫也解了
    if (followGuardRef.current?.id !== guardId) return;
    followGuardRef.current = null;
    setFollowEpoch(epoch => epoch + 1);
  }, []);

  const followTarget = useCallback(() => {
    const guard = followGuardRef.current;
    return guard && Date.now() < guard.until ? { wordId: guard.wordId, module: guard.module } : null;
  }, []);

  const value = useMemo<LearningSessionContextValue>(() => ({
    // 身份刚切换、新身份的学习位置还没读出来的那几帧，session 里还是上一个身份的：交出默认会话，
    // 页面不会拿旧账号的词去取题、显示（网页版 LearningSessionContext 同样处理）
    session: hydrated ? session : DEFAULT_SESSION,
    hydrated,
    restored,
    serverStateLoaded,
    updateSession,
    clearSession,
    markStudying,
    enterNotStudyingPage,
    serverMove,
    settleServerMove,
    followTarget,
    followEpoch,
    noteUserActivity,
  }), [session, hydrated, restored, serverStateLoaded, updateSession, clearSession, markStudying, enterNotStudyingPage, serverMove, settleServerMove, followTarget, followEpoch, noteUserActivity]);

  return (
    <LearningSessionContext.Provider value={value}>
      {children}
    </LearningSessionContext.Provider>
  );
};

/** 今天已复习过的词；记录不是今天的就视为空 */
export const reviewedToday = (session: LearningSessionState): number[] =>
  session.reviewDate === todayReviewKey() ? session.reviewedWordIds ?? [] : [];

export { todayReviewKey };

/** 学完一个词之后去哪：复习模式回到复习列表，否则去学习看板 */
export const afterWordRoute = (session: LearningSessionState) =>
  session.reviewMode ? '/today-review' : '/learning-dashboard';

const NOOP = () => {};

/**
 * 共用按钮（Continue、Check、发音）按下时调用：用户动了，回前台的窗口结束。读屏器的点击直接触发 onPress，
 * 不经过根布局的 onTouchStart，要靠这里。不在 Provider 里（单独渲染的组件、测试）时什么也不做
 */
export const useNoteUserActivity = () => useContext(LearningSessionContext)?.noteUserActivity ?? NOOP;

export const useLearningSession = () => {
  const context = useContext(LearningSessionContext);
  if (!context) {
    throw new Error('useLearningSession must be used within LearningSessionProvider');
  }
  return context;
};

/**
 * 学习页、练习页登记「用户正在这一页学这个词」：词（或题）已经显示出来、App 在前台时才算。离开页面、换词时撤销（同网页）
 */
export const useStudyingMark = (wordId: number | null, keepWhenHidden?: () => boolean) => {
  const { markStudying } = useLearningSession();
  const ownerRef = useRef({});
  // 用最新的回调，不因为每次渲染换了函数就重新登记
  const keepRef = useRef(keepWhenHidden);
  keepRef.current = keepWhenHidden;
  useEffect(() => {
    const owner = ownerRef.current;
    if (wordId === null) {
      markStudying(owner, null);
      return;
    }
    const keep = () => Boolean(keepRef.current?.());
    // 进了后台不登记；inactive（下拉通知中心、系统弹窗）用户还在这一页上
    const mark = () => {
      if (AppState.currentState !== 'background') markStudying(owner, wordId, keep);
    };
    mark();
    const sub = AppState.addEventListener('change', next => {
      if (next !== 'background') mark();
    });
    return () => {
      sub.remove();
      markStudying(owner, null);
    };
  }, [wordId, markStudying]);
};

/**
 * 首页、看板、复习列表这类「不在学」的页面：挂上时，刚离开的学习页不用再等交接时间，暂存的服务器位置马上按时间比较（同网页）
 */
export const useNotStudyingPage = () => {
  const { enterNotStudyingPage } = useLearningSession();
  useEffect(() => enterNotStudyingPage(), [enterNotStudyingPage]);
};

const STEP_MODULES = new Set(['character', 'word', 'collocation', 'sentence', 'exercise']);

/**
 * 这一页（某个词的某一步）正在被带去另一步：服务器位置刚并进来、跟随组件还没跳过去。这期间这一页不建计时会话
 * （跳走时会多出一条极短、按完成结束的会话），字页也不做单字词跳转（会和跟随的跳转抢）。不在 Provider 里时为 false（同网页）
 */
export const useFollowingAway = (wordId: number | null | undefined, module: string) => {
  const context = useContext(LearningSessionContext);
  if (!context || !STEP_MODULES.has(module) || wordId == null) return false;
  const target = context.followTarget();
  return Boolean(target && target.wordId === wordId && target.module && target.module !== module);
};

/**
 * 根布局里包住所有页面：触摸事件会冒泡到这里，用户在页面上一动，回来的窗口就结束（见 noteUserActivity）
 */
export const UserActivityView = ({ children }: { children: React.ReactNode }) => {
  const { noteUserActivity } = useLearningSession();
  return (
    <View style={{ flex: 1 }} onTouchStart={noteUserActivity}>
      {children}
    </View>
  );
};
