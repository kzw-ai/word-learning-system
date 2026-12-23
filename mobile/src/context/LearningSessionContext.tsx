// 源文件：src/context/LearningSessionContext.tsx（网页版）。RN 版：localStorage → AsyncStorage。
import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { AppState, View } from 'react-native';
import { useLearningContext } from './LearningContext';
import { fetchLearningState, httpStatus, isPermanentHttpError, saveLearningState } from '@/lib/apiClient';
import { withTimeout } from '@/lib/withTimeout';
import type { SaveLearningStateResult } from '@/lib/apiClient';
import { getActiveAuthUserId, getAuthEpoch, getAuthStateSnapshot, isAuthTransitioning, subscribeAuthState } from '@/lib/authHeaders';
import {
  clearLocalPosition, dropUnsynced, keepUnsynced, loadUnsynced, readLocalSession, setUnsyncedActionAt, UNSYNCED_MAX_AGE_MS,
  writeLocalSession,
} from '@/lib/learningPositionStore';
import type { PositionFields, StoredSave } from '@/lib/learningPositionStore';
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
  /** 本机位置依据的服务器版本号（并进来、自己写入时记下），只存本地。保存时带上，服务器据此判先后（同网页） */
  version?: number | null;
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
  version: null,
};

const LearningSessionContext = createContext<LearningSessionContextValue | undefined>(undefined);

/** 清理某个用户在本机的学习位置（镜像和还没传上的保存；注册并库、退出或永久删号时调用） */
export const clearLocalSession = async (userId: string | null | undefined) => {
  if (!userId) return;
  await clearLocalPosition(userId);
};

const loadSessionFromStorage = async (userId: string): Promise<LearningSessionState> => {
  try {
    const raw = await readLocalSession(userId);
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
        version: Number.isSafeInteger(parsed.version) ? parsed.version : null,
      };
    }
  } catch (error) {
    console.warn('Failed to parse learning session from storage', error);
  }
  return DEFAULT_SESSION;
};

// 这个身份已经不是当前身份（退出、换号）或正在切换时不写：那边可能刚清掉它（见 learningPositionStore）
const persistSessionToStorage = (userId: string, session: LearningSessionState) => {
  writeLocalSession(userId, JSON.stringify(session)).catch(error => console.warn('Failed to persist learning session', error));
};

/** 只存本机、不同步到服务器的字段（服务器的学习位置没有它们） */
const LOCAL_ONLY_KEYS = new Set<string>(['reviewMode', 'reviewedWordIds', 'reviewDate', 'entryModule', 'version']);

/** 服务器返回的学习位置 */
type ServerLearningState = Awaited<ReturnType<typeof fetchLearningState>>['state'];

/**
 * 取到的服务器位置按什么情形合并：true 是重取（看「正在学」）；'late' 是第一次读取过了 3 秒兜底才到（各页已经按本机位置
 * 开始了，同样看「正在学」，但本机根本没有学习位置时，页面练的是兜底的默认词，只有页面上有会丢的东西才留着）；false 是
 * 第一次就按时取到（只看页面上有没有会丢的东西；同网页）
 */
type Retried = boolean | 'late';
const strongerRetried = (a: Retried, b: Retried): Retried => (a === true || b === true ? true : a === 'late' || b === 'late' ? 'late' : false);

const timeOf = (value?: string | null) => (value ? new Date(value).getTime() || 0 : 0);

/** 能不能替这个身份写本机、往服务器发：它就是当前生效的身份、也不在切换中 */
const isIdentityCurrent = (userId: string) => !isAuthTransitioning() && getActiveAuthUserId() === userId;

/**
 * 一次还没得到服务器确认的保存（同网页）。它是一次固定不变的操作：重传原样再发（来源、顺序号、记下时依据的版本号、
 * 操作时刻都不改），谁先谁后由服务器判
 */
interface PendingSave extends StoredSave {
  uid: string;
  /** 这个身份的第几轮（换身份、身份往返都会开新的一轮）：上一轮的保存不在这一轮发、结果也不在这一轮用 */
  round: number;
  /** 这一轮当过这次打开最新的那次（这次记下的，或打开时认领的上次那次）：它写入了而本机已经记下了之后的一步时，
   * 本机依据的版本也推进到它（见 pushSaves；同网页）。只在内存里，不存进本机 */
  wasOwn?: boolean;
}

/**
 * 服务器判定它比这次打开最新的那次保存晚（那次没写入）。记下那次保存时本机位置的时间：本机位置之后又变了（记了新的一步、
 * 并进了别的位置），这个判定就不再适用（同网页）
 */
interface ConfirmedNewer { localUpdated: string | null }

/** 两份学习位置的同步字段是否完全一样 */
const samePosition = (a: PositionFields, b: PositionFields) =>
  (a.wordId ?? null) === (b.wordId ?? null) && (a.word ?? null) === (b.word ?? null) &&
  (a.module ?? null) === (b.module ?? null) && (a.vksLevel ?? null) === (b.vksLevel ?? null) &&
  (a.recommendationId ?? null) === (b.recommendationId ?? null);

const forgetPendingSave = (save: PendingSave) => {
  dropUnsynced(save.uid, save.origin.clientId, save.origin.seq).catch(() => undefined);
};

/** 服务器认的操作时刻最多比它推算的记下时刻晚这么多（app_phase.LEARNING_STATE_CLOCK_AHEAD；同网页） */
const SERVER_CLOCK_AHEAD_MS = 30_000;
/** 打开时读本机存着的位置、待传保存最多等这么久：存储卡住不回来时不能一直不算读完（读不出的待传保存回前台再读） */
const LOCAL_READ_TIMEOUT_MS = 5_000;
/** 打开时没读出待传保存（存储出错）：最多这么久里取到的服务器位置先存着、隔一阵再读（本机位置可能有没传上的更晚的一步） */
const UNREAD_HOLD_MS = 10_000;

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
  // 这一轮开始时顺序号到了几：这一轮记下的保存顺序号比它大。读本机存着的待传时只有这些已经在内存里；同一次运行里
  // 上一轮（身份往返之前）留下、没传上的仍要接着发（Provider 包在导航外面，登录退出不重建，来源不变）
  const roundSeqStartRef = useRef(0);
  const isThisRound = (save: { origin: { clientId: string; seq: number } }) =>
    save.origin.clientId === clientIdRef.current && save.origin.seq > roundSeqStartRef.current;
  // 清空学习位置的请求排在这条链上（保存见 pushSaves）
  const saveChainRef = useRef<Promise<void>>(Promise.resolve());
  // 这个身份的第几轮：换身份（含往返）时加一。上一轮的保存、请求结果、定时器都不能动这一轮的状态
  const roundRef = useRef(0);
  // 这一次打开 App 最新的一次保存，还没得到服务器确认（见 receiveServerState：它在途时取到的服务器位置先存着，等它的结果）
  const ownSaveRef = useRef<PendingSave | null>(null);
  // 自己的保存在途（或防抖中）时取到的服务器位置，取版本最新的一份；那次保存有结论再处理（见 releaseHeld）。
  // fromFetch：其中有取位置的结果（这时才算「已取到」，各页才开始记位置）
  // 正在切换身份（退出、登录、注册）时收到的也先存着，切换结束还是这个身份再处理（同网页）
  const heldRef = useRef<{
    userId: string; round: number; state: ServerLearningState; retried: Retried; fromFetch: boolean; confirmed: ConfirmedNewer | null;
  } | null>(null);
  // 打开时没读出本机存着的待传保存：回前台时再读（见 rereadUnsynced）
  // until 之前取到的服务器位置先存着（见 UNREAD_HOLD_MS）；local、edits 是打开时读出的本机位置和那时本机改过几次（读出来以后
  // 本机位置还停在那里，就照常认领和它对得上的那次）
  const unreadRef = useRef<{ userId: string; round: number; until: number; local: LearningSessionState; edits: number } | null>(null);
  const rereadingRef = useRef(false);
  // 补读、到点放出存着的服务器位置、还没估出时钟差时马上取一次位置（取位置的 effect 提供）
  const rereadRef = useRef<() => void>(() => undefined);
  const fetchNowRef = useRef<() => void>(() => undefined);
  // 本机时钟和服务器差多少（服务器 − 本机，毫秒），取往返最短那次的估计：记下一步时把本机时刻换成服务器时钟（actionAt）
  const clockRef = useRef<{ offset: number; rtt: number; at: number } | null>(null);
  // 收到过学习位置接口的响应、却没带服务器时刻（旧后端）：没有操作时刻的保存按本机时刻补上照常发（同网页）
  const clockSettledRef = useRef(false);
  // 本机位置改过几次（updateSession）：打开时读本机存着的位置期间用户已经选了词的，读出来的旧位置不再整个盖上去
  const localEditsRef = useRef(0);
  // 哪一轮已经恢复完（取到、失败或 3 秒兜底）；先存着的第一次读取放出来时据此决定按不按重取处理（见 releaseHeld）
  const restoreDoneRef = useRef<number | null>(null);
  // 结束这一轮的恢复（取位置的 effect 提供）：第一次读取先存着、等自己保存的结果时，放出来以后再算恢复完
  const finishRestoreRef = useRef<(() => void) | null>(null);
  // 打开时从本机存储读出的、之前几次打开 App 留下的没确认的保存，排在这一次自己的后面发
  const queueRef = useRef<PendingSave[]>([]);
  // 在途的那次保存：同时只发一个
  const sendingRef = useRef<PendingSave | null>(null);
  // 保存失败后的退避重传
  const syncRetryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const syncFailuresRef = useRef(0);
  // 发送入口自己（退避到点、上一个结束后接着发时调用；useCallback 里不能直接引用自己）
  const pushSavesRef = useRef<() => void>(() => undefined);
  const userIdRef = useRef(userId);
  // 用户此刻正在学的词（学习页、练习页显示出词或题以后登记，离开时撤销）。服务器位置重试才取到、又是另一个词时，
  // 只有正在学才保留本机的，免得打断；停在首页、看板时照常按时间合并。撤销后留一小段交接时间（owner 为 null、
  // until 为截止时刻），同一个词翻到下一步时新页取到数据前不留空档（同网页）
  const studyingRef = useRef<{ owner: object | null; wordId: number; keepWhenHidden?: () => boolean; until: number } | null>(null);
  // 因为用户正在学而暂不采用的服务器位置：离开学习页（交接时间过了没人接手）以后再按时间比较一次（同网页）
  // away：App 在后台超过宽限时间时取到、先存着的（见取位置的 effect；同网页）
  // confirmed：服务器判定它比这次打开最新的那次保存晚（拿出来比较时照样按这个判定，见 applyServerState）
  const pendingServerRef = useRef<{ userId: string; state: ServerLearningState; away?: boolean; confirmed?: ConfirmedNewer | null } | null>(null);
  const releaseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // App 从什么时候起不在前台（在前台时为 null）。切走不久的还算在学，见 HIDDEN_GRACE_MS
  const hiddenAtRef = useRef<number | null>(null);
  // 本机位置此刻依据的服务器版本号，和切走那一刻的：后台记下的步骤时刻算到切走那一刻，带的版本号也取那一刻的。
  // 切走以后才取到的更新版本是人离开以后另一台设备写的（哪怕位置看着一样），凭它按版本号直接写入会盖掉那台设备之后的操作
  const versionNowRef = useRef<number | null>(null);
  const hiddenVersionRef = useRef<number | null>(null);
  useEffect(() => {
    versionNowRef.current = Number.isSafeInteger(session.version) ? session.version as number : null;
  }, [session.version]);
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

  // 学习位置接口的响应带着服务器此刻的毫秒数：按发出、收到的中点估计本机时钟和服务器差多少。往返越短越准，留最短的那次；
  // 隔了 5 分钟以上的换新的（设备可能校过时；同网页）
  const noteServerTime = useCallback((sentAt: number, receivedAt: number, serverNow?: number) => {
    if (typeof serverNow !== 'number' || !Number.isFinite(serverNow)) {
      clockSettledRef.current = true;
      return;
    }
    // 请求期间本机时钟往回调过：往返时间不可信，按收到那一刻估一个（往返记成无穷大，之后任何一次正常的都会换掉它；同网页）
    if (receivedAt < sentAt) {
      if (!clockRef.current) clockRef.current = { offset: serverNow - receivedAt, rtt: Infinity, at: receivedAt };
      return;
    }
    const rtt = receivedAt - sentAt;
    const current = clockRef.current;
    if (current && rtt > current.rtt && Math.abs(receivedAt - current.at) < 5 * 60_000) return;
    clockRef.current = { offset: serverNow - (sentAt + receivedAt) / 2, rtt, at: receivedAt };
  }, []);

  // 本机时刻换成服务器时钟（还没估出时钟差就原样）
  const toServerTime = useCallback((localMs: number) => localMs + (clockRef.current?.offset ?? 0), []);

  // 把取回的服务器位置并进这个身份的学习位置：与「当前」会话比较，请求较慢时用户可能已经开始了新的学习
  // fromFetch：这是刚取回来的（false 是早先暂存、现在才拿出来比较的那份，或保存的响应带回来的）
  // confirmed：服务器判定它比这次打开最新的那次保存晚（那次没写入）：本机位置还停在那次保存上、又不知道依据哪一版时，
  // 也不拿本机的时间推翻它
  const applyServerState = useCallback((uid: string, serverState: ServerLearningState, retried: Retried, fromFetch = true,
                                        confirmed: ConfirmedNewer | null = null) => {
    const serverTime = timeOf(serverState.lastUpdated);
    const serverVersion = Number.isSafeInteger(serverState.version) ? serverState.version as number : null;
    // 服务器上没有位置。从来没写过的（版本号为 0、旧后端不带版本号）：不动本机的位置。本机还不知道依据哪一版的，记下这一版
    // （之后保存带上它，冲突带回的位置也能按版本号判）。写过又清空了的（注册并号后访客名下留的空位置，见后端
    // merge_guest_into_user）：位置已经交给了账号，照常按新旧比较，新的话本机也清空（下面 cleared；同网页）
    const cleared = !serverState.wordId && !serverState.module;
    if (cleared && !(serverVersion !== null && serverVersion > 0)) {
      if (serverVersion !== null) {
        setSession(prev => {
          if (Number.isSafeInteger(prev.version)) return prev;
          const known = { ...prev, version: serverVersion };
          persistSessionToStorage(uid, known);
          return known;
        });
      }
      return;
    }
    // 下面这些不看 prev，在更新函数外先定下来（同网页）
    // 第一次取到的照旧按时间比较，只有页面上有会丢的东西（填了的答案、没存上的作答、正在收尾、小结页）时也先存着
    let studying = retried ? studyingNow() : protectedStudy();
    // 第一次读取晚到、本机又没有学习位置时用这个（见 Retried）
    const protectedNow = retried === 'late' ? protectedStudy() : null;
    // App 切走以后另一台设备上才有的记录：人已经去了那台设备，不再替这一页留着（有会丢的东西除外）。
    // 不然这一页随后补记的步骤按补记那一刻算时间，会盖过那台设备更晚的进度。切走的时刻换成服务器时钟再比
    const hiddenAt = AppState.currentState === 'background' ? hiddenAtRef.current : null;
    if (studying && !studying.keepWhenHidden?.() && hiddenAt !== null && serverTime > toServerTime(hiddenAt)) studying = null;
    // 回来以后等的就是这一次取到的：用过就结束（之后到的按平常算）。回来那一刻拿出来比较的暂存旧位置不算：
    // 它关了窗口的话，随后重取到的另一台设备的新位置就被当成「正在学」而存起来，不采用（同网页）
    if (fromFetch) resumedUntilRef.current = 0;
    setSession(prev => {
      // 服务器那份新不新：本机位置知道依据哪一版的，按版本号（不比本机依据的那一版新就不用：旧快照、已经并过的、自己写入的）。
      // 版本号更新就采用，不比时间：本机记的时间和服务器的不在一把尺子上。旧记录不知道版本，照旧比时间（同网页）
      const localVersion = Number.isSafeInteger(prev.version) ? prev.version as number : null;
      const confirmedNewer = confirmed !== null && confirmed.localUpdated === (prev.lastUpdated ?? null);
      // 同一版也用服务器那份的唯一情形：服务器刚判定它比本机停着的这一步晚（同网页）
      const notNewer = serverVersion !== null && localVersion !== null
        ? serverVersion < localVersion || (serverVersion === localVersion && !confirmedNewer)
        : !confirmedNewer && serverTime <= timeOf(prev.lastUpdated);
      if (notNewer) {
        // 本机还不知道依据哪一版、服务器那份和本机完全是同一份位置（例如自己写入的那次，按时间比显得不新）：只记下版本号
        if (serverVersion !== null && localVersion === null && samePosition(serverState, prev)) {
          const known = { ...prev, version: serverVersion };
          persistSessionToStorage(uid, known);
          return known;
        }
        return prev;
      }
      // 服务器那份和本机完全是同一份位置（例如自己写入的那次）：只记下版本号，别的不动（同网页）
      if (samePosition(serverState, prev)) {
        if (serverVersion === null || serverVersion === localVersion) return prev;
        const known = { ...prev, version: serverVersion };
        persistSessionToStorage(uid, known);
        return known;
      }
      // 重试才取到、服务器上是另一个词，而用户此刻正在本机的学习页、练习页上学着别的词：不换词，先存着。这期间各页
      // 不记学习位置，本地的时间停在旧值，服务器那份看着新，可用户正在学（可能正在练习、有作答还没存上），
      // 换掉会打断它；本机接下来记的位置会传上去，以此刻在学的为准。只是停在首页、看板，学习页还没显示出词，
      // 或 App 切到了后台的，照常按时间合并。第一次请求晚到的也照旧按时间比较（同网页）
      // 同一个词、服务器记的是另一步，也一样：采用了就会把页面带到那一步（见 useFollowServerMove），打断正在学的这一步
      const otherStep = Boolean(serverState.module) && serverState.module !== prev.module;
      // 服务器上这个词还没有步骤、和本机学习位置不是同一个词：采用了就会把页面带去自评页。正在学的恰好也是这个词
      // （本机没有学习位置、页面在练默认词）时同样会被带走，一样先存着（同网页）
      const toSelfCheck = !serverState.module && serverState.wordId != null && serverState.wordId !== prev.wordId;
      // 词和步骤都没变（例如自己写入的那次、交接时间里自评页选好的新词）：采用了也不会把页面带走，不用替正在学的留着
      const moves = serverState.wordId !== prev.wordId || otherStep;
      const guard = retried === 'late' && prev.wordId == null && prev.module == null ? protectedNow : studying;
      // 清空的那份也一样：采用了会让正在学的这一页没了词，先存着，离开学习页再比较
      if (guard && moves && (cleared || (serverState.wordId && (serverState.wordId !== guard.wordId || otherStep || toSelfCheck)))) {
        pendingServerRef.current = { userId: uid, state: serverState, confirmed: confirmedNewer ? confirmed : null };
        return prev;
      }
      const wordId = cleared ? null : serverState.wordId ?? prev.wordId;
      // 清空的：随词的各项都不留
      const sameWord = !cleared && wordId === prev.wordId;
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
        // 本机位置从此依据这一版（之后的保存带上它）
        version: serverVersion ?? prev.version ?? null,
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
  }, [studyingNow, protectedStudy, toServerTime]);

  // 收到服务器上的学习位置（取位置的结果、保存的响应带回来的、之前存着的），都从这里进：核对身份；自己的保存还没结论时
  // 先存着或预判；旧快照不用；在后台待久了先存着；其余交给合并。返回 'held' 表示先存着了（等自己那次保存的结果；同网页）
  const receiveServerState = useCallback((uid: string, state: ServerLearningState, retried: Retried, fromFetch: boolean,
                                          confirmed: ConfirmedNewer | null = null): 'held' | 'done' => {
    if (uid !== userIdRef.current) return 'done';
    const round = roundRef.current;
    const version = Number.isSafeInteger(state.version) ? state.version as number : null;
    const own = ownSaveRef.current?.uid === uid && ownSaveRef.current.round === round ? ownSaveRef.current : null;
    // 自己最新的那次保存还没结论：在途，或在防抖中，或排在在途的那个后面马上就发（发送入口先发它）。先存着，等它的结果
    // （写入了就以它为准，没写入时响应会带回服务器那份）。不然先被带回服务器上的旧步骤，随后那次保存写进了服务器，界面却停在
    // 旧的；取位置的结果也先不算「已取到」，各页还不会按本机位置自动补记。请求有 20 秒超时，最多等到那时（同网页）。
    // 正在切换身份时也先存着：这时并进来写不了本机，丢了又会把「已取到」错记下来。切换结束还是这个身份再处理（见
    // subscribeAuthState），换成别的身份就随这一轮作废
    // 打开时没读出待传保存、还在补读（最多 UNREAD_HOLD_MS）：也先存着
    const unread = unreadRef.current;
    const unreadHold = unread !== null && unread.userId === uid && unread.round === round && Date.now() < unread.until;
    if (!isIdentityCurrent(uid) || unreadHold || (own && (sendingRef.current !== null || pendingSaveRef.current !== null))) {
      const held = heldRef.current?.userId === uid && heldRef.current.round === round ? heldRef.current : null;
      const heldVersion = held && Number.isSafeInteger(held.state.version) ? held.state.version as number : null;
      const newer = !held || version === null || heldVersion === null || version >= heldVersion;
      // 服务器判定的「比自己那次晚」对更新的那份同样成立
      const keptConfirmed = newer
        ? confirmed ?? (held?.confirmed && version !== null && heldVersion !== null && version >= heldVersion ? held.confirmed : null)
        : held!.confirmed ?? confirmed;
      heldRef.current = {
        userId: uid, round, state: newer ? state : held!.state, confirmed: keptConfirmed,
        retried: strongerRetried(retried, held?.retried ?? false), fromFetch: fromFetch || Boolean(held?.fromFetch),
      };
      return 'held';
    }
    // 自己那次保存在等重试（失败了）：按服务器会用的规则预判，它会写进去的话这份就不用。服务器的规则：同一来源顺序号更大的写；
    // 依据的正是库里那一版的写；互相没见过的，操作时刻严格晚于库里的才写（相等不写）
    // 同一来源只看顺序号（服务器那份顺序号不比它小，就是这次已经判过或更晚的一步：一定不写）。操作时刻按服务器的上限截：
    // 服务器只认推算的记下时刻之后 30 秒以内（同网页）
    // 还没补操作时刻的，按发出时会补的算。判定服务器那份更晚时，这个判定跟着往下传（同网页）
    let judged = confirmed;
    if (own) {
      const recorded = toServerTime(own.origin.recordedAt);
      const ownAction = own.origin.actionAt !== undefined ? Math.min(own.origin.actionAt, recorded + SERVER_CLOCK_AHEAD_MS) : recorded;
      const sameSource = state.client === own.origin.clientId && typeof state.seq === 'number';
      const ownWins = sameSource
        ? (state.seq as number) < own.origin.seq
        : (version !== null && own.origin.baseVersion === version) || timeOf(state.lastUpdated) < ownAction;
      if (ownWins) return 'done';
      judged = judged ?? { localUpdated: own.localUpdated };
    }
    const pending = pendingServerRef.current;
    if (pending?.userId === uid) {
      const pendingVersion = Number.isSafeInteger(pending.state.version) ? pending.state.version as number : null;
      // 先存着的那份更新：这份更旧，不拿它替换（服务器对这份的判定对更新的那份同样成立）
      if (version !== null && pendingVersion !== null && version < pendingVersion) {
        if (judged && !pending.confirmed) pendingServerRef.current = { ...pending, confirmed: judged };
        return 'done';
      }
      // 先前暂存的服务器位置作废：这份不比它旧（这一份是否暂存，下面重新判断）。服务器对那份的判定对这份同样成立
      if (!judged && pending.confirmed && version !== null && pendingVersion !== null) judged = pending.confirmed;
      pendingServerRef.current = null;
    }
    // App 在后台已经超过宽限时间（退避重试取到的，或这时保存的响应带回来的）：回来时一定会重取（见切前后台的处理），
    // 这一份先存着、不并进来。并进来会在后台就把页面带走（例如带去看板），回来以后重取到的最新位置反而跟不过去（跟随只从
    // 学习步骤页发生；同宽限定时器、同网页）。重取到了以新的为准；没取到就留着，离开学习页时照旧再比较。这期间这一页自动
    // 补记的步骤只记本机（见 updateSession）。页面上有会丢的东西的照旧（合并时也是先存着、不跳）；停在首页、看板这类不在学
    // 的页面上的也照旧并进来（这些页面不跟着跳，见 useFollowServerMove）。
    // 服务器从没写过的空位置不存；清空过的（并号留下的，版本号大于 0）也存着：并进来会在后台就清掉这一页正在显示的词
    const hiddenAt = AppState.currentState === 'background' ? hiddenAtRef.current : null;
    const clearedTomb = !state.wordId && !state.module && Number.isSafeInteger(state.version) && (state.version as number) > 0;
    if ((state.wordId || state.module || clearedTomb) && hiddenAt !== null && Date.now() - hiddenAt > HIDDEN_GRACE_MS &&
        notStudyingPagesRef.current === 0 && !protectedStudy()) {
      pendingServerRef.current = { userId: uid, state, away: true, confirmed: judged };
      return 'done';
    }
    applyServerState(uid, state, retried, fromFetch, judged);
    return 'done';
  }, [applyServerState, protectedStudy, toServerTime]);

  // 自己那次保存有了结论（或失败了、在等重试）：之前存着的服务器位置重新处理；其中有取位置的结果的，这时才算「已取到」
  const releaseHeld = useCallback(() => {
    const held = heldRef.current;
    if (!held) return;
    if (held.userId !== userIdRef.current || held.round !== roundRef.current) {
      heldRef.current = null;
      return;
    }
    const own = ownSaveRef.current;
    if (own && own.uid === held.userId && own.round === held.round &&
        (sendingRef.current !== null || pendingSaveRef.current !== null)) {
      return;
    }
    // 还在切换身份：接着存着，切换结束再处理（见 subscribeAuthState）。待传保存还在补读：读出来或到点再处理
    if (!isIdentityCurrent(held.userId)) return;
    const unread = unreadRef.current;
    if (unread && unread.userId === held.userId && unread.round === held.round && Date.now() < unread.until) return;
    heldRef.current = null;
    // 存着的这段时间里已经恢复完（3 秒兜底到了），页面可能已经按本机位置开始学了：按重取处理，看「正在学」
    const restored = restoreDoneRef.current === held.round;
    if (receiveServerState(held.userId, held.state, strongerRetried(held.retried, restored ? 'late' : false), held.fromFetch,
                           held.confirmed) !== 'held' &&
        held.fromFetch) {
      setServerStateFor(held.userId);
      // 取到时因为先存着而没算恢复完的：现在算（各页这时才按并好的位置开始）
      finishRestoreRef.current?.();
    }
  }, [receiveServerState]);

  // 这次保存了结了（服务器确认了，或再发也没用）：从待发里拿掉，本机存着的也删掉
  const settleSave = useCallback((save: PendingSave) => {
    queueRef.current = queueRef.current.filter(item => item !== save);
    if (ownSaveRef.current === save) ownSaveRef.current = null;
    forgetPendingSave(save);
  }, []);

  // 发出下一次没确认的保存：这一次打开 App 最新的那次优先（防抖中的等它自己到点），再发之前留下的（queueRef）。
  // 同时只有一个在途；防抖到点、切到后台、上一个结束、退避到点、回前台、切换身份结束、取到服务器位置时都从这里发（同网页）
  const pushSaves = useCallback(() => {
    if (sendingRef.current) return;
    const uid = userIdRef.current;
    const round = roundRef.current;
    queueRef.current = queueRef.current.filter(save => save.uid === uid && save.round === round);
    const own = ownSaveRef.current?.uid === uid && ownSaveRef.current.round === round ? ownSaveRef.current : null;
    const candidate = (own && !pendingSaveRef.current ? own : null) ?? queueRef.current[0] ?? null;
    // 不是当前生效的身份、正在切换：请求会带着别的身份的凭证，先不发（切换结束、回前台时再看）
    if (!candidate || !uid || !isIdentityCurrent(uid)) return;
    if (Date.now() - candidate.origin.recordedAt > UNSYNCED_MAX_AGE_MS) {
      settleSave(candidate);
      pushSavesRef.current();
      releaseHeld();
      return;
    }
    // 记下时还没估出时钟差的：第一次发出时用现在的估计补上操作时刻，之后重传都用这一个（同网页）。
    // 还没估出时钟差（打开以后第一次取位置还没回来）就先不发，取到时再发：按本机时刻补的话，本机时钟偏快时旧位置会显得新
    // （服务器只把它截到推算时刻之后 30 秒以内）。旧后端不给服务器时刻时照常发
    // App 没有联网事件：取位置在退避中的话马上取一次（取到就估出时钟差，接着发）
    if (candidate.origin.actionAt === undefined && !clockRef.current && !clockSettledRef.current) {
      fetchNowRef.current();
      return;
    }
    const next: PendingSave = candidate.origin.actionAt !== undefined ? candidate
      : { ...candidate, origin: { ...candidate.origin, actionAt: Math.round(toServerTime(candidate.origin.recordedAt)) } };
    if (next !== candidate) {
      if (ownSaveRef.current === candidate) ownSaveRef.current = next;
      queueRef.current = queueRef.current.map(item => (item === candidate ? next : item));
      setUnsyncedActionAt(next.uid, next.origin.clientId, next.origin.seq, next.origin.actionAt as number).catch(() => undefined);
    }
    if (syncRetryTimerRef.current) {
      clearTimeout(syncRetryTimerRef.current);
      syncRetryTimerRef.current = null;
    }
    sendingRef.current = next;
    const sentAt = Date.now();
    const epoch = getAuthEpoch();
    // 拿到请求头以后、发出前再核对一次（读凭证是异步的，这期间可能退出、换了号）
    const canSend = () => !isAuthTransitioning() && getAuthEpoch() === epoch && getActiveAuthUserId() === uid;
    const current = () => next.uid === userIdRef.current && next.round === roundRef.current;
    const onResult = (result: SaveLearningStateResult) => {
      // 这次是不是这次打开最新的那次；不是的话，之后又记下的那次（同一来源、顺序号更大）还没结论
      const latestOwn = ownSaveRef.current === next;
      const laterOwn = ownSaveRef.current;
      // 这次当过这次打开最新的那次（打开时认领的上次那次也算，它和这次之后记的不是同一来源）
      const successor = !latestOwn && laterOwn !== null && laterOwn.uid === next.uid && laterOwn.round === next.round &&
        (next.wasOwn === true || (laterOwn.origin.clientId === next.origin.clientId && laterOwn.origin.seq > next.origin.seq));
      // 服务器给了结论：写入了、判定库里那份更晚、或这次已经判过。都不用再发
      settleSave(next);
      if (!current()) return false;
      noteServerTime(sentAt, Date.now(), result.serverNow);
      syncFailuresRef.current = 0;
      // 服务器现在的位置：写入了就是这次的（本机据此记下依据的版本号）；没写入就是更晚的那份（按取回的服务器位置处理，
      // 正在学就先存着）。都按版本号决定用不用；不关「刚回前台」的窗口（随后重取到的才是那次要等的）。
      // 这次打开最新的那次被判输：服务器那份确定比本机的晚
      // 判输了、或这次早就判过（第一次的响应丢了、重发的）：服务器那份不比这一步早（同网页）
      if (result.state) {
        receiveServerState(next.uid, result.state, true, false,
          !result.applied && latestOwn ? { localUpdated: next.localUpdated } : null);
      }
      // 写入了，本机位置还停在这次保存上、或是之后又记下的：本机依据的版本至少是这一版。带回的那份可能因为正在学、在后台、
      // 自己更新的一次还没结论而没并进来，这里单独记下（之后的保存带上它；同网页）
      if (result.applied && Number.isSafeInteger(result.version)) {
        const version = result.version as number;
        setSession(prev => {
          if (Number.isSafeInteger(prev.version) && (prev.version as number) >= version) return prev;
          if (!successor && !samePosition(next.state, prev)) return prev;
          const known = { ...prev, version };
          persistSessionToStorage(next.uid, known);
          return known;
        });
      }
      return true;
    };
    const onError = (error: unknown) => {
      if (!current()) return false;
      // 服务器明确说这次的内容不能接受（再发也一样）：丢掉，接着发下一个
      if (isPermanentHttpError(error)) {
        settleSave(next);
        return true;
      }
      console.warn('Failed to save learning state to server:', error);
      // 登录失效、身份对不上：留着，不定时空转，等回前台、取到服务器位置（重新登录以后）时再发。
      // 发出以后已经换过凭证（同一身份重新登录了；切换结束时这个请求还在途，那时的通知没能接着发）：马上再发一次
      const status = httpStatus(error);
      if (status === 401 || status === 403) return getAuthEpoch() !== epoch && isIdentityCurrent(next.uid);
      syncFailuresRef.current += 1;
      const delay = Math.min(60_000, 5_000 * 2 ** (syncFailuresRef.current - 1));
      syncRetryTimerRef.current = setTimeout(() => {
        syncRetryTimerRef.current = null;
        pushSavesRef.current();
      }, delay);
      return false;
    };
    let again = false;
    saveLearningState(uid, next.state, next.origin, canSend)
      .then(result => { again = onResult(result); }, error => { again = onError(error); })
      .finally(() => {
        if (sendingRef.current === next) sendingRef.current = null;
        // 先发下一个：自己最新的那次接着发出去的话，存着的服务器位置继续等它
        if (again) pushSavesRef.current();
        // 有了结论或转入等待重试：之前存着的服务器位置这时处理
        if (current()) releaseHeld();
      })
      .catch(error => console.warn('Failed to handle the learning state save result:', error));
  }, [receiveServerState, releaseHeld, settleSave, noteServerTime, toServerTime]);
  useEffect(() => {
    pushSavesRef.current = pushSaves;
  }, [pushSaves]);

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
    // 新的一轮：上一轮（上一个身份，或往返前的这个身份）在途的保存、请求结果、退避定时器都不再动这一轮
    roundRef.current += 1;
    const round = roundRef.current;
    // 换了身份：切走时记下的、此刻记着的都是上一个身份的版本号，不能给这个身份的保存用
    hiddenVersionRef.current = null;
    versionNowRef.current = null;
    roundSeqStartRef.current = saveSeqRef.current;
    heldRef.current = null;
    sendingRef.current = null;
    ownSaveRef.current = null;
    queueRef.current = [];
    syncFailuresRef.current = 0;
    if (syncRetryTimerRef.current) {
      clearTimeout(syncRetryTimerRef.current);
      syncRetryTimerRef.current = null;
    }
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
      restoreDoneRef.current = round;
      setRestoredFor(userId);
    };
    let restoreTimer: ReturnType<typeof setTimeout> | null = null;
    let rereadTimer: ReturnType<typeof setTimeout> | null = null;
    const endRestore = () => {
      if (restoreTimer) clearTimeout(restoreTimer);
      finishRestore();
    };
    finishRestoreRef.current = endRestore;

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
      // 不是当前生效的身份、正在切换（退出、换号进行中）：请求会带着别的身份的凭证，不发，过一阵再看
      if (!isIdentityCurrent(userId)) {
        if (retryTimer) clearTimeout(retryTimer);
        failures += 1;
        retryTimer = setTimeout(() => void load(), Math.min(60_000, 5_000 * 2 ** (failures - 1)));
        return;
      }
      loading = true;
      if (fromReturn) returnFetched = true;
      let retryNow = false;
      let refetch = false;
      // 取到的这份因为自己的保存还没结论而先存着：这时不算恢复完，那次保存有了结论再算（见 releaseHeld；最多到 3 秒兜底）
      let held = false;
      // 失败过以后重取到的、离开一阵回来再取的：这时可能已经过了好一阵，用户在本机学着本地的那个词
      const retried = failures > 0 || resyncing;
      if (retryTimer) {
        clearTimeout(retryTimer);
        retryTimer = null;
      }
      try {
        const sentAt = Date.now();
        const epoch = getAuthEpoch();
        const reqRound = roundRef.current;
        const { state: serverState, serverNow } = await fetchLearningState(
          userId, () => !isAuthTransitioning() && getAuthEpoch() === epoch && getActiveAuthUserId() === userId
        );
        if (cancelled || userIdRef.current !== userId) return;
        noteServerTime(sentAt, Date.now(), serverNow);
        // 请求期间清空了学习位置（开了新的一轮，见 clearSession）：带回的是清空前的位置，不用。本机已经清空，算取到了（同网页）
        if (roundRef.current !== reqRound) {
          refetchAfter = false;
          again = false;
          resyncing = false;
          loaded = true;
          failures = 0;
          setServerStateFor(userId);
          return;
        }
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
        // 取到了，说明连得上：没确认的保存接着发
        pushSaves();
        // 第一次请求过了 3 秒兜底才回来：各页已经按本机的位置用上了（可能已经开始练习、答了题），和重取一样看「正在学」，
        // 不只看页面上有没有会丢的东西（答完一题、停在反馈或下一题还没填时就没有；同网页）。在回来的这一刻看。
        // 自己的保存在途时先存着、等它的结果（写入了以它为准，没写入按带回来的服务器位置处理），这之前不算「已取到」
        const outcome = serverState ? receiveServerState(userId, serverState, retried ? true : finished ? 'late' : false, true) : 'done';
        if (outcome === 'held') held = true;
        else setServerStateFor(userId);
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
        if (!held) endRestore();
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
      // 离开前取到、因为自己的保存还没结论而先存着的那份是离开以前的：放出来时照常比较，但不再算「已取到」（同网页）
      const held = heldRef.current;
      if (held?.fromFetch && held.userId === userId && held.round === roundRef.current) heldRef.current = { ...held, fromFetch: false };
      if (loaded) {
        loaded = false;
        resyncing = true;
      }
      void load(true);
    };
    resyncRef.current = resync;
    // 有保存在等时钟差、取位置却在退避中：马上取一次（不打断在途的；取到过的不再取）。只在确实排着退避重试时提前：
    // 打开时的第一次由上面统一发起，这里再发一次的话，第一次失败会紧跟着重发、跳过第一次退避
    fetchNowRef.current = () => {
      if (cancelled || !localRead || loaded || loading || !retryTimer) return;
      if (retryTimer) {
        clearTimeout(retryTimer);
        retryTimer = null;
      }
      void load();
    };
    (async () => {
      const editsAtStart = localEditsRef.current;
      // 存储卡住不回来：按没有本机位置接着走（服务器上的会取回来），不一直等
      const localSession = await withTimeout(loadSessionFromStorage(userId), LOCAL_READ_TIMEOUT_MS, 'local read timed out')
        .catch(() => DEFAULT_SESSION);
      if (cancelled || userIdRef.current !== userId) return;
      // 本机存着的、这个身份还没确认的保存（关掉 App 之前没传上的）：接着发，不等取到服务器位置。其中和本机位置是同一份的，
      // 算这一次自己还没确认的保存：它有结论之前，取到的服务器位置先存着（同网页）
      const stored = await withTimeout(loadUnsynced(userId), LOCAL_READ_TIMEOUT_MS, 'local read timed out').catch(() => null);
      if (cancelled || userIdRef.current !== userId || roundRef.current !== round) return;
      // 读不出（存储出错）：先不发。之后 UNREAD_HOLD_MS 以内取到的服务器位置先存着，隔一阵再读（见 rereadUnsynced）；
      // 回前台时也再读
      unreadRef.current = stored === null
        ? { userId, round, until: Date.now() + UNREAD_HOLD_MS, local: localSession, edits: editsAtStart } : null;
      if (stored === null) {
        let delay = 1000;
        const retryRead = () => {
          const unread = unreadRef.current;
          if (cancelled || !unread || unread.round !== round) return;
          if (Date.now() >= unread.until) {
            releaseHeld();
            return;
          }
          rereadRef.current();
          delay *= 2;
          rereadTimer = setTimeout(retryRead, Math.max(0, Math.min(delay, unread.until - Date.now())));
        };
        rereadTimer = setTimeout(retryRead, delay);
      }
      // 这一轮记下的（读的期间用户选了词）已经在内存里，存储里读出的同一次不再放进待发
      const known = new Set([ownSaveRef.current, sendingRef.current]
        .filter((save): save is PendingSave => save !== null)
        .map(save => `${save.origin.clientId}:${save.origin.seq}`));
      const saves: PendingSave[] = (stored ?? [])
        .filter(save => !isThisRound(save) && !known.has(`${save.origin.clientId}:${save.origin.seq}`))
        .map(save => ({ ...save, uid: userId, round }));
      const ownIndex = ownSaveRef.current ? -1 : saves.findIndex(save => save.localUpdated !== null &&
        save.localUpdated === localSession.lastUpdated && samePosition(save.state, localSession));
      if (ownIndex >= 0) ownSaveRef.current = { ...saves[ownIndex], wasOwn: true };
      queueRef.current = saves.filter((_, index) => index !== ownIndex);
      // 读的这段时间里用户已经记下了自己的一步（例如在看板上选了词）：留着它，不拿读出来的旧位置整个盖上去；只补上
      // 今天复习过哪些词（本机字段，和选词无关）
      // App 这时在后台（在后台启动、在后台换了号）：这一轮对这个身份知道的就是本机记着的这一版，切走时的版本号取它（同网页）
      if (AppState.currentState === 'background' && hiddenVersionRef.current === null && Number.isSafeInteger(localSession.version)) {
        hiddenVersionRef.current = localSession.version as number;
      }
      if (localEditsRef.current === editsAtStart) setSession(localSession);
      else if (localSession.reviewDate) {
        setSession(prev => {
          if (prev.reviewDate) return prev;
          const next = { ...prev, reviewDate: localSession.reviewDate, reviewedWordIds: localSession.reviewedWordIds };
          // 读的期间记下的那一步已经把没有这两项的位置存进了本机：补上的也存回去，不然下次打开就没了
          persistSessionToStorage(userId, next);
          return next;
        });
      }
      setHydratedFor(userId);
      localRead = true;
      restoreTimer = setTimeout(finishRestore, 3000);
      pushSaves();
      await load();
    })();
    return () => {
      cancelled = true;
      if (restoreTimer) clearTimeout(restoreTimer);
      if (retryTimer) clearTimeout(retryTimer);
      if (rereadTimer) clearTimeout(rereadTimer);
      if (finishRestoreRef.current === endRestore) finishRestoreRef.current = null;
      appState.remove();
      if (resyncRef.current === resync) resyncRef.current = null;
      fetchNowRef.current = () => undefined;
    };
  }, [userId, receiveServerState, pushSaves, noteServerTime, releaseHeld]);

  const syncToBackend = useCallback((state: LearningSessionState) => {
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    saveTimerRef.current = null;
    // 入队时就定下身份：等到触发时再读，1 秒内切换了身份，旧身份的学习位置就会写到新身份名下
    const uid = userIdRef.current;
    if (!uid) return;
    // 这次保存是一次固定不变的操作：记下的时刻、来源和顺序号、记下时本机位置依据的服务器版本号、换成服务器时钟的操作时刻。
    // 之后怎么重传都原样发，由服务器判先后：排在慢请求后面、挂起后才发出、断网补传的旧位置，不会盖掉另一台设备更晚
    // 记下的位置（同网页）。还没估出时钟差就先不带操作时刻，第一次发出时补上（见 pushSaves）
    saveSeqRef.current += 1;
    // App 在后台时记下的（切走以后数据才加载完、自动补记的步骤）：时刻算到切走那一刻（人最后在这一页的时候）。按加载完的
    // 那一刻算的话，会比人离开以后另一台设备记下的还晚，把它盖掉。依据的版本号也取切走那一刻的（见 hiddenVersionRef，同网页）
    const hiddenSince = AppState.currentState === 'background' ? hiddenAtRef.current : null;
    const known = hiddenSince !== null ? hiddenVersionRef.current
      : Number.isSafeInteger(state.version) ? state.version as number : null;
    const recordedAt = hiddenSince !== null ? Math.min(hiddenSince, Date.now()) : Date.now();
    const clock = clockRef.current;
    const save: PendingSave = {
      uid,
      round: roundRef.current,
      state: {
        wordId: state.wordId ?? null, word: state.word ?? null, module: state.module ?? null,
        vksLevel: state.vksLevel ?? null, recommendationId: state.recommendationId ?? null,
      },
      localUpdated: state.lastUpdated ?? null,
      wasOwn: true,
      origin: {
        recordedAt, clientId: clientIdRef.current, seq: saveSeqRef.current,
        ...(known !== null ? { baseVersion: known } : {}),
        ...(clock ? { actionAt: Math.round(recordedAt + clock.offset) } : {}),
      },
    };
    // 取代之前那次还没确认的（在途的照常回来，带回的服务器位置照常处理）；本机也存一份，关掉 App 也不丢。
    // 被取代的是打开时认领的、上次打开留下的那次（另一个来源）且没在途：不再发，本机存着的也删掉（这次更新；同网页）
    // 本机存着的那份和这次在同一次写入里替换（分两次的话，中间关掉 App 两份都没了）
    const previous = ownSaveRef.current;
    const replaced = previous && previous.uid === uid && previous.origin.clientId !== save.origin.clientId && sendingRef.current !== previous
      ? previous : null;
    ownSaveRef.current = save;
    keepUnsynced(uid, { state: save.state, localUpdated: save.localUpdated, origin: save.origin },
      replaced ? { clientId: replaced.origin.clientId, seq: replaced.origin.seq } : undefined).catch(() => undefined);
    const send = () => {
      // 已经发过，或被之后的保存取代了
      if (pendingSaveRef.current !== send) return;
      pendingSaveRef.current = null;
      if (saveTimerRef.current) {
        clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
      pushSaves();
    };
    pendingSaveRef.current = send;
    // App 不在前台就不等：iOS 很快挂起 JS，定时器要等回来才跑。那时才发的这份旧位置会盖掉这期间另一台设备记下的新位置
    if (AppState.currentState !== 'active') {
      send();
      return;
    }
    saveTimerRef.current = setTimeout(send, 1000);
  }, [pushSaves]);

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
      // App 在后台时自动记下的步骤：时间算到切走那一刻（见 syncToBackend）
      const hiddenSince = AppState.currentState === 'background' ? hiddenAtRef.current : null;
      const timestamp = partial.lastUpdated ?? new Date(hiddenSince !== null ? Math.min(hiddenSince, Date.now()) : Date.now()).toISOString();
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
      // 两份都知道版本时按版本号比（本机记的时间和服务器的不在一把尺子上）；切走的时刻换成服务器时钟再比（同网页）
      const prevTime = prev.lastUpdated ? new Date(prev.lastUpdated).getTime() : 0;
      const pendingVersion = pending && Number.isSafeInteger(pending.state.version) ? pending.state.version as number : null;
      const localVersion = Number.isSafeInteger(prev.version) ? prev.version as number : null;
      // 服务器判定它比本机停着的这一步晚的（那次保存判输），同一版、本机时间看着更新也算新（同 applyServerState）
      const pendingConfirmed = Boolean(pending?.confirmed && pending.confirmed.localUpdated === (prev.lastUpdated ?? null));
      const pendingNewer = pendingConfirmed ||
        (pendingVersion !== null && localVersion !== null ? pendingVersion > localVersion : pendingTime > prevTime);
      const deferred = !localOnly && partial.lastUpdated === undefined && hiddenAt !== null &&
        pending !== null && pending.userId === userIdRef.current &&
        (pendingTime > toServerTime(hiddenAt) || (pending.away === true && pendingNewer));
      // 后台记下的步骤：本机位置依据的版本号也取切走那一刻的，和发出的保存一致（见 syncToBackend，同网页）。记成之后才知道的更新
      // 版本的话，这一步判输以后、没回前台就关掉，下次打开时服务器那份同一版、会被当成已经并过的，本机一直停在判输的这一步
      // 只记在本机、先不上传的那一步（deferred）不知道切走时的版本号时留着原来的：清掉的话，之后拿暂存的服务器位置来比
      // 就没有版本号可比了（同网页）
      const hiddenStep = hiddenSince !== null && !localOnly && partial.lastUpdated === undefined;
      const stepVersion = deferred ? hiddenVersionRef.current ?? prev.version ?? null : hiddenVersionRef.current;
      const next: LearningSessionState = {
        ...prev, ...defined, ...(hiddenStep ? { version: stepVersion } : {}),
        lastUpdated: localOnly || deferred ? prev.lastUpdated : timestamp,
      };
      if (!localOnly) localEditsRef.current += 1;
      if (userIdRef.current) {
        persistSessionToStorage(userIdRef.current, next);
        if (deferred) deferredSyncRef.current = true;
        else if (!localOnly) syncToBackend(next);
      }
      return next;
    });
  }, [syncToBackend, toServerTime]);

  const clearSession = useCallback(() => {
    // 暂存的服务器位置也不要了：不然交接期一到，又把清掉的位置补回来
    pendingServerRef.current = null;
    // 还没发出、没确认的保存也不要了：不然清空以后又把清空前的位置写回服务器
    if (saveTimerRef.current) {
      clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    pendingSaveRef.current = null;
    if (syncRetryTimerRef.current) {
      clearTimeout(syncRetryTimerRef.current);
      syncRetryTimerRef.current = null;
    }
    if (ownSaveRef.current) forgetPendingSave(ownSaveRef.current);
    queueRef.current.forEach(forgetPendingSave);
    ownSaveRef.current = null;
    queueRef.current = [];
    // 等那次保存结果而先存着的服务器位置也不要了；其中有取位置的结果的，算取到了
    const held = heldRef.current;
    heldRef.current = null;
    if (held?.fromFetch && held.userId === userId && held.round === roundRef.current) {
      setServerStateFor(userId);
      finishRestoreRef.current?.();
    }
    // 开新的一轮：清空前在途的保存回来时不再用它的结果（带回清空前的位置；同网页）
    roundRef.current += 1;
    hiddenVersionRef.current = null;
    versionNowRef.current = null;
    roundSeqStartRef.current = saveSeqRef.current;
    sendingRef.current = null;
    setSession(DEFAULT_SESSION);
    persistSessionToStorage(userId, DEFAULT_SESSION);
    const epoch = getAuthEpoch();
    saveChainRef.current = saveChainRef.current.then(async () => {
      if (!isIdentityCurrent(userId)) return;
      await saveLearningState(userId, {
        wordId: null,
        word: null,
        module: null,
        vksLevel: null,
        recommendationId: null,
      }, undefined, () => !isAuthTransitioning() && getAuthEpoch() === epoch && getActiveAuthUserId() === userId);
    }).catch(() => {});
  }, [userId]);

  useEffect(() => {
    return () => {
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
      pendingSaveRef.current = null;
      if (releaseTimerRef.current) clearTimeout(releaseTimerRef.current);
      if (guardTimerRef.current) clearTimeout(guardTimerRef.current);
      if (syncRetryTimerRef.current) clearTimeout(syncRetryTimerRef.current);
    };
  }, []);

  // 打开时没读出本机存着的待传保存（存储出错）：再读一次，读出来的排进待发。不再认领成这一次自己的（本机位置可能已经变了），
  // 这次打开记下的（同一来源）和已经在待发里的不重复加
  const rereadUnsynced = useCallback(() => {
    const unread = unreadRef.current;
    if (!unread || unread.userId !== userIdRef.current || unread.round !== roundRef.current || rereadingRef.current) return;
    rereadingRef.current = true;
    const current = () => unread.userId === userIdRef.current && unread.round === roundRef.current;
    loadUnsynced(unread.userId).then(stored => {
      rereadingRef.current = false;
      if (!current() || stored === null || unreadRef.current !== unread) return;
      unreadRef.current = null;
      const known = new Set([...queueRef.current, ownSaveRef.current, sendingRef.current]
        .filter((save): save is PendingSave => save !== null)
        .map(save => `${save.origin.clientId}:${save.origin.seq}`));
      const extra: PendingSave[] = stored
        .filter(save => !isThisRound(save) && !known.has(`${save.origin.clientId}:${save.origin.seq}`))
        .map(save => ({ ...save, uid: unread.userId, round: unread.round }));
      // 本机位置还停在打开时读出的那里（之后没记过新的一步）：和它对得上的那次照常认领（同打开时）。过了先存着的时限的不认领：
      // 存着的服务器位置那时已经放出来并进了本机（不算本机改过），本机位置可能已经不是打开时读出的那份了
      const ownIndex = ownSaveRef.current || localEditsRef.current !== unread.edits || Date.now() >= unread.until ? -1
        : extra.findIndex(save => save.localUpdated !== null && save.localUpdated === unread.local.lastUpdated &&
          samePosition(save.state, unread.local));
      if (ownIndex >= 0) ownSaveRef.current = { ...extra[ownIndex], wasOwn: true };
      const rest = extra.filter((_, index) => index !== ownIndex);
      if (rest.length) queueRef.current = [...queueRef.current, ...rest].sort((a, b) => a.origin.recordedAt - b.origin.recordedAt);
      pushSavesRef.current();
      // 存着的服务器位置：认领的那次在途就接着等它的结果，否则这时处理
      releaseHeld();
    }, () => {
      rereadingRef.current = false;
    });
  }, [releaseHeld]);
  rereadRef.current = rereadUnsynced;

  // 没确认的保存：回到前台时立刻再发，不等退避的定时器（同网页的联网、回前台）
  useEffect(() => {
    const sub = AppState.addEventListener('change', next => {
      if (next !== 'active') return;
      pushSaves();
      rereadUnsynced();
    });
    return () => sub.remove();
  }, [pushSaves, rereadUnsynced]);

  // 切换身份（退出、登录、注册）期间拦下的保存、先存着的服务器位置：切换结束、还是这个身份的话接着处理，不等回前台
  useEffect(() => subscribeAuthState(() => {
    if (getAuthStateSnapshot().transitioning) return;
    pushSaves();
    releaseHeld();
  }), [pushSaves, releaseHeld]);

  // 暂存的服务器位置：此刻没人在学（离开了学习页，或切到后台超过宽限时间）就按时间比较一次
  const tryApplyPending = useCallback(() => {
    const pending = pendingServerRef.current;
    if (!pending || studyingNow()) return;
    pendingServerRef.current = null;
    // 走共用入口：这期间又记下了自己的一步还没结论，不能直接并（会把本机更新的位置换回这份旧的；同网页）
    if (pending.userId === userIdRef.current) receiveServerState(pending.userId, pending.state, true, false, pending.confirmed ?? null);
  }, [studyingNow, receiveServerState]);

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
    // 正在切换身份：不以此刻替这个身份补记（同网页）
    const uid = userIdRef.current;
    if (!uid || !isIdentityCurrent(uid)) return;
    setSession(prev => {
      const next = { ...prev, lastUpdated: new Date().toISOString() };
      persistSessionToStorage(uid, next);
      syncToBackend(next);
      return next;
    });
  }, [syncToBackend]);

  // 记下 App 切到后台的时刻；在后台待过宽限时间还没回来，再看暂存的服务器位置
  useEffect(() => {
    // 只有进了后台才算离开；inactive（下拉通知中心、系统弹窗、来电界面）用户还在这一页上
    if (AppState.currentState === 'background') {
      hiddenAtRef.current = Date.now();
      hiddenVersionRef.current = null;
    }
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
      if (hiddenAtRef.current === null) {
        hiddenAtRef.current = Date.now();
        hiddenVersionRef.current = versionNowRef.current;
      }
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
 * （跳走时会多出一条极短、按完成结束的会话），字页对单字词、搭配页对没有搭配的词也不跳转（会和跟随的跳转抢）。不在 Provider 里时为 false（同网页）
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
