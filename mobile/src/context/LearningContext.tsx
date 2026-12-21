// 源文件：src/context/LearningContext.tsx（网页版）。RN 版：凭证用 SecureStore，
// guest id 用 AsyncStorage；去掉 UserSwitcher / 开发期测试用户（App 不需要）。
import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { Alert, AppState, View } from 'react-native';
import { ensureGuestId, isGuestId, isGuestIdSaved, persistUnsavedGuestId, resetGuestId, takeTemporaryGuestIdThisRun } from '@/lib/guestIdentity';
import { withTimeout } from '@/lib/withTimeout';
import { AUTH_CLEAR_PENDING_KEY, KEYCHAIN_STEP_TIMEOUT_MS, LOCAL_STEP_TIMEOUT_MS, removeAuthKeys, setLocalWithRetry } from '@/lib/storage';
import { clearLocalPosition } from '@/lib/learningPositionStore';
import { waitForSignIns } from '@/lib/signInPersistence';
import { dismissSignInNotice } from '@/lib/signInNotice';
import { resolveStartupIdentity, type StartupNotice } from '@/lib/startupIdentity';
import { getDefaultApiBaseUrl, setApiBaseUrl as setApiBaseUrlOverride } from '@/lib/apiClient';
import { authenticatedFetch, registerUnauthorizedHandler } from '@/lib/authClient';
import { flushOutboxLater, holdFlushesUntil, markIdentityVerified } from '@/lib/answerOutbox';
import { beginAuthTransition, getActiveAuthUserId, getAuthEpoch, getLastSignInUserId, getSessionToken, getSignInCount, isAuthTransitioning, setActiveAuthUserId, setInMemorySession, setStoredTokenIgnored, subscribeAuthState } from '@/lib/authHeaders';
import { createUnauthorizedRecheck } from '@/lib/unauthorizedRecheck';

interface ClearAuthOptions {
  /**
   * 只清这一次登录：记下登录失效时的登录次数（getSignInCount）。之后又登录过（同一账号也算）就不清，
   * 失效的是之前那次登录的凭证，新登录的不能删（见 clearExpiredAuth）
   */
  ifNoSignInSince?: number;
  /** 是否同时轮换新的访客 ID（永久删号时启用，避免退回已合并或残留的旧访客态） */
  rotateGuest?: boolean;
  /** 可选：同时清掉指定用户的本地学习位置镜像 */
  clearLocalUserId?: string;
}

interface LearningContextValue {
  /** 当前身份：登录账号 id，或未登录访客的 guest id。首帧为空（异步读存储）。 */
  userId: string;
  setUserId: (id: string) => void;
  apiBaseUrl: string;
  setApiBaseUrl: (url: string) => void;
  resetApiBaseUrl: () => void;
  /** 退出登录 / 删除账号后清空本地凭证并退回访客身份 */
  clearAuth: (options?: ClearAuthOptions) => Promise<void>;
  /** 处理登录失效（expiredToken）：退回访客，但期间又登录了就不动（新登录的凭证不能删） */
  clearExpiredAuth: () => Promise<void>;
  /**
   * 运行中发现登录失效（401、回前台校验）的那个凭证：不当场退回访客，由 ExpiredSignInAlert 问学习者
   * 重新登录还是以访客继续（同网页）。当场退回会清掉练习页没存上的作答，之后学的也都记在访客名下
   */
  expiredToken: string | null;
}

const LearningContext = createContext<LearningContextValue | undefined>(undefined);

// 进行中的退出清理，所有 Provider 共用：重新挂载以后再退出，排在前一个 Provider 那次清理后面做（各排各的话，两次清理
// 交错，都看见对方改了认证代次、都以为期间有人登录了，都不换成访客，留下没有凭证的账号身份）
const sharedClearAuth: { current: Promise<void> | null } = { current: null };

// 退出、删号后读访客 ID 最多等这么久（同启动时的时限）
const GUEST_ID_TIMEOUT_MS = 8_000;
// 校验时读钥匙串里的凭证最多等这么久（同发请求时读凭证的时限）
const TOKEN_READ_TIMEOUT_MS = 10_000;

/**
 * 启动时钥匙串里可能有账号却没读出来（卡住、出错），或者访客 ID 没存住：告诉学习者（不说的话，登录着的人会以为还在账号里，
 * 学的都记到访客名下，之后登录也不会并进账号；访客 ID 没存住的，重启后这次学的就找不回了）。用系统提示框：这时还没有
 * 别的提示框开着；万一被丢掉，也只是少了这句提示
 */
// 这次运行已经提示过的（同一个访客 ID 的同一种提示只说一次）
const shownNotices = new Set<string>();

const showIdentityNotice = (notice: StartupNotice, guestId: string) => {
  const key = `${notice}:${guestId}`;
  if (notice === 'none' || shownNotices.has(key)) return;
  shownNotices.add(key);
  if (notice === 'sign-in') {
    Alert.alert(
      'Your sign-in didn’t load',
      'This phone couldn’t load your saved sign-in, so you’re studying as a guest for now. '
        + 'If you were signed in, close and reopen the app to try again. '
        + 'What you study as a guest won’t be added to your account.',
    );
  } else if (notice === 'progress') {
    Alert.alert(
      'Your progress may not be kept',
      'This phone couldn’t save your data, so what you study now may be lost when the app closes. '
        + 'Close and reopen the app to try again.',
    );
  } else if (notice === 'sign-in-and-progress') {
    Alert.alert(
      'Your data didn’t load',
      'This phone couldn’t load your saved data, so you’re using a temporary guest profile for now. '
        + 'What you study now may be lost when the app closes, and it won’t be added to your account. '
        + 'If you were signed in, close and reopen the app to try again.',
    );
  }
};

/**
 * 退出（含登录失效退回访客）时钥匙串里的凭证没删掉，「下次启动先删」的记号也没确知存上：这次已经是访客，
 * 但下次打开可能又是登录着的（共用设备上要知道）。只提示，记号的写入还在后台接着做。
 * 退回的访客 ID 也没存住时（progressGuestId）合成一条说：iOS 上一个系统提示框开着时，紧接着弹的会被丢掉
 */
const showSignOutUnsavedNotice = (progressGuestId: string | null) => {
  // 进度那句同一个访客 ID 只说一次（同 showIdentityNotice）
  const progressKey = progressGuestId ? `progress:${progressGuestId}` : null;
  const withProgress = progressKey !== null && !shownNotices.has(progressKey);
  if (withProgress) shownNotices.add(progressKey);
  Alert.alert(
    'Sign-out not fully saved',
    'This phone couldn’t remove your saved sign-in. If the app opens signed in next time, sign out again from the Account page.'
      + (withProgress ? ' This phone also couldn’t save your data, so what you study now may be lost when the app closes.' : ''),
  );
};

const VALIDATE_THROTTLE_MS = 60_000;
// 业务请求 401 后没问出结论（网络、钥匙串一时出错）时，过多久再问
const RECHECK_AFTER_401_MS = 15_000;
// 打开 App 这么久以内、学习者还没碰过屏幕时，启动校验发现失效就直接退回访客：还没开始学，没有要保护的
const STARTUP_SILENT_MS = 3_000;

export const LearningProvider: React.FC<React.PropsWithChildren<{}>> = ({ children }) => {
  const [userId, setUserIdState] = useState<string>('');
  const [apiBaseUrl, setApiBaseUrlState] = useState<string>(getDefaultApiBaseUrl());
  // 上次拿到服务器校验答复的时间（回前台复验按它节流）；只在收到答复后记：离线启动没校验成，联网后回前台要立刻再校
  // 按身份和认证代次记：换了账号、同一账号重新登录以后，上一次的校验时间不能替新凭证节流
  const lastValidatedRef = useRef<{ owner: string | null; epoch: number; at: number }>({ owner: null, epoch: -1, at: 0 });
  // 正在进行的校验（按身份和认证代次）：同一身份回前台、启动同时触发时共用一次
  // mark：开始时这个身份收到过几次 401（401 后的重问复用这次校验时按它判断，见 unauthorizedRecheck）
  const validatingRef = useRef<{ key: string; run: Promise<boolean>; mark: number } | null>(null);
  // 401 后的重问（见下面的 effect）：每次校验的结论都告诉它（回前台复验问出了结论，它排着的重问就不用了）
  const recheckRef = useRef<ReturnType<typeof createUnauthorizedRecheck> | null>(null);
  const launchedAtRef = useRef(Date.now());
  const touchedRef = useRef(false);
  const [expiredToken, setExpiredToken] = useState<string | null>(null);
  const expiredTokenRef = useRef<string | null>(null);
  // 记下登录失效时的登录次数：失效提示的清理只针对那一次登录
  const expiredSignInsRef = useRef(0);
  const settleExpired = useCallback(() => {
    expiredTokenRef.current = null;
    setExpiredToken(null);
  }, []);

  const updateActiveUser = useCallback((nextId: string) => {
    setActiveAuthUserId(nextId);
    setUserIdState(nextId);
    // 本机重新登录（换了凭证）：过期提示收起
    settleExpired();
  }, [settleExpired]);

  const runClearAuth = useCallback(async (options?: ClearAuthOptions) => {
    // 进入认证过渡期：立刻作废所有在途旧 tracker，并阻止清理中途新建的旧身份 tracker 携带访客头发送请求
    const endTransition = beginAuthTransition();
    // 开始清理时的认证代次：清理期间别处做了身份切换（登录失效后跳到登录页、清理还卡在读访客 ID 时就重新登录了，
    // 同一个账号也算），清理完不能再把身份换成访客，不然界面是访客、请求头带着刚登录的凭证。清理自己在这之后不改代次
    const epochAtStart = getAuthEpoch();
    const signInsAtStart = getSignInCount();
    try {
      setInMemorySession(null, null);
      // 期间没有别处的身份切换（登录、注册）：清理的结果才算数
      const stillOurs = () => getAuthEpoch() === epochAtStart;
      // 每删一项之前也核对：期间登录了的，后面的就是新凭证了，不能再删。
      // 钥匙串卡住（一直不返回）时不能一直停在退出中：过了时限按没删掉处理（下面记待清理记号，下次启动先删）；
      // 卡住的那次删除迟到完成后也不再接着删后面几项
      let removeTimedOut = false;
      // token 或账号 ID 确认删掉了：没删完也不能恢复登录（下次启动要同时读到这两项，见 startupIdentity），不用提示没退干净
      let cannotRestore = false;
      const removed = await withTimeout(
        removeAuthKeys(() => stillOurs() && !removeTimedOut, key => {
          if (key === 'session_token' || key === 'user_id') cannotRestore = true;
        }),
        KEYCHAIN_STEP_TIMEOUT_MS,
        'Keychain did not respond',
      ).catch(() => {
        removeTimedOut = true;
        return false;
      });
      // 凭证没删掉、待清理记号也没确知写上：下次打开可能又是登录着的，退回访客以后告诉学习者
      // （到那时记号已经写上了的不说：过了时限以后写入还在接着做）
      let signOutUnsaved = false;
      let markConfirmed = false;
      if (!removed && stillOurs()) {
        // 钥匙串里的凭证没删掉：本次运行不再读它，下次启动先重删（否则界面是访客，请求还带着旧账号）。
        setStoredTokenIgnored(true);
        // 本机存储卡住时也不一直停在退出中（这次已经不读钥匙串了）：过了时限照常退回访客，写入接着在后台做完、出错照样重试。
        // 开始了新的登录就不再重试：迟到写上的记号会让下次启动删掉新登录的凭证（已经排上的那次在新登录的写入前面，不要紧）
        const mark = setLocalWithRetry(AUTH_CLEAR_PENDING_KEY, '1', () => getSignInCount() === signInsAtStart)
          .then(ok => {
            if (ok) markConfirmed = true;
            return ok;
          });
        const marked = await withTimeout(
          mark,
          LOCAL_STEP_TIMEOUT_MS,
          'Local storage did not respond',
        ).catch(() => false);
        signOutUnsaved = !marked;
      }
      // 删凭证期间又登回了同一个账号：它在本机的学习位置不清（新登录可能已经写了它）；登的是别的账号就照样清，同账号页。
      // 比的是正在登录的那个账号（登录还在写凭证时，生效的身份还没换过来）
      const signedInAs = getSignInCount() !== signInsAtStart ? getLastSignInUserId() : getActiveAuthUserId();
      if (options?.clearLocalUserId && (stillOurs() || signedInAs !== options.clearLocalUserId)) {
        // 这个账号在本机的学习位置和还没传上的保存（排在学习位置的存储链上，前面没写完的不会再写回来）
        await clearLocalPosition(options.clearLocalUserId);
      }
      // 删凭证、清本机位置期间别处登录了：不再读写访客 ID
      if (!stillOurs()) return;
      // 读访客 ID 一直不回来（存储卡住）时不能一直停在身份切换中：过了时限按读不出处理，用这次在用的访客 ID（没有就临时的）
      // 期间别处做了身份切换的，到时限也不再定临时 ID（访客 ID 的状态不动）
      const nextGuestId = options?.rotateGuest
        ? await resetGuestId()
        : await withTimeout(ensureGuestId(), GUEST_ID_TIMEOUT_MS, 'Guest ID did not load')
          .catch(() => (stillOurs() ? takeTemporaryGuestIdThisRun() : null));
      if (!stillOurs() || !nextGuestId) return;
      // 先写入最终访客身份再解除过渡态并提交 React 状态（全程无 await），
      // 确保过渡态解除通知发出瞬间凭证、activeAuthUserId 与 authEpoch 已完全一致
      setActiveAuthUserId(nextGuestId);
      endTransition();
      setUserIdState(nextGuestId);
      settleExpired();
      // 已经是访客了：登录没保存好的提示（「这次已经登录」）过时，收起
      dismissSignInNotice();
      // 退回的访客 ID 没确知存进存储（读访客 ID 卡住用了临时的、写不进）：告诉学习者这次学的可能保不住
      // （启动时校验发现登录失效、静默退回访客的也走这里）
      // 两样都要说时合成一条（iOS 上紧接着弹的第二个系统提示框会被丢掉）
      const progressUnsaved = !isGuestIdSaved(nextGuestId);
      if (signOutUnsaved && !markConfirmed && !cannotRestore) showSignOutUnsavedNotice(progressUnsaved ? nextGuestId : null);
      else if (progressUnsaved) showIdentityNotice('progress', nextGuestId);
    } finally {
      endTransition();
    }
  }, [settleExpired]);

  const clearAuth = useCallback((options?: ClearAuthOptions): Promise<void> => {
    const hasExtraCleanup = Boolean(options?.rotateGuest || options?.clearLocalUserId);
    // 自动过期清理（401 / validateCurrentToken）共享同一次 single-flight Promise，避免并发重叠清理
    if (!hasExtraCleanup && sharedClearAuth.current) {
      return sharedClearAuth.current;
    }
    const prev = sharedClearAuth.current;
    const signInsAtCall = options?.ifNoSignInSince ?? getSignInCount();
    let task!: Promise<void>;
    task = (async () => {
      try {
        if (prev) {
          try {
            await prev;
          } catch {
            // 前一次清理异常不影响本次显式清理继续执行
          }
        }
        // 正在保存的登录先做完：和它同时删钥匙串，会把刚写进去的新凭证删掉（它写凭证期间不改认证代次，清理自己看不出来）。
        // 注册后换新访客 ID 的也等它做完：它结束过渡会改认证代次，落在清理中途的话，清理以为期间换了身份、停在半路
        // （凭证删了，身份还是账号）
        await waitForSignIns();
        if (getSignInCount() !== signInsAtCall) {
          // 排队等前一次清理期间又登录了（同一账号也算）：这次退出针对的是之前那次登录，新登录的凭证和身份都不动。
          // 先让出清理队列：新账号这时被发现登录失效的话，它的清理、提示不能被这次没做的退出挡住
          if (sharedClearAuth.current === task) sharedClearAuth.current = null;
          // 原账号留在本机的学习位置照样清掉；登回的是同一个账号就不清（新登录可能已经写了它），同账号页。
          // 比的是正在登录的那个账号（登录还在写凭证时，生效的身份还没换过来）
          const leftUser = options?.clearLocalUserId;
          if (leftUser && leftUser !== getLastSignInUserId()) await clearLocalPosition(leftUser);
          return;
        }
        await runClearAuth(options);
      } finally {
        if (sharedClearAuth.current === task) {
          sharedClearAuth.current = null;
        }
      }
    })();
    sharedClearAuth.current = task;
    return task;
  }, [runClearAuth]);

  /**
   * 这个凭证失效了：只在启动时、打开不到 3 秒、学习者还没碰过屏幕时直接退回访客；其余时候记下来，
   * 由 ExpiredSignInAlert 问学习者（停在登录、注册页上的由它直接退回）。同一个凭证只问一次
   */
  const reportExpired = useCallback(async (token: string) => {
    if (expiredTokenRef.current === token) return;
    // 已经在退回访客（启动时静默清理、退出登录）：清完凭证就没了，不再弹提示（不然会闪一下）
    if (sharedClearAuth.current || isAuthTransitioning()) return;
    // 不管是启动校验还是业务请求的 401 先发现的，都按这个时间窗判断（以前业务请求先回 401 就会弹提示）
    if (!touchedRef.current && Date.now() - launchedAtRef.current < STARTUP_SILENT_MS) {
      await clearAuth();
      return;
    }
    expiredTokenRef.current = token;
    expiredSignInsRef.current = getSignInCount();
    setExpiredToken(token);
  }, [clearAuth]);

  // 失效提示要退回访客（学习者选了、或者停在登录页上）：提示可能是在新登录写凭证之前记下的，这时清理不能删新凭证
  const clearExpiredAuth = useCallback(
    () => clearAuth({ ifNoSignInSince: expiredSignInsRef.current }),
    [clearAuth],
  );

  /** 校验当前凭证。返回有没有拿到结论（拿到明确答复并处理了、没有要校验的都算；网络失败、答复不对、读不出钥匙串不算） */
  const validateCurrentToken = useCallback((): Promise<boolean> => {
    // 身份还没定下（启动中）、正在切换（登录写钥匙串、退出清理）时不校验：钥匙串里已经是新凭证、界面身份还没换过来，
    // 校验结果和界面对不上，会把刚登录的账号当成凭证错配清掉。启动、登录完成后各自会确认
    const owner = getActiveAuthUserId();
    if (!owner || isAuthTransitioning()) return Promise.resolve(true);
    // 登录失效提示已经弹出来了（等学习者选）：结论有了，回前台等不用再问（换身份时提示会收起）
    if (expiredTokenRef.current) return Promise.resolve(true);
    const epoch = getAuthEpoch();
    const key = `${owner}\n${epoch}`;
    if (validatingRef.current?.key === key) return validatingRef.current.run;
    // 开始时这个身份收到过几次 401：结束时据此判断这次的结论能不能替那些 401 作答
    const recheckMark = recheckRef.current?.markFor(key) ?? 0;
    // 校验期间身份没变（没退出、没换号、没开始切换）：结果才用在这个身份上
    const sameIdentity = () => !isAuthTransitioning() && getAuthEpoch() === epoch && getActiveAuthUserId() === owner;
    // getSessionToken 读钥匙串偶发出错自己会重试（readSecureWithRetry）。卡住不回来时按出错处理：不然这次校验一直不结束，
    // 之后的 401、回前台复验都等着它，整次运行都发现不了登录失效
    const readToken = () => withTimeout(getSessionToken(), TOKEN_READ_TIMEOUT_MS, 'Reading the sign-in timed out');
    const run = (async (): Promise<boolean> => {
      let token: string | null;
      try {
        token = await readToken();
      } catch {
        return false;
      }
      if (!token) return true;
      try {
        // 带上代次：发出之前身份变了就不发（authenticatedFetch 会核对）
        const resp = await authenticatedFetch('/api/auth/validate', { expectedAuthEpoch: epoch });
        // 只有服务器明确答复「这个凭证无效」才退出：503、500 是服务器的问题，不是登录失效
        const result = resp.ok ? await resp.json() : null;
        if (!result || result.success !== true || typeof result.valid !== 'boolean') return false;
        // 拿到明确答复、处理完了才记校验时间（回前台复验按它节流）：离线、响应体没读全、处理途中读钥匙串出错的都不算，
        // 回前台要再校。响应较慢时用户可能已重新登录：只处理被校验的那个凭证、那个身份
        const stillThisToken = async () => sameIdentity() && (await readToken()) === token && sameIdentity();
        if (result.valid === false) {
          if (await stillThisToken()) {
            lastValidatedRef.current = { owner, epoch, at: Date.now() };
            await reportExpired(token);
          }
        } else if (typeof result.user_id === 'string' && result.user_id !== owner) {
          // 凭证有效，但属于另一个账号（凭证分几次写进钥匙串，写到一半被打断）：界面按一个账号、请求按另一个账号，
          // 删号会删错。清掉，重新登录
          if (await stillThisToken()) {
            lastValidatedRef.current = { owner, epoch, at: Date.now() };
            await clearAuth();
          }
        } else if (result.user_id === owner && sameIdentity()) {
          // 校验期间又来了 401：这个「有效」可能是凭证失效之前查的，不拿它给回前台复验节流（401 后的重问会再问）
          if ((recheckRef.current?.markFor(key) ?? recheckMark) === recheckMark) {
            lastValidatedRef.current = { owner, epoch, at: Date.now() };
          }
          // 凭证就是这个账号：身份确认过了（补传收到 403 可以当真拒收，见 answerOutbox）。
          // 新确认的再补传一轮：确认之前收到的 403 没当真，补传停在了那条上
          if (markIdentityVerified(owner)) void flushOutboxLater(owner);
        }
        return true;
      } catch {
        // 网络失败时保持现状，不因为一次失败就登出。身份已经换了（发出前核对代次没过之类）：这个身份不用再问
        return !sameIdentity();
      }
    })().finally(() => {
      if (validatingRef.current?.run === run) validatingRef.current = null;
    });
    validatingRef.current = { key, run, mark: recheckMark };
    void run.then(settled => recheckRef.current?.observe(key, recheckMark, settled));
    return run;
  }, [reportExpired, clearAuth]);

  useEffect(() => {
    // 启动时确定身份：登录账号（SecureStore 有 token + user_id）> 访客（生成/读 guest id）。存储一直不回来时
    // 等到时限按访客启动，不让身份一直空着（空着的话每个页面都停在加载中），见 startupIdentity
    let mounted = true;
    void resolveStartupIdentity().then(identity => {
      // 这个 Provider 已经卸载（重新挂载的那个共用同一次启动、自己会接着做）
      if (!mounted) return;
      // 启动结果送到这里之前，别处正在做或已经做完登录、退出（现在生效的是别的身份）：结果已经过时，当作作废。
      // 比身份本身，不比认证代次：设置身份也会改代次，别处先发布了同一个身份不算过时
      const active = getActiveAuthUserId();
      const outdated = isAuthTransitioning() || ('id' in identity && active !== null && active !== identity.id);
      if (identity.kind === 'superseded' || identity.kind === 'current' || outdated) {
        // 启动期间身份已经由别处定下（登录之类）、重新挂载沿用这次运行的身份：跟上现在实际生效的身份，不回写全局身份
        // （拿到结果时可能已经过时：期间刚做完一次登录、退出）。正在切换的，等切换做完由订阅跟上
        if (isAuthTransitioning()) return;
        const current = getActiveAuthUserId();
        if (!current) return;
        setUserIdState(current);
        // 沿用的是账号：照常校验一次（前一个 Provider 那次校验的结果落在它自己那里）。访客不用校验
        if (identity.kind !== 'current' || isGuestId(current)) return;
        const validation = validateCurrentToken();
        holdFlushesUntil(validation, current);
        return validation;
      }
      updateActiveUser(identity.id);
      if (identity.kind === 'guest') {
        showIdentityNotice(identity.notice, identity.id);
        return;
      }
      // 校验完之前后台补传先不发（见 holdFlushesUntil）：凭证和账号对不上时，补传会被当成别人的会话拒收、删掉作答。
      // 和上一行同步连着：补传组件要等这次渲染之后才会开始补传，那时已经在等了
      const validation = validateCurrentToken();
      holdFlushesUntil(validation, identity.id);
      return validation;
    });
    return () => {
      mounted = false;
    };
  }, [updateActiveUser, validateCurrentToken]);

  // 全局生效的身份变了、切换也做完了：这个 Provider 跟上。重新挂载时，前一个 Provider 那里没做完的登录、退出在这之后才做完
  // （它们改的是已经卸载的那个的状态）；启动作废时登录还没写完，写完以后才有身份
  useEffect(() => subscribeAuthState(() => {
    if (isAuthTransitioning()) return;
    const active = getActiveAuthUserId();
    if (active) setUserIdState(prev => (prev === active ? prev : active));
  }), []);

  // 后台切回前台时复验登录凭证（节流 60 秒），及时处理 7 天过期或异地失效
  useEffect(() => {
    const sub = AppState.addEventListener('change', state => {
      // 访客 ID 首次写入出错没存上的：切前后台都再试着存（切到后台后可能被系统回收；存上之前重启会换一个新的，
      // 这段时间学的就找不回了）
      void persistUnsavedGuestId();
      if (state !== 'active') return;
      const last = lastValidatedRef.current;
      const fresh = last.owner === getActiveAuthUserId() && last.epoch === getAuthEpoch()
        && Date.now() - last.at <= VALIDATE_THROTTLE_MS;
      if (!fresh) void validateCurrentToken();
    });
    return () => sub.remove();
  }, [validateCurrentToken]);

  // 任意业务请求收到 401（携带过期的 X-Session-Token）：先问校验接口，它明确说凭证无效才问学习者（见 reportExpired）。
  // 合并、等进行中的校验、没问出结论过一会儿再问、回前台补问，见 unauthorizedRecheck
  useEffect(() => {
    const identityKey = () => `${getActiveAuthUserId() ?? ''}\n${getAuthEpoch()}`;
    const recheck = createUnauthorizedRecheck({
      identityKey,
      expiredShown: () => Boolean(expiredTokenRef.current),
      validate: validateCurrentToken,
      // 只等同一身份、同一代次的：换号前旧身份挂着的校验和新身份无关
      inFlightFor: key => (validatingRef.current?.key === key ? validatingRef.current : null),
      isActive: () => AppState.currentState === 'active',
      delayMs: RECHECK_AFTER_401_MS,
      maxRetries: 2,
    });
    recheckRef.current = recheck;
    registerUnauthorizedHandler(() => recheck.onUnauthorized());
    const sub = AppState.addEventListener('change', state => {
      if (state === 'active') recheck.onForeground();
    });
    return () => {
      registerUnauthorizedHandler(null);
      sub.remove();
      recheck.dispose();
      if (recheckRef.current === recheck) recheckRef.current = null;
    };
  }, [validateCurrentToken]);

  const setUserId = useCallback((id: string) => {
    const trimmed = id.trim();
    if (!trimmed) return;
    updateActiveUser(trimmed);
  }, [updateActiveUser]);

  const setApiBaseUrl = useCallback((url: string) => {
    const trimmed = url.trim();
    if (!trimmed) {
      setApiBaseUrlState(getDefaultApiBaseUrl());
      setApiBaseUrlOverride(null);
      return;
    }
    const normalized = trimmed.replace(/\/$/, '');
    setApiBaseUrlState(normalized);
    setApiBaseUrlOverride(normalized);
  }, []);

  const resetApiBaseUrl = useCallback(() => {
    setApiBaseUrlState(getDefaultApiBaseUrl());
    setApiBaseUrlOverride(null);
  }, []);

  const value = useMemo<LearningContextValue>(() => ({
    userId,
    setUserId,
    apiBaseUrl,
    setApiBaseUrl,
    resetApiBaseUrl,
    clearAuth,
    clearExpiredAuth,
    expiredToken,
  }), [userId, setUserId, apiBaseUrl, setApiBaseUrl, resetApiBaseUrl, clearAuth, clearExpiredAuth, expiredToken]);

  // 学习者碰过屏幕没有（见 reportExpired）：触摸事件会冒泡到这里
  return (
    <LearningContext.Provider value={value}>
      <View style={{ flex: 1 }} onTouchStart={() => { touchedRef.current = true; }}>
        {children}
      </View>
    </LearningContext.Provider>
  );
};

export const useLearningContext = () => {
  const context = useContext(LearningContext);
  if (!context) {
    throw new Error('useLearningContext must be used within LearningProvider');
  }
  return context;
};
