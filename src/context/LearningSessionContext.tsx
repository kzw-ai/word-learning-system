import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { isIdentityCurrent, useLearningContext } from '@/src/context/LearningContext';
import { fetchLearningState, saveLearningState } from '@/src/lib/apiClient';

export interface LearningSessionState {
  wordId?: number | null;
  word?: string | null;
  module?: string | null;
  vksLevel?: string | null;
  /**
   * 从「今日复习」进入时为 true：学完一个词后回到复习列表继续下一个，
   * 而不是去学习看板。只存本地，不同步到服务器。
   */
  reviewMode?: boolean | null;
  /**
   * 今天已经复习过的词。复习列表据此过滤，不依赖后端把它们移出到期列表——
   * 作答没能记录时（例如未登录、追踪器停用），否则会一直重复同一个词。
   * 只在 reviewDate 当天有效，过了这一天自动失效，不会挡住之后再次到期的词。
   */
  reviewedWordIds?: number[] | null;
  reviewDate?: string | null;
  /**
   * 这一轮从哪一步进入（VKS 自评或复习 / 推荐决定）。步骤进度条据此把之前的
   * 步骤显示为「已跳过」。只存本地。
   */
  entryModule?: string | null;
  /**
   * 照哪条推荐开始学这个词（adaptive_recommendation.id）。学习会话带上它，后端据此
   * 算推荐效果。换到另一个词却没给新值时清空，与 vksLevel 同一规则。
   */
  recommendationId?: number | null;
  lastUpdated?: string | null;
}

/* eslint-disable @typescript-eslint/no-unused-vars, no-unused-vars */
interface LearningSessionContextValue {
  session: LearningSessionState;
  /**
   * localStorage 是否已读入。首帧为 false（SSR 一致性要求），挂载后置 true。
   * 追踪器要等它变 true 再创建，否则会先带着空 vksLevel 建一次会话。
   */
  hydrated: boolean;
  /**
   * 服务器上的学习状态是否已恢复完（取回、失败或超时）。学习页的追踪器等它再建会话：
   * 会话要绑定的 VKS 档位与推荐（recommendationId）可能来自另一台设备，
   * 先建就会带着本地那份可能过时的值。
   * 已知限制：服务器 3 秒仍未响应时按本地值建会话，之后到达的推荐归属不再改已建的会话
   * （档位会由 setInitialLevel 补写）；只影响推荐效果的统计归属。
   */
  restored: boolean;
  /** 服务器上的学习状态确实取回了（不含超时与请求失败）。判断「是不是新用户」要用它 */
  serverStateLoaded: boolean;
  updateSession(session: Partial<LearningSessionState>): void;
  clearSession(): void;
  /**
   * 登记 / 撤销「用户正在这一页学这个词」（见 useStudyingMark）。owner 标明是哪一页登记的，
   * 撤销时只撤自己登记的。wordId 为 null 表示撤销。keepWhenHidden：页面不在前台时还算不算（练习页有作答没存上时算）
   */
  markStudying(owner: object, wordId: number | null, keepWhenHidden?: () => boolean): void;
  /** 首页、看板、复习列表这类不在学的页面挂上（见 useNotStudyingPage），返回卸载时调用的函数 */
  enterNotStudyingPage(): () => void;
  /**
   * 服务器上的学习位置并了进来、词或步骤变了（seq 每次加一）。停在学习步骤页上的要跟到服务器记的那一步
   * （见 useFollowServerMove）：不然那一页取到新词的数据后会按自己的步骤记位置，把另一台设备上的进度退回去
   */
  /** selfCheck：换到了另一个词、那边还没自评（服务器上这个词没有步骤），要跟到这个词的自评页 */
  serverMove: { seq: number; module: string | null; guardId: number; wordId: number | null; selfCheck: boolean } | null;
  /** 跟随组件处理完一次 serverMove（跳完、跳不成或不用跳）时调用：解除这一次的「步骤页不记自己的步骤」 */
  settleServerMove(guardId: number): void;
  /** 正在跟随到哪个词、哪一步（还没跟过去）；没有时为 null。见 useFollowingAway */
  followTarget(): { wordId: number | null; module: string | null } | null;
  /** 守卫解除了几次。变了说明 followTarget() 的结果可能变了（各页借此重新渲染） */
  followEpoch: number;
}
/* eslint-enable @typescript-eslint/no-unused-vars, no-unused-vars */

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
  lastUpdated: null
};

const LearningSessionContext = createContext<LearningSessionContextValue | undefined>(undefined);

const storageKeyForUser = (userId: string) => `learningSession:${userId}`;

const loadSessionFromStorage = (userId: string): LearningSessionState => {
  if (typeof window === 'undefined') {
    return DEFAULT_SESSION;
  }
  try {
    const raw = window.localStorage.getItem(storageKeyForUser(userId));
    if (!raw) {
      return DEFAULT_SESSION;
    }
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
        lastUpdated: parsed.lastUpdated ?? null
      };
    }
  } catch (error) {
    console.warn('Failed to parse learning session from storage', error);
  }
  return DEFAULT_SESSION;
};

const persistSessionToStorage = (userId: string, session: LearningSessionState) => {
  // 共用凭证代表的已经不是这个身份（别的标签页换了账号、退出）：不写，那边可能刚清掉这个账号的本机记录
  if (typeof window === 'undefined' || !isIdentityCurrent(userId)) {
    return;
  }
  try {
    window.localStorage.setItem(storageKeyForUser(userId), JSON.stringify(session));
  } catch (error) {
    console.warn('Failed to persist learning session', error);
  }
};

/** 服务器返回的学习位置 */
type ServerLearningState = NonNullable<Awaited<ReturnType<typeof fetchLearningState>>>;

/** 学习页撤销「正在学」后保留的交接时间：同一个词翻到下一步，新页取到数据一般用不了这么久 */
const STUDY_HANDOVER_MS = 15_000;

/** 学着的页面切到后台以后，这么久以内还算在学：看一眼别的标签页就回来，不该因为这时重试恰好返回就换词 */
const HIDDEN_GRACE_MS = 30_000;
// 在后台待过宽限时间再回来：这之后一小段时间里到的服务器位置也照常采用（人离开过，另一台设备上的更新）。
// 手机上后台的定时器不跑，宽限到期的检查要在回来时补做；回来时 App 立刻重取的结果也在这段时间里到
const RESUME_SYNC_MS = 20_000;
// 并进来的服务器位置换了词或步骤、步骤页还没跟过去时，这一页不记自己的步骤，最长这么久（跟随组件处理完就提前解除）
const FOLLOW_GUARD_MS = 10_000;

/** 只存本机、不同步到服务器的字段（服务器的学习位置没有它们） */
const LOCAL_ONLY_KEYS = new Set<string>(['reviewMode', 'reviewedWordIds', 'reviewDate', 'entryModule']);

/** Debounce timer ref type */
type TimerRef = ReturnType<typeof setTimeout> | null;

export const LearningSessionProvider: React.FC<React.PropsWithChildren<{}>> = ({ children }) => {
  const { userId } = useLearningContext();
  // 初始值必须与 SSR 一致（不读 localStorage），挂载后由下方 effect 加载存储值，
  // 否则老用户带着存储的会话回访时会触发 React 水合错误
  const [session, setSession] = useState<LearningSessionState>(DEFAULT_SESSION);
  // 同样按身份记：退出、换账号的那次渲染里，首页已按新身份重建，却会读到上一个身份的
  // session 和仍为 true 的布尔值，闪出旧账号的「Welcome back」和上次学的词
  const [hydratedFor, setHydratedFor] = useState<string | null>(null);
  const hydrated = Boolean(userId) && hydratedFor === userId;
  // 记「为哪个身份恢复完」而不是一个布尔：身份切换的那次渲染里它立刻就不成立。
  // 子组件（学习页追踪器）的 effect 先于这里的 effect 执行，用布尔的话，新身份
  // 的追踪器会读到上一个身份留下的 true
  const [restoredFor, setRestoredFor] = useState<string | null>(null);
  const restored = Boolean(userId) && restoredFor === userId;
  const [serverStateFor, setServerStateFor] = useState<string | null>(null);
  const [serverMove, setServerMove] = useState<{ seq: number; module: string | null; guardId: number; wordId: number | null; selfCheck: boolean } | null>(null);
  // 守卫解除了几次：各页据此重新看要不要建计时会话（见 useFollowingAway）
  const [followEpoch, setFollowEpoch] = useState(0);
  // 刚并进来的服务器位置（词或步骤变了的），提交后由下面的 effect 发出 serverMove
  const serverMergedRef = useRef<{ state: LearningSessionState; guardId: number; selfCheck: boolean } | null>(null);
  const serverStateLoaded = Boolean(userId) && serverStateFor === userId;
  const saveTimerRef = useRef<TimerRef>(null);
  // 防抖中、还没发出的那次保存（见 syncToBackend）：页面切到后台时立刻发出
  const pendingSaveRef = useRef<(() => void) | null>(null);
  // 这个页面是哪个来源、记下了第几次保存：服务器按顺序号定同一来源的先后（见 saveLearningState）
  const clientIdRef = useRef('');
  if (!clientIdRef.current) clientIdRef.current = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
  const saveSeqRef = useRef(0);
  // 学习状态的 PUT 逐个发：已发出的旧请求晚到时不能覆盖之后的新状态
  const saveChainRef = useRef<Promise<void>>(Promise.resolve());
  const userIdRef = useRef(userId);
  // 用户此刻正在学的词（学习页、练习页显示出词或题以后登记，离开时撤销）。服务器位置重试才取到、又是另一个词时，
  // 只有正在学才保留本机的，免得打断；停在首页、看板，或学习页从没显示出来（后台标签页）时照常按时间合并。
  // 撤销后留一小段交接时间（owner 为 null、until 为截止时刻）：同一个词从词页翻到搭配页时，新页取到数据前不留空档
  const studyingRef = useRef<{ owner: object | null; wordId: number; keepWhenHidden?: () => boolean; until: number } | null>(null);
  // 因为用户正在学而暂不采用的服务器位置：用户离开学习页（交接时间过了没人接手）以后再按时间比较一次。
  // 学的过程中本机记了新位置，本地的时间就比它新，不会再用；只是练了默认词、什么都没记的，离开后用回服务器上的
  // away：页面在后台超过宽限时间时取到、先存着的（见取位置的 effect）
  const pendingServerRef = useRef<{ userId: string; state: ServerLearningState; away?: boolean } | null>(null);
  const releaseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // 页面从什么时候起在后台（在前台时为 null）。切走不久的还算在学，见 HIDDEN_GRACE_MS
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
  // 挂着的「不在学」页面数（首页、看板、复习列表）。离开学习页回到这些页面时，交接时间不用再等
  const notStudyingPagesRef = useRef(0);
  // 离开超过宽限时间再回来时重取服务器位置（由取位置的 effect 提供，见下）
  const resyncRef = useRef<(() => void) | null>(null);

  // 此刻算不算有人在本机学：交接时间过了不算；页面不在前台不算（切走以后，另一台设备上学的才是新的），
  // 练习页有作答没存上时例外（换词会把它们丢掉）
  const studyingNow = useCallback(() => {
    const studying = studyingRef.current;
    if (!studying) return null;
    if (studying.owner === null && Date.now() > studying.until) return null;
    // 在后台待久了刚回来：人离开过，这时到的服务器位置（另一台设备上的）照常采用；有作答会丢的除外
    if (Date.now() < resumedUntilRef.current && !studying.keepWhenHidden?.()) return null;
    const visible = typeof document === 'undefined' || document.visibilityState === 'visible';
    if (!visible && !studying.keepWhenHidden?.()) {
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

  // 把取回的服务器位置并进这个身份的学习位置：与「当前」会话比较，而不是请求发出时的快照：请求较慢时用户可能已经
  // 开始了新的学习或复习，旧响应不能把它覆盖回去
  // fromFetch：这是刚取回来的（false 是早先暂存、现在才拿出来比较的那份）
  const applyServerState = useCallback((uid: string, serverState: ServerLearningState, retried: boolean, fromFetch = true) => {
    const serverTime = serverState.lastUpdated ? new Date(serverState.lastUpdated).getTime() : 0;
    // 下面这些不看 prev，在更新函数外先定下来（更新函数可能被执行不止一次，里面写了存储，再读会读到自己写的）
    // 本机的时间也看共用存储里的：同一账号的另一个标签页可能刚记了更新的位置（这一页的内存里还是旧的）
    const stored = typeof window === 'undefined' ? null : loadSessionFromStorage(uid);
    const storedTime = stored?.lastUpdated ? new Date(stored.lastUpdated).getTime() : 0;
    // 第一次取到的照旧按时间比较，只有页面上有会丢的东西（填了的答案、没存上的作答、正在收尾）时也先存着
    let studying = retried ? studyingNow() : protectedStudy();
    // 页面切走以后另一台设备上才有的记录：人已经去了那台设备，不再替这一页留着（有会丢的东西除外）。
    // 不然这一页随后补记的步骤按补记那一刻算时间，会盖过那台设备更晚的进度
    const hiddenAt = typeof document !== 'undefined' && document.visibilityState !== 'visible' ? hiddenAtRef.current : null;
    if (studying && !studying.keepWhenHidden?.() && hiddenAt !== null && serverTime > hiddenAt) studying = null;
    // 回来以后等的就是这一次取到的：用过就结束（之后到的按平常算）。回来那一刻拿出来比较的暂存旧位置不算：
    // 它关了窗口的话，随后重取到的另一台设备的新位置就被当成「正在学」而存起来，不采用
    if (fromFetch) resumedUntilRef.current = 0;
    setSession(prev => {
      const localTime = prev.lastUpdated ? new Date(prev.lastUpdated).getTime() : 0;
      if (serverTime <= Math.max(localTime, storedTime)) {
        return prev;
      }
      // 重试才取到、服务器上是另一个词，而用户此刻正在本机的学习页、练习页上学着别的词：不换词，先存着。这期间各页
      // 不记学习位置，本地的时间停在旧值，服务器那份看着新，可用户正在学（可能正在练习、有作答还没存上），
      // 换掉会打断它；本机接下来记的位置会传上去，以此刻在学的为准。只是停在首页、看板，学习页还没显示出词，
      // 或页面切到了后台的，照常按时间合并。第一次请求晚到的也照旧按时间比较
      // 同一个词、服务器记的是另一步，也一样：采用了就会把页面带到那一步（见 useFollowServerMove），打断正在学的这一步
      const otherStep = Boolean(serverState.module) && serverState.module !== prev.module;
      // 服务器上这个词还没有步骤、和本机学习位置不是同一个词：采用了就会把页面带去自评页。正在学的恰好也是这个词
      // （本机没有学习位置、页面在练默认词）时同样会被带走，一样先存着
      const toSelfCheck = !serverState.module && serverState.wordId != null && serverState.wordId !== prev.wordId;
      if (studying && serverState.wordId && (serverState.wordId !== studying.wordId || otherStep || toSelfCheck)) {
        pendingServerRef.current = { userId: uid, state: serverState };
        console.log('📥 服务器上的学习位置晚到且是另一个词，先保留本机正在学的词');
        return prev;
      }
      const wordId = serverState.wordId ?? prev.wordId;
      // 复习状态只存本地。服务器上是另一个词时，说明在别处开始了别的学习，
      // 本地的复习模式不再适用
      const sameWord = wordId === prev.wordId;
      const merged: LearningSessionState = {
        ...prev,
        wordId,
        // 词形跟着词走：服务器换了词又没带词形时不能沿用本地那个词的，不然词和词形对不上还会被传上去
        word: serverState.word ?? (sameWord ? prev.word : null),
        // 步骤也跟着词走：服务器换了词又没带步骤（那边在看板选了新词、停在自评页），不能沿用本地那个词的步骤，
        // 不然这边停在旧词的练习页就直接练起新词、跳过自评（见 useFollowServerMove 的 selfCheck）
        module: serverState.module ?? (sameWord ? prev.module : null),
        // VKS 是对某个词的自评：服务器上是另一个词时不能沿用本地这个词的档位，
        // 否则新词的会话会把旧词的档位记成 initial_level（与 updateSession 的规则一致）
        vksLevel: serverState.vksLevel ?? (sameWord ? prev.vksLevel : null),
        // 推荐归属随学习位置同步：服务器较新时以它为准（另一台设备可能已从今日复习
        // 重新开始这个词，同一个词也不等于同一轮推荐）
        recommendationId: serverState.recommendationId ?? null,
        // 入口步骤（这一轮从哪一步开始）也跟着词走：换了词不能沿用上一个词的
        entryModule: sameWord ? prev.entryModule : null,
        reviewMode: sameWord ? prev.reviewMode : null,
        lastUpdated: serverState.lastUpdated ?? prev.lastUpdated
      };
      persistSessionToStorage(uid, merged);
      if (merged.wordId !== prev.wordId || merged.module !== prev.module) {
        guardIdRef.current += 1;
        const guardId = guardIdRef.current;
        const selfCheck = !sameWord && !merged.module && merged.wordId != null;
        serverMergedRef.current = { state: merged, guardId, selfCheck };
        // 要跟去自评页时，守卫里的目标步骤记成 entrance（学习位置本身仍是没有步骤）：各步骤页据此知道自己正被带走，
        // 不给新词建计时会话、字页不做单字词跳转（见 useFollowingAway）
        followGuardRef.current = {
          id: guardId, wordId: merged.wordId ?? null, module: merged.module ?? (selfCheck ? 'entrance' : null),
          until: Date.now() + FOLLOW_GUARD_MS
        };
      }
      console.log('📥 学习进度已从服务器恢复');
      return merged;
    });
  }, [studyingNow, protectedStudy]);

  // Keep userIdRef in sync
  useEffect(() => {
    userIdRef.current = userId;
    // 切换身份（登录、开发期换测试用户）时，丢弃上一个身份尚未发出的保存
    if (saveTimerRef.current) {
      clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    pendingSaveRef.current = null;
  }, [userId]);

  // Load from localStorage on user switch, then async-fetch from backend
  useEffect(() => {
    // 身份尚未确定（首帧）时不加载；hydrated 保持 false，追踪器等它就绪才创建
    if (!userId) return;
    const localSession = loadSessionFromStorage(userId);
    setSession(localSession);
    setHydratedFor(userId);
    // 这个身份上一轮的「恢复完、取到了」不算数：身份往返（访客 → 账号 → 访客）时它们可能还停在这个身份上，
    // 这一轮的服务器位置还没取回，各页就当作取到了开始写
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

    // 这一轮作废（换了身份、组件卸载）以后，在途的请求回来、定时器到点都不能再改状态。只核对身份拦不住：
    // 身份往返（访客 → 账号 → 访客）时 userIdRef 又等于这个身份，上一轮的旧响应会被当成这一轮取到的
    let cancelled = false;

    // 服务器状态取回、失败或 3 秒仍无响应，都算恢复完：不能让追踪一直等下去
    let finished = false;
    const finishRestore = () => {
      if (cancelled || finished || userIdRef.current !== userId) return;
      finished = true;
      setRestoredFor(userId);
    };
    const restoreTimer = setTimeout(finishRestore, 3000);

    // 没取到（断网、后端出错）就隔一阵再取，越往后隔得越久，联网时立刻再取。各页要等服务器位置
    // 取到了才写学习位置，不重试的话，打开时断一下网，这次就再也不记学到了哪一步
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    let failures = 0;
    let loading = false;
    // 请求在途时又该取了（联网、回到前台）：等它结束，失败的话马上再取一次，不等退避
    let again = false;
    // 取到过以后，离开超过宽限时间又回来而再取的（见 resync）
    let resyncing = false;
    // 取到了就不再取，除非离开一阵回来（resync）。监听一直挂着：重取失败以后，联网、回前台照样立刻再取
    let loaded = false;
    // 这一次回前台已经发过请求了（切到后台时复位）：同一次回前台的另一个触发（两个 visibilitychange 监听各触发一次）
    // 不再发，也不算「又该取了」，不然那个请求一失败就马上连发第二次、退避还跳一级（同 App）
    let returnFetched = false;
    // 离开一阵回来时，在途的是离开前发出的请求：它取到的可能是离开期间的旧位置，成功了也要再取一次（见 resync）
    let refetchAfter = false;
    // 回前台时有请求在途（离开前发出的），这次回来就等它：它结束后马上再取的那一次算这次回来发的（切到后台时复位）
    let returnWaiting = false;

    const scheduleRetry = () => {
      failures += 1;
      retryTimer = setTimeout(() => load(), Math.min(60_000, 5_000 * 2 ** (failures - 1)));
    };
    const load = (fromReturn = false) => {
      if (cancelled || loaded) return;
      if (fromReturn && returnFetched) return;
      if (loading) {
        again = true;
        if (fromReturn) returnWaiting = true;
        return;
      }
      // 共用凭证代表的已经不是这个身份（别的标签页换了号，本页盖着提示层）：请求会带着别人的凭证，后端只会拒绝。
      // 不发，过一阵再看（那边换回原来的账号时接着取）
      if (!isIdentityCurrent(userId)) {
        if (retryTimer) clearTimeout(retryTimer);
        scheduleRetry();
        return;
      }
      loading = true;
      if (fromReturn) returnFetched = true;
      // 失败过以后重取到的、离开一阵回来再取的：这时可能已经过了好一阵，用户在本机学着本地的那个词
      const retried = failures > 0 || resyncing;
      if (retryTimer) {
        clearTimeout(retryTimer);
        retryTimer = null;
      }
      let failed = false;
      let refetch = false;
      fetchLearningState(userId)
        .then(serverState => {
          // 请求期间换了身份或这一轮已作废：这是别人的、或上一轮的数据，丢弃
          if (cancelled || userIdRef.current !== userId) return;
          // 离开前发出、回来以后才到的：是离开期间的旧快照，不用，接着再取一次（同 App）。用了的话可能先把页面带走，
          // 随后取到的新位置反而跟不过去；还没取到过的，也不能凭它就当作取到了（见下）
          const stale = refetchAfter;
          refetchAfter = false;
          again = false;
          resyncing = stale;
          loaded = !stale;
          refetch = stale;
          // 退避从头算：之后离开一阵回来再取失败时，等 5 秒而不是接着上次的 40、60 秒
          failures = 0;
          // 各页要等取到了才记学习位置：旧的这份不算，提前放开的话，页面按「现在」记下本机这一步，随后重取到的
          // 另一台设备的位置反而显得旧、被丢掉
          if (stale) return;
          // 先前暂存的服务器位置作废：服务器上的位置只往前走，刚取到的不会比它旧（这一份是否暂存，下面重新判断）
          if (pendingServerRef.current?.userId === userId) pendingServerRef.current = null;
          setServerStateFor(userId);
          if (!serverState || (!serverState.wordId && !serverState.module)) {
            return; // Server has no data, keep local
          }
          // 页面在后台已经超过宽限时间（退避重试、联网时取到的）：回来时一定会重取（见回前台的处理），这一份先存着、
          // 不并进来。并进来会在后台就把页面带走（例如带去看板），回来以后重取到的最新位置反而跟不过去（跟随只从
          // 学习步骤页发生；同宽限定时器、同 App）。重取到了以新的为准；没取到就留着，离开学习页时照旧再比较。
          // 这期间这一页自动补记的步骤只记本机（见 updateSession）。页面上有会丢的东西的照旧（下面也是先存着、不跳）；
          // 停在首页、看板这类不在学的页面上的也照旧并进来（这些页面不跟着跳，见 useFollowServerMove）
          const hiddenAt = document.visibilityState !== 'visible' ? hiddenAtRef.current : null;
          if (hiddenAt !== null && Date.now() - hiddenAt > HIDDEN_GRACE_MS && notStudyingPagesRef.current === 0 && !protectedStudy()) {
            pendingServerRef.current = { userId, state: serverState, away: true };
            return;
          }
          applyServerState(userId, serverState, retried);
        })
        .catch(err => {
          if (cancelled) return;
          // 失败了：下面马上再取或按退避再取，取到的都是回来以后的
          refetchAfter = false;
          console.warn('Failed to fetch learning state from server:', err);
          failed = true;
        })
        .finally(() => {
          loading = false;
          clearTimeout(restoreTimer);
          finishRestore();
          if (cancelled) return;
          // 马上再取的：这次回来等的就是它的话，算这次回来发的（同一次回来的另一个触发不再发）
          const asReturn = returnWaiting;
          returnWaiting = false;
          if (refetch) {
            load(asReturn);
            return;
          }
          if (!failed) return;
          if (again) {
            again = false;
            failures += 1;
            load(asReturn);
          } else {
            scheduleRetry();
          }
        });
    };
    // 联网、回到前台都立刻再取（没取到时；同 App 回前台）：不等退避的定时器
    const loadWhenOnline = () => load();
    const loadWhenVisible = () => {
      if (document.visibilityState === 'visible') load(true);
      // 又切走了：下一次回前台是另一回事
      else {
        returnFetched = false;
        returnWaiting = false;
      }
    };
    window.addEventListener('online', loadWhenOnline);
    document.addEventListener('visibilitychange', loadWhenVisible);
    // 已经取到过的，离开超过宽限时间再回来也再取一次：离开的这段时间里另一台设备可能学了别的。按重取处理：
    // 页面上有会丢的东西就先存着，其余按时间比较（同 App）。取到就停；失败了照常退避重试
    const resync = () => {
      if (cancelled) return;
      // 在途的是离开前发出的（这次回来还没发过）：它结束后再取一次
      if (loading && !returnFetched) refetchAfter = true;
      if (loaded) {
        loaded = false;
        resyncing = true;
      }
      load(true);
    };
    resyncRef.current = resync;
    load();
    return () => {
      cancelled = true;
      clearTimeout(restoreTimer);
      if (retryTimer) clearTimeout(retryTimer);
      window.removeEventListener('online', loadWhenOnline);
      document.removeEventListener('visibilitychange', loadWhenVisible);
      if (resyncRef.current === resync) resyncRef.current = null;
    };
  }, [userId, applyServerState, protectedStudy]);

  // Debounced save to backend
  const syncToBackend = useCallback((state: LearningSessionState) => {
    if (saveTimerRef.current) {
      clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    // 入队时就定下身份：若等到触发时再读，1 秒内切换了身份，旧身份的学习位置
    // 就会写到新身份名下
    const uid = userIdRef.current;
    if (!uid) return;
    // 这个位置记下的时刻和顺序号：真正发出时告诉服务器它是多久以前、第几次记下的。排在慢请求后面、或手机挂起后才发出的，
    // 服务器上已经有另一台设备更晚记下的位置就不写，免得旧位置盖掉新进度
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
      // 共用凭证代表的已经不是这个身份（别的标签页换了账号）：请求会带着那个账号的凭证，后端也会拒绝，不发。
      // 排在前一个保存后面的，真正发出前再核对一次：排队期间也可能换了
      if (!isIdentityCurrent(uid)) return;
      saveChainRef.current = saveChainRef.current.then(async () => {
        if (!isIdentityCurrent(uid)) return;
        await saveLearningState(uid, {
          wordId: state.wordId,
          word: state.word,
          module: state.module,
          vksLevel: state.vksLevel,
          recommendationId: state.recommendationId ?? null
        }, origin);
        console.log('📤 学习进度已同步到服务器');
      }).catch(err => {
        console.warn('Failed to save learning state to server:', err);
      });
    };
    pendingSaveRef.current = send;
    // 页面在后台就不等：手机浏览器会冻结后台页面的定时器，要等回来才跑。那时才发的这份旧位置会盖掉这期间
    // 另一台设备记下的新位置（同 App）
    if (typeof document !== 'undefined' && document.visibilityState !== 'visible') {
      send();
      return;
    }
    saveTimerRef.current = setTimeout(send, 1000); // Debounce 1 second
  }, []);

  const updateSession = useCallback((partial: Partial<LearningSessionState>) => {
    setSession(prev => {
      // 刚并进来的服务器位置换了词或步骤、步骤页还没跟过去：还挂着的这一页按自己的步骤记，会把另一台设备上的进度
      // 退回去（服务器位置和「已取到」同一次渲染到达时，步骤页的 effect 比发出 serverMove 的 effect 先跑），不记
      const guard = followGuardRef.current;
      if (
        guard && Date.now() < guard.until && partial.lastUpdated === undefined &&
        (prev.wordId ?? null) === guard.wordId && partial.module !== undefined && partial.module !== guard.module &&
        (partial.wordId === undefined || partial.wordId === guard.wordId)
      ) {
        return prev;
      }
      const timestamp = partial.lastUpdated ?? new Date().toISOString();
      // 丢掉值为 undefined 的键：展开运算符会让显式的 undefined 覆盖掉已有值，
      // 复习/推荐入口传 { vksLevel: undefined } 时会把用户的 VKS 自评抹成 null，
      // 学习会话的 initial_level 于是又全写成 NULL。要清空请显式传 null。
      const defined = Object.fromEntries(
        Object.entries(partial).filter(([, value]) => value !== undefined)
      ) as Partial<LearningSessionState>;
      // VKS 是对「某个词」的自评。换到另一个词却没给新自评时（推荐/复习入口），
      // 不能沿用上一个词的档位，否则新词的 initial_level 会记成旧词的。
      if (
        defined.wordId !== undefined &&
        defined.wordId !== prev.wordId &&
        defined.vksLevel === undefined
      ) {
        defined.vksLevel = null;
      }
      // 推荐也是针对某个词的：换词却没说是照哪条推荐时，不再算照原推荐在学
      if (
        defined.wordId !== undefined &&
        defined.wordId !== prev.wordId &&
        defined.recommendationId === undefined
      ) {
        defined.recommendationId = null;
      }
      // 什么都没变（页面加载时写回同一个词、同一个模块）就什么也不做：刷新时间戳会让
      // 稍后返回的、另一台设备上更新的服务器状态被当成旧的丢掉，还多发一次同步
      const unchanged = partial.lastUpdated === undefined && Object.entries(defined).every(
        ([key, value]) => JSON.stringify(value) === JSON.stringify(prev[key as keyof LearningSessionState] ?? null)
      );
      if (unchanged) {
        return prev;
      }
      // 只改本机字段（复习模式、今天复习过的词）：不是学习位置的变化，不刷新时间、不上传。
      // 刷新了的话，本机的旧位置会被当成比服务器新，另一台设备上的新进度随后到了也被丢掉，还会被这份旧位置覆盖
      // 按实际变了的字段判断：一起传进来但没变的（例如词页修入口步骤时带着的同一个 module）不算
      const changedKeys = Object.keys(defined).filter(
        key => JSON.stringify(defined[key as keyof LearningSessionState]) !== JSON.stringify(prev[key as keyof LearningSessionState] ?? null)
      );
      const localOnly = partial.lastUpdated === undefined && changedKeys.every(key => LOCAL_ONLY_KEYS.has(key));
      // 页面在后台，而暂存着另一台设备在这一页切走以后才记下的位置（这一页有会丢的东西，没换过去）：这一页自动补记的
      // 步骤只记在本机，不刷新时间、不上传。回到前台（人回来了）再补传；没回来就以那台设备的为准
      const pending = pendingServerRef.current;
      const hiddenAt = typeof document !== 'undefined' && document.visibilityState !== 'visible' ? hiddenAtRef.current : null;
      const pendingTime = pending?.state.lastUpdated ? new Date(pending.state.lastUpdated).getTime() : 0;
      // 在后台超过宽限时间时取到、先存着的那份（见取位置的 effect）比本机这份新：也一样。它可能是切走以前记下的（例如
      // 一直没取到、切走以后才第一次取到，这一页这时才补记自己的步骤），按「现在」上传就会把它盖掉
      const prevTime = prev.lastUpdated ? new Date(prev.lastUpdated).getTime() : 0;
      const deferred = !localOnly && partial.lastUpdated === undefined && hiddenAt !== null &&
        pending !== null && pending.userId === userIdRef.current &&
        (pendingTime > hiddenAt || (pending.away === true && pendingTime > prevTime));
      const next: LearningSessionState = {
        ...prev,
        ...defined,
        lastUpdated: localOnly || deferred ? prev.lastUpdated : timestamp
      };
      // 身份确定前（首帧）各页的 updateSession 只改内存，不落盘也不上报；
      // 身份确定后加载的会话会覆盖它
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
    // Also clear on server
    saveChainRef.current = saveChainRef.current.then(async () => {
      if (!isIdentityCurrent(userId)) return;
      await saveLearningState(userId, {
        wordId: null,
        word: null,
        module: null,
        vksLevel: null,
        recommendationId: null
      });
    }).catch(err => {
      console.warn('Failed to clear learning state on server:', err);
    });
  }, [userId]);

  // 暂存的服务器位置：此刻没人在学（离开了学习页，或切到后台超过宽限时间）就按时间比较一次
  const tryApplyPending = useCallback(() => {
    const pending = pendingServerRef.current;
    if (!pending || studyingNow()) return;
    pendingServerRef.current = null;
    if (pending.userId === userIdRef.current && isIdentityCurrent(pending.userId)) applyServerState(pending.userId, pending.state, true, false);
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

  // 回来以后用户动了（点、触摸、按键、滚动、后退前进）：在接着学，回来的窗口结束，迟到的服务器位置不再把人带走
  useEffect(() => {
    const onActivity = () => {
      resumedUntilRef.current = 0;
    };
    // 滚轮、触控板滚动只有 wheel；读屏器的点击只有 click；浏览器的后退前进只有 popstate
    const events = ['pointerdown', 'keydown', 'click', 'wheel'] as const;
    events.forEach(name => document.addEventListener(name, onActivity, { capture: true, passive: true }));
    window.addEventListener('popstate', onActivity);
    return () => {
      events.forEach(name => document.removeEventListener(name, onActivity, { capture: true }));
      window.removeEventListener('popstate', onActivity);
    };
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

  // 记下页面切到后台的时刻；在后台待过宽限时间还没回来，再看暂存的服务器位置
  useEffect(() => {
    const onVisibility = () => {
      if (graceTimerRef.current) {
        clearTimeout(graceTimerRef.current);
        graceTimerRef.current = null;
      }
      if (document.visibilityState === 'visible') {
        const hiddenAt = hiddenAtRef.current;
        hiddenAtRef.current = null;
        // 在后台待过了宽限时间：手机上后台的定时器可能根本没跑，回来这一刻补做到期的检查
        if (hiddenAt !== null && Date.now() - hiddenAt > HIDDEN_GRACE_MS) {
          // 页面上有会丢的东西就不开这个窗口：回来以后交完这道题，迟到的位置也不该把练习换掉
          if (!studyingRef.current?.keepWhenHidden?.()) resumedUntilRef.current = Date.now() + RESUME_SYNC_MS;
          // 离开得久，另一台设备可能接着学了：重取一次。后台只记在本机的步骤也不再按「现在」补传：和没有这种步骤的
          // 受保护页面一样不刷时间，留着它原来的时间和重取到的那份比（离开不满宽限时间的才按「人回来接着用」补传，同 App）。
          // 暂存的服务器位置是离开前取到的，这时先不拿出来：它可能先把页面带走，随后重取到的最新位置反而跟不过去。
          // 重取到了就以新的为准（见取位置的 effect）；没取到就留着，离开学习页时照旧再比较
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
      // 切走：防抖中的保存立刻发出，不等回来（见 syncToBackend）
      pendingSaveRef.current?.();
      // 又切走了：上一次回来的窗口作废，这一次按宽限时间算
      resumedUntilRef.current = 0;
      hiddenAtRef.current = Date.now();
      graceTimerRef.current = setTimeout(() => {
        graceTimerRef.current = null;
        // 回来时会重取（见上）：暂存的那份是离开前取到的，这时拿出来可能先把页面带走，回来以后取到的最新位置反而
        // 跟不过去。留给回来以后的重取决定（同 App）
        if (!resyncRef.current) tryApplyPending();
      }, HIDDEN_GRACE_MS + 100);
    };
    if (document.visibilityState !== 'visible') hiddenAtRef.current = Date.now();
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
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
    // 再看暂存的服务器位置
    studyingRef.current = { ...studyingRef.current, owner: null, keepWhenHidden: undefined, until: Date.now() + STUDY_HANDOVER_MS };
    if (releaseTimerRef.current) clearTimeout(releaseTimerRef.current);
    // 已经在首页、看板这类页面上了（先挂上了新页、后卸载旧页）：不用等交接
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

  // Cleanup timer on unmount
  useEffect(() => {
    return () => {
      if (saveTimerRef.current) {
        clearTimeout(saveTimerRef.current);
      }
      pendingSaveRef.current = null;
      if (releaseTimerRef.current) {
        clearTimeout(releaseTimerRef.current);
      }
      if (guardTimerRef.current) {
        clearTimeout(guardTimerRef.current);
      }
    };
  }, []);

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
      wordId: session.wordId ?? null, selfCheck: pendingMove.selfCheck
    }));
    // 跟随组件没处理到（跳转一直没结束）：守卫到点也解除，并让各页重新看（建计时会话、单字词分流）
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
    // 新身份的会话还没读出来时给默认值，不把上一个身份的会话交出去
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
    followEpoch
  }), [session, hydrated, restored, serverStateLoaded, updateSession, clearSession, markStudying, enterNotStudyingPage, serverMove, settleServerMove, followTarget, followEpoch]);

  return (
    <LearningSessionContext.Provider value={value}>
      {children}
    </LearningSessionContext.Provider>
  );
};

const localDateKey = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

/** 今天已复习过的词；记录不是今天的就视为空 */
export const reviewedToday = (session: LearningSessionState): number[] =>
  session.reviewDate === localDateKey() ? session.reviewedWordIds ?? [] : [];

export const todayReviewKey = localDateKey;

/** 学完一个词之后去哪：复习模式回到复习列表，否则去学习看板 */
export const afterWordRoute = (session: LearningSessionState) =>
  session.reviewMode ? '/today-review' : '/learning-dashboard';

export const useLearningSession = () => {
  const context = useContext(LearningSessionContext);
  if (!context) {
    throw new Error('useLearningSession must be used within LearningSessionProvider');
  }
  return context;
};

/**
 * 学习页、练习页登记「用户正在这一页学这个词」：词（或题）已经显示出来、页面也确实被看到了才算，
 * 后台打开、从没被切到前台的标签页不算。离开页面、换词时撤销
 */
export const useStudyingMark = (wordId: number | null, keepWhenHidden?: () => boolean) => {
  const { markStudying, hydrated } = useLearningSession();
  const ownerRef = useRef({});
  // 用最新的回调，不因为每次渲染换了函数就重新登记
  const keepRef = useRef(keepWhenHidden);
  keepRef.current = keepWhenHidden;
  useEffect(() => {
    const owner = ownerRef.current;
    // 这个身份的学习位置还没读出来（刚打开、刚换了身份）时不登记，读出来以后再登记：换身份时上层会清掉登记，
    // 新旧身份的页面上恰好是同一个词（都是默认的 1 号词）时词号不变，不看这个就不会再登记
    if (wordId === null || !hydrated) {
      markStudying(owner, null);
      return;
    }
    const keep = () => Boolean(keepRef.current?.());
    const mark = () => {
      if (document.visibilityState === 'visible') markStudying(owner, wordId, keep);
    };
    mark();
    document.addEventListener('visibilitychange', mark);
    return () => {
      document.removeEventListener('visibilitychange', mark);
      markStudying(owner, null);
    };
  }, [wordId, markStudying, hydrated]);
};

/**
 * 首页、看板、复习列表这类「不在学」的页面：挂上时，刚离开的学习页不用再等交接时间，暂存的服务器位置马上按时间比较
 */
export const useNotStudyingPage = () => {
  const { enterNotStudyingPage } = useLearningSession();
  useEffect(() => enterNotStudyingPage(), [enterNotStudyingPage]);
};

const STEP_MODULES = new Set(['character', 'word', 'collocation', 'sentence', 'exercise']);

/**
 * 这一页（某个词的某一步）正在被带去另一步：服务器位置刚并进来、跟随组件还没跳过去。这期间这一页不建计时会话
 * （跳走时会多出一条极短、按完成结束的会话），字页也不做单字词跳转（会和跟随的跳转抢）。不在 Provider 里时为 false
 */
export const useFollowingAway = (wordId: number | null | undefined, module: string) => {
  const context = useContext(LearningSessionContext);
  if (!context || !STEP_MODULES.has(module) || wordId == null) return false;
  const target = context.followTarget();
  return Boolean(target && target.wordId === wordId && target.module && target.module !== module);
};
