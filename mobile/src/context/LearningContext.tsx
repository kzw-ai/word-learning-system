// 源文件：src/context/LearningContext.tsx（网页版）。RN 版：凭证用 SecureStore，
// guest id 用 AsyncStorage；去掉 UserSwitcher / 开发期测试用户（App 不需要）。
import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { ensureGuestId, resetGuestId } from '@/lib/guestIdentity';
import { AUTH_CLEAR_PENDING_KEY, readSecure, removeAuthKeys, removeLocal, setLocal } from '@/lib/storage';
import { prepareStoredAuth } from '@/lib/startupAuth';
import { getDefaultApiBaseUrl, setApiBaseUrl as setApiBaseUrlOverride } from '@/lib/apiClient';
import { authenticatedFetch, registerUnauthorizedHandler } from '@/lib/authClient';
import { beginAuthTransition, getSessionToken, setActiveAuthUserId, setInMemorySession, setStoredTokenIgnored } from '@/lib/authHeaders';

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
}

const LearningContext = createContext<LearningContextValue | undefined>(undefined);

const VALIDATE_THROTTLE_MS = 60_000;

export const LearningProvider: React.FC<React.PropsWithChildren<{}>> = ({ children }) => {
  const [userId, setUserIdState] = useState<string>('');
  const [apiBaseUrl, setApiBaseUrlState] = useState<string>(getDefaultApiBaseUrl());
  const lastValidatedRef = useRef(0);
  const handlingExpiredRef = useRef(false);
  const clearAuthInFlightRef = useRef<Promise<void> | null>(null);

  const updateActiveUser = useCallback((nextId: string) => {
    setActiveAuthUserId(nextId);
    setUserIdState(nextId);
  }, []);

  const runClearAuth = useCallback(async (options?: ClearAuthOptions) => {
    // 进入认证过渡期：立刻作废所有在途旧 tracker，并阻止清理中途新建的旧身份 tracker 携带访客头发送请求
    const endTransition = beginAuthTransition();
    try {
      setInMemorySession(null, null);
      if (!(await removeAuthKeys())) {
        // 钥匙串里的凭证没删掉：本次运行不再读它，下次启动先重删（否则界面是访客，请求还带着旧账号）
        setStoredTokenIgnored(true);
        await setLocal(AUTH_CLEAR_PENDING_KEY, '1');
      }
      if (options?.clearLocalUserId) {
        await removeLocal(`learningSession:${options.clearLocalUserId}`);
      }
      const nextGuestId = options?.rotateGuest ? await resetGuestId() : await ensureGuestId();
      // 先写入最终访客身份再解除过渡态并提交 React 状态（全程无 await），
      // 确保过渡态解除通知发出瞬间凭证、activeAuthUserId 与 authEpoch 已完全一致
      setActiveAuthUserId(nextGuestId);
      endTransition();
      setUserIdState(nextGuestId);
    } finally {
      endTransition();
    }
  }, []);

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

  const validateCurrentToken = useCallback(async () => {
    const token = await getSessionToken().catch(() => null);
    if (!token) return;
    lastValidatedRef.current = Date.now();
    try {
      const resp = await authenticatedFetch('/api/auth/validate');
      // 只有服务器明确答复「这个凭证无效」才退出：503、500 是服务器的问题，不是登录失效
      const result = resp.ok ? await resp.json() : null;
      // 响应较慢时用户可能已重新登录：只清被校验的那个凭证
      if (result && result.success === true && result.valid === false && (await getSessionToken()) === token) {
        await clearAuth();
      }
    } catch {
      // 网络失败时保持现状，不因为一次失败就登出
    }
  }, [clearAuth]);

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
      const token = await readSecure('session_token');
      const accountId = await readSecure('user_id');
      if (token && accountId) {
        updateActiveUser(accountId);
        await validateCurrentToken();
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
      if (state === 'active' && Date.now() - lastValidatedRef.current > VALIDATE_THROTTLE_MS) {
        void validateCurrentToken();
      }
    });
    return () => sub.remove();
  }, [validateCurrentToken]);

  // 任意业务请求收到 401（携带过期的 X-Session-Token）时自动退回访客态，避免静默丢记录
  useEffect(() => {
    registerUnauthorizedHandler(expiredToken => {
      if (handlingExpiredRef.current) return;
      handlingExpiredRef.current = true;
      (async () => {
        try {
          if ((await getSessionToken().catch(() => null)) === expiredToken) {
            await clearAuth();
          }
        } finally {
          handlingExpiredRef.current = false;
        }
      })();
    });
    return () => registerUnauthorizedHandler(null);
  }, [clearAuth]);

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
  }), [userId, setUserId, apiBaseUrl, setApiBaseUrl, resetApiBaseUrl, clearAuth]);

  return <LearningContext.Provider value={value}>{children}</LearningContext.Provider>;
};

export const useLearningContext = () => {
  const context = useContext(LearningContext);
  if (!context) {
    throw new Error('useLearningContext must be used within LearningProvider');
  }
  return context;
};
