// 源文件：src/context/LearningContext.tsx（网页版）。RN 版：凭证用 SecureStore，
// guest id 用 AsyncStorage；去掉 UserSwitcher / 开发期测试用户（App 不需要）。
import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { AppState, View } from 'react-native';
import { ensureGuestId, persistUnsavedGuestId, resetGuestId } from '@/lib/guestIdentity';
import { AUTH_CLEAR_PENDING_KEY, readSecureWithRetry, removeAuthKeys, setLocalWithRetry } from '@/lib/storage';
import { clearLocalPosition } from '@/lib/learningPositionStore';
import { prepareStoredAuth } from '@/lib/startupAuth';
import { getDefaultApiBaseUrl, setApiBaseUrl as setApiBaseUrlOverride } from '@/lib/apiClient';
import { authenticatedFetch, registerUnauthorizedHandler } from '@/lib/authClient';
import { flushOutboxLater, holdFlushesUntil, markIdentityVerified } from '@/lib/answerOutbox';
import { beginAuthTransition, getActiveAuthUserId, getAuthEpoch, getSessionToken, isAuthTransitioning, setActiveAuthUserId, setInMemorySession, setStoredTokenIgnored } from '@/lib/authHeaders';
import { createUnauthorizedRecheck } from '@/lib/unauthorizedRecheck';

interface ClearAuthOptions {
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
  /**
   * 运行中发现登录失效（401、回前台校验）的那个凭证：不当场退回访客，由 ExpiredSignInAlert 问学习者
   * 重新登录还是以访客继续（同网页）。当场退回会清掉练习页没存上的作答，之后学的也都记在访客名下
   */
  expiredToken: string | null;
}

const LearningContext = createContext<LearningContextValue | undefined>(undefined);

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
  const clearAuthInFlightRef = useRef<Promise<void> | null>(null);
  const launchedAtRef = useRef(Date.now());
  const touchedRef = useRef(false);
  const [expiredToken, setExpiredToken] = useState<string | null>(null);
  const expiredTokenRef = useRef<string | null>(null);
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
    try {
      setInMemorySession(null, null);
      if (!(await removeAuthKeys())) {
        // 钥匙串里的凭证没删掉：本次运行不再读它，下次启动先重删（否则界面是访客，请求还带着旧账号）
        setStoredTokenIgnored(true);
        await setLocalWithRetry(AUTH_CLEAR_PENDING_KEY, '1');
      }
      if (options?.clearLocalUserId) {
        // 这个账号在本机的学习位置和还没传上的保存（排在学习位置的存储链上，前面没写完的不会再写回来）
        await clearLocalPosition(options.clearLocalUserId);
      }
      const nextGuestId = options?.rotateGuest ? await resetGuestId() : await ensureGuestId();
      // 先写入最终访客身份再解除过渡态并提交 React 状态（全程无 await），
      // 确保过渡态解除通知发出瞬间凭证、activeAuthUserId 与 authEpoch 已完全一致
      setActiveAuthUserId(nextGuestId);
      endTransition();
      setUserIdState(nextGuestId);
      settleExpired();
    } finally {
      endTransition();
    }
  }, [settleExpired]);

  const clearAuth = useCallback((options?: ClearAuthOptions): Promise<void> => {
    const hasExtraCleanup = Boolean(options?.rotateGuest || options?.clearLocalUserId);
    // 自动过期清理（401 / validateCurrentToken）共享同一次 single-flight Promise，避免并发重叠清理
    if (!hasExtraCleanup && clearAuthInFlightRef.current) {
      return clearAuthInFlightRef.current;
    }
    const prev = clearAuthInFlightRef.current;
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
        await runClearAuth(options);
      } finally {
        if (clearAuthInFlightRef.current === task) {
          clearAuthInFlightRef.current = null;
        }
      }
    })();
    clearAuthInFlightRef.current = task;
    return task;
  }, [runClearAuth]);

  /**
   * 这个凭证失效了：只在启动时、打开不到 3 秒、学习者还没碰过屏幕时直接退回访客；其余时候记下来，
   * 由 ExpiredSignInAlert 问学习者（停在登录、注册页上的由它直接退回）。同一个凭证只问一次
   */
  const reportExpired = useCallback(async (token: string) => {
    if (expiredTokenRef.current === token) return;
    // 已经在退回访客（启动时静默清理、退出登录）：清完凭证就没了，不再弹提示（不然会闪一下）
    if (clearAuthInFlightRef.current || isAuthTransitioning()) return;
    // 不管是启动校验还是业务请求的 401 先发现的，都按这个时间窗判断（以前业务请求先回 401 就会弹提示）
    if (!touchedRef.current && Date.now() - launchedAtRef.current < STARTUP_SILENT_MS) {
      await clearAuth();
      return;
    }
    expiredTokenRef.current = token;
    setExpiredToken(token);
  }, [clearAuth]);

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
    // getSessionToken 读钥匙串偶发出错自己会重试（readSecureWithRetry）
    const readToken = () => getSessionToken();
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
    // 启动时确定身份：登录账号（SecureStore 有 token + user_id）> 访客（生成/读 guest id）。
    (async () => {
      // 新装（重装后钥匙串里留着上次的凭证）、上次退出没删掉凭证：这两种都按访客启动，见 startupAuth。
      // 清理本身出了意外也按访客启动，不让身份一直空着（空着的话每个页面都停在加载中）
      const prepared = await prepareStoredAuth().catch(() => {
        // 按访客启动，就别再读钥匙串里的凭证：界面是访客、请求却按旧账号发，身份对不上
        setStoredTokenIgnored(true);
        return 'signed-out' as const;
      });
      if (prepared === 'signed-out') {
        updateActiveUser(await ensureGuestId());
        return;
      }
      // 偶发读错先重试：读不出来这次就按访客启动，学的都记在访客名下
      const token = await readSecureWithRetry('session_token');
      const accountId = await readSecureWithRetry('user_id');
      if (token && accountId) {
        updateActiveUser(accountId);
        // 校验完之前后台补传先不发（见 holdFlushesUntil）：凭证和账号对不上时，补传会被当成别人的会话拒收、删掉作答。
        // 和上一行同步连着：补传组件要等这次渲染之后才会开始补传，那时已经在等了
        const validation = validateCurrentToken();
        holdFlushesUntil(validation, accountId);
        await validation;
      } else {
        // 读出错（undefined）或凭证不全（有 token 没账号 ID）：这次按访客启动，钥匙串里的也别再用，
        // 否则界面是访客，请求过一会儿又读到 token、按账号发。不删：下次启动再读
        if (token !== null) setStoredTokenIgnored(true);
        updateActiveUser(await ensureGuestId());
      }
    })();
  }, [updateActiveUser, validateCurrentToken]);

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
    expiredToken,
  }), [userId, setUserId, apiBaseUrl, setApiBaseUrl, resetApiBaseUrl, clearAuth, expiredToken]);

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
