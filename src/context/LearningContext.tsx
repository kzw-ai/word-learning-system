import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  fetchUsers,
  getApiBaseUrl,
  getDefaultApiBaseUrl,
  setApiBaseUrlOverride
} from '@/src/lib/apiClient';
import type { UserProfileSummary } from '@/src/lib/types';
import { ensureGuestId, hasStoredGuestId, safeGetItem, safeRemoveItem, safeSetItem, storedGuestId } from '@/src/lib/guestIdentity';
import { authenticatedFetch } from '@/src/lib/authClient';
import { clearLoginStorage, getLoginItem, isLoginExpiredWithBrowser, isLoginRemembered } from '@/src/lib/loginStore';

// 开发期才允许用 UserSwitcher 切换到任意测试用户（后端也须设 ALLOW_USER_ID_PARAM=1）
const IS_DEV = process.env.NODE_ENV !== 'production';

export interface LearningUser {
  userId: string;
  username?: string | null;
  languageLevel?: string | null;
  nativeLanguage?: string | null;
  lastStudied?: string | null;
  wordsStudied?: number;
  lastSession?: {
    wordId?: number | null;
    word?: string | null;
    moduleType?: string | null;
    sessionType?: string | null;
    startedAt?: string | null;
  };
}

/* eslint-disable @typescript-eslint/no-unused-vars, no-unused-vars */
interface LearningContextValue {
  userId: string;
  setUserId: (_value: string) => void;
  availableUsers: LearningUser[];
  apiBaseUrl: string;
  setApiBaseUrl: (_value: string) => void;
  resetApiBaseUrl(): void;
  usersLoading: boolean;
  refreshUsers(): Promise<void>;
  /**
   * 退出登录：先让服务器作废这次登录（同时清掉 HttpOnly 的登录 cookie），成功了才清本地、退回访客。
   * 请求失败（断网、服务器出错）时什么都不动，返回 false：本地先清了的话，服务器那边的 cookie 还在，
   * 刷新后会按 cookie 又认回这个账号。401 表示服务器上已经没有这次登录，照样清本地。
   */
  signOut(): Promise<boolean>;
}
/* eslint-enable @typescript-eslint/no-unused-vars, no-unused-vars */

const DEFAULT_USERS: LearningUser[] = [
  { userId: 'test_user_001' },
  { userId: 'test_user_002' },
  { userId: 'test_user_003' },
  { userId: 'user123' }
];

const USER_STORAGE_KEY = 'learningSystem.userId';
const USERS_STORAGE_KEY = 'learningSystem.availableUsers';

const LearningContext = createContext<LearningContextValue | undefined>(undefined);

/**
 * 当前身份：登录账号 > 开发期手动切换的测试用户 > 本设备的访客 ID。
 * 访客 ID 总是先确保存在，它的 cookie 是后端识别未登录访客的依据。
 */
/**
 * 清掉本地的登录状态。`currentWordId` 是早先版本 hooks/useWordData 不分身份记下的「当前词」，
 * 现在已不再读写，顺手清掉旧版本留下的
 */
export const clearLocalLogin = () => {
  const accountId = getLoginItem('user_id');
  clearLoginStorage();
  safeRemoveItem('currentWordId');
  // 「今天先跳过复习」是上一个人做的选择，不带给退回的访客
  safeRemoveItem('review-first-skipped');
  if (accountId) forgetAccountLocally(accountId);
  document.cookie = 'session_token=; Path=/; Max-Age=0';
};

/**
 * 共用存储此刻代表的身份（只读，不生成访客 ID）：登录了是账号；开发期切换过的测试用户；否则本设备的访客 ID。
 * 读不出来时为 null。顺序同下面的 readInitialUserId
 */
const storedIdentity = (): string | null => {
  const token = getLoginItem('session_token');
  const account = getLoginItem('user_id');
  if (token && account) return account;
  if (IS_DEV) {
    const stored = safeGetItem(USER_STORAGE_KEY);
    if (stored) return stored;
  }
  return storedGuestId();
};

/**
 * 能不能替这个身份写本机的学习位置、往服务器发：只有它就是共用凭证此刻代表的身份时才能。
 * 别的标签页换了账号或退出以后，本页的身份就过时了（提示层盖着、等重新加载）：那边可能刚清掉这个账号的本机记录，
 * 本页在途的恢复请求回来又会写回去。写之前当场读共用存储，不等 storage 事件：事件是异步送达的，
 * 送达之前回来的请求拦不住；只在事件里记一个标志的话，别的标签页换回原账号、或本页退出途中跟上了
 * 别的标签页登的账号时，标志又会过时。读不出身份（存储不可用）时不拦
 */
export const isIdentityCurrent = (id: string): boolean => {
  if (typeof window === 'undefined') return false;
  const stored = storedIdentity();
  return stored === null || stored === id;
};

/**
 * 这个账号在本机的学习位置和账号列表里的这一项：退出、删号、登录失效后都不留在这台电脑上
 * （学习位置服务器上有，再登录会取回来）
 */
export const forgetAccountLocally = (accountId: string) => {
  safeRemoveItem(`learningSession:${accountId}`);
  try {
    const users = JSON.parse(safeGetItem(USERS_STORAGE_KEY) || '[]');
    if (Array.isArray(users)) {
      safeSetItem(USERS_STORAGE_KEY, JSON.stringify(users.filter((u: { userId?: string }) => u?.userId !== accountId)));
    }
  } catch {
    safeRemoveItem(USERS_STORAGE_KEY);
  }
};

/** 没勾保持登录时写会话 cookie（不带 Max-Age），浏览器关掉就没了 */
const writeSessionCookie = (token: string, persistent: boolean) => {
  const secure = window.location.protocol === 'https:' ? '; Secure' : '';
  const maxAge = persistent ? '; Max-Age=604800' : '';
  document.cookie = `session_token=${token}; Path=/${maxAge}; SameSite=Lax${secure}`;
};

/**
 * 退出或删号的请求还在路上时别的标签页登录了：那次迟到的响应会让浏览器清掉登录 cookie，
 * 这一页里不带认证头的请求就被当成访客。按各标签页共用的凭证补写一份；服务器下发的
 * HttpOnly cookie 还在时浏览器会忽略这次写入
 */
export const rewriteSessionCookie = () => {
  if (typeof document === 'undefined') return;
  const token = getLoginItem('session_token');
  if (token) writeSessionCookie(token, isLoginRemembered());
};

/**
 * 这台浏览器第一次拿到访客 ID 时，把它原先以 test_user_001（或开发期选过的
 * 测试用户）身份存在本地的学习位置挪过来，免得部署后老访客的续学进度丢失。
 * 只动本地存储；共享测试账号在数据库里的记录不搬，那不属于这个访客。
 */
const migrateLegacyLocalSession = (guestId: string) => {
  const legacyId = safeGetItem(USER_STORAGE_KEY) || DEFAULT_USERS[0].userId;
  const legacy = safeGetItem(`learningSession:${legacyId}`);
  if (legacy && !safeGetItem(`learningSession:${guestId}`)) {
    safeSetItem(`learningSession:${guestId}`, legacy);
  }
};

const readInitialUserId = () => {
  // 没勾保持登录、浏览器关过又打开：这次登录作废，连同上一个人学到哪个词一起清掉
  if (isLoginExpiredWithBrowser()) clearLocalLogin();
  const isFirstGuestVisit = !hasStoredGuestId();
  const guestId = ensureGuestId();
  const token = getLoginItem('session_token');
  const accountId = getLoginItem('user_id');
  if (token && accountId) {
    // 页面里很多请求是不带认证头的普通 fetch，后端靠 cookie 认人。登录时下发的
    // cookie 是会话级的，浏览器重开后就没了，而 localStorage 里的凭证还在——
    // 此时请求会被当成访客、与账号对不上而被拒。这里同步补写一份；若服务器的
    // HttpOnly cookie 仍在，浏览器会忽略这次写入
    writeSessionCookie(token, isLoginRemembered());
    return accountId;
  }
  if (IS_DEV) {
    const stored = safeGetItem(USER_STORAGE_KEY);
    if (stored) return stored;
  }
  if (isFirstGuestVisit) {
    migrateLegacyLocalSession(guestId);
  }
  return guestId;
};

const readInitialUsers = (): LearningUser[] => {
  if (typeof window === 'undefined') {
    return DEFAULT_USERS;
  }
  const stored = safeGetItem(USERS_STORAGE_KEY);
  if (!stored) {
    return DEFAULT_USERS;
  }
  try {
    const parsed = JSON.parse(stored) as LearningUser[];
    if (Array.isArray(parsed) && parsed.length > 0) {
      return parsed.filter(user => typeof user === 'object' && user !== null && 'userId' in user);
    }
  } catch (error) {
    console.warn('Failed to parse stored users list', error);
  }
  return DEFAULT_USERS;
};

const normalizeProfile = (profile: UserProfileSummary): LearningUser => ({
  userId: profile.userId,
  username: profile.username ?? null,
  languageLevel: profile.languageLevel ?? null,
  nativeLanguage: profile.nativeLanguage ?? null,
  lastStudied: profile.lastStudied ?? null,
  wordsStudied: typeof profile.wordsStudied === 'number' ? profile.wordsStudied : 0,
  lastSession: profile.lastSession
});

const mergeUser = (base: LearningUser | undefined, incoming: LearningUser): LearningUser => ({
  userId: incoming.userId,
  username: incoming.username ?? base?.username ?? null,
  languageLevel: incoming.languageLevel ?? base?.languageLevel ?? null,
  nativeLanguage: incoming.nativeLanguage ?? base?.nativeLanguage ?? null,
  lastStudied: incoming.lastStudied ?? base?.lastStudied ?? null,
  wordsStudied:
    typeof incoming.wordsStudied === 'number'
      ? incoming.wordsStudied
      : base?.wordsStudied ?? 0,
  lastSession: incoming.lastSession ?? base?.lastSession
});

const sortUsers = (users: LearningUser[]) =>
  users.slice().sort((a, b) => a.userId.localeCompare(b.userId));

export const LearningProvider: React.FC<React.PropsWithChildren<{}>> = ({ children }) => {
  // 初始值必须与 SSR 一致（不读 localStorage），挂载后由下方 effect 加载存储值，
  // 否则老用户回访时首次客户端渲染与预渲染 HTML 不一致，触发水合错误
  // 首帧为空：真实身份要到挂载后才能从 localStorage 读出。各处据此先不发请求，
  // 否则会先以一个不属于自己的 ID 请求一轮（现在会被后端拒绝）
  const [userId, setUserIdState] = useState<string>('');
  const [availableUsers, setAvailableUsers] = useState<LearningUser[]>(DEFAULT_USERS);
  const [apiBaseUrl, setApiBaseUrlState] = useState<string>(() => getDefaultApiBaseUrl());
  const [usersLoading, setUsersLoading] = useState(false);

  useEffect(() => {
    setUserIdState(readInitialUserId());

    const token = getLoginItem('session_token');
    // 本地存着的登录凭证可能已过期：校验，失效就清掉，退回访客身份。没得到明确答复（断网、服务器出错）时
    // 保持现状，隔一阵再校验，联网时立刻再校验：只校验一次的话，打开时断一下网，失效的凭证就一直留着，
    // 这次打开期间页面一直顶着它，取学习位置、记作答都被后端拒绝
    let stopped = false;
    let validating = false;
    let failures = 0;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    const stop = () => {
      stopped = true;
      if (retryTimer) clearTimeout(retryTimer);
      window.removeEventListener('online', validate);
    };
    const retry = () => {
      if (stopped) return;
      failures += 1;
      retryTimer = setTimeout(validate, Math.min(60_000, 5_000 * 2 ** (failures - 1)));
    };
    const validate = () => {
      if (stopped || validating) return;
      // 凭证已经换了（重新登录、退出）：被校验的这一个不用再管
      if (getLoginItem('session_token') !== token) {
        stop();
        return;
      }
      validating = true;
      if (retryTimer) {
        clearTimeout(retryTimer);
        retryTimer = null;
      }
      authenticatedFetch('/api/auth/validate')
        .then(r => (r.ok ? r.json() : null))
        .then(result => {
          validating = false;
          if (stopped) return;
          if (!result || result.success !== true) {
            retry();
            return;
          }
          stop();
          // 只有服务器明确答复「这个凭证无效」才清：503、500 是服务器的问题，不是登录失效，
          // 这时清掉会把人无故退回访客。响应较慢时用户可能已重新登录：只处理被校验的那个凭证，
          // 否则旧凭证的「失效」会把刚登录的新账号清掉
          if (result.valid === false && getLoginItem('session_token') === token) {
            clearLocalLogin();
            // 和主动退出一样把 learningSystem.userId 也换回访客：开发期刷新会读它
            const guestId = ensureGuestId();
            safeSetItem(USER_STORAGE_KEY, guestId);
            setUserIdState(guestId);
          }
        })
        .catch(() => {
          validating = false;
          retry();
        });
    };
    if (token) {
      window.addEventListener('online', validate);
      validate();
    }
    // 本地没有凭证就是访客：凭证各标签页共用，登录了一定在这里。访客的请求带着访客头，
    // 后端不会再按浏览器里残留的登录 cookie 认人（以前那样会把访客页面的作答写进别人的账号）
    setAvailableUsers(readInitialUsers());
    setApiBaseUrlState(getApiBaseUrl());
    return stop;
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }
    setApiBaseUrlOverride(apiBaseUrl);
  }, [apiBaseUrl]);

  // 别的标签页登录、退出、换了账号：凭证各标签页共用，这一页之后的请求已经带上新凭证，页面上的题目、
  // 已填的答案、统计和推荐却还是原来那个人的。就地切身份会让这些旧状态以新身份提交（甲的答案记进乙的
  // 账号），所以不切：盖一层提示挡住操作，请用户刷新，整页按新身份重新加载
  const userIdRef = useRef(userId);
  userIdRef.current = userId;
  const [identityChange, setIdentityChange] = useState<null | { signedIn: boolean; username: string | null }>(null);
  const reloadButtonRef = useRef<HTMLButtonElement>(null);
  // 提示层是本页自己登录 / 退出（setUserId）收起的：马上要跳走或重建页面，不还焦点
  const closedByThisPageRef = useRef(false);
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.storageArea !== window.localStorage) return;
      if (e.key !== null && e.key !== 'session_token' && e.key !== 'user_id') return;
      const token = getLoginItem('session_token');
      const account = getLoginItem('user_id');
      const next = token && account ? account : ensureGuestId();
      if (next === userIdRef.current) {
        // 换回了原来的身份（或只是同一账号重新登录）：这一页的状态仍然属于它
        setIdentityChange(null);
        return;
      }
      // 别的标签页换了号、要盖上（或换成另一个号）：这时才复位「本页自己收起」的标记。放在这里而不是 effect 里，
      // 免得本页登录和这次换号挤在同一帧、或合成一批时，标记被 effect 覆盖或残留
      closedByThisPageRef.current = false;
      setIdentityChange({ signedIn: Boolean(token && account), username: token && account ? getLoginItem('username') : null });
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);
  // 按「盖没盖上」而不是按 identityChange 本身：盖着时又换了一次号，不重新记焦点（否则记到的是 Reload 按钮）
  const identityOverlayOpen = identityChange !== null;
  useEffect(() => {
    if (!identityOverlayOpen) return;
    // 提示层之外的页面不能再点、不能再用键盘操作
    const root = document.getElementById('__next');
    const returnFocus = document.activeElement;
    const openedFor = userIdRef.current;
    root?.setAttribute('inert', '');
    reloadButtonRef.current?.focus();
    return () => {
      root?.removeAttribute('inert');
      // 本页自己登录 / 退出收起的（马上要跳走、或页面按新身份重建）不还焦点：免得重新聚焦旧表单、手机上弹出键盘。
      // 重新登录的是同一个账号时身份没变，所以要看这个标记，不能只比身份
      const closedByThisPage = closedByThisPageRef.current;
      closedByThisPageRef.current = false;
      if (closedByThisPage || userIdRef.current !== openedFor) return;
      // 盖着期间背后又弹出了别的弹层（首页新手引导自动打开，那时焦点进不去）：焦点交给弹层的主按钮，
      // 不还给弹层背后的按钮（按回车会点到背后）
      const modals = root?.querySelectorAll<HTMLElement>('[role="dialog"][aria-modal="true"]');
      const modal = modals && modals.length ? modals[modals.length - 1] : null;  // 叠了几层取最上面的
      if (modal && !(returnFocus instanceof Node && modal.contains(returnFocus))) {
        const target = modal.querySelector<HTMLElement>('[data-autofocus]:not([disabled])')
          ?? modal.querySelector<HTMLElement>('button:not([disabled]), a[href], input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])');
        target?.focus();
        return;
      }
      // 换回原来的身份、提示层自己收起：焦点回到盖上之前的位置，键盘用户不用从头找
      if (returnFocus instanceof HTMLElement && returnFocus.isConnected) returnFocus.focus();
    };
  }, [identityOverlayOpen]);

  // 页面从浏览器的往返缓存里恢复：离开时追踪器已经按「离开」结束了会话，期间别的标签页也可能换了账号，
  // 旧页面的状态都不可信，整页重新加载
  useEffect(() => {
    const onPageShow = (e: PageTransitionEvent) => {
      if (e.persisted) window.location.reload();
    };
    window.addEventListener('pageshow', onPageShow);
    return () => window.removeEventListener('pageshow', onPageShow);
  }, []);

  const persistUsers = useCallback((users: LearningUser[]) => {
    // 这份列表只给开发期右下角的切换用户用。线上不存：存了，登录过的账号 ID
    // 就一直留在这台电脑上（退出时清掉，切回访客的那一下又会被整份写回去）
    if (typeof window === 'undefined' || !IS_DEV) {
      return;
    }
    safeSetItem(USERS_STORAGE_KEY, JSON.stringify(users));
  }, []);

  const updateAvailableUsers = useCallback((nextUser: LearningUser) => {
    if (!nextUser.userId) {
      return;
    }
    setAvailableUsers(prev => {
      const map = new Map<string, LearningUser>();
      prev.forEach(user => {
        map.set(user.userId, user);
      });
      const existing = map.get(nextUser.userId);
      map.set(nextUser.userId, mergeUser(existing, nextUser));
      const next = sortUsers(Array.from(map.values()));
      persistUsers(next);
      return next;
    });
  }, [persistUsers]);

  const setUserId = useCallback((nextUserId: string) => {
    const trimmed = nextUserId.trim();
    if (!trimmed) {
      return;
    }
    setUserIdState(trimmed);
    updateAvailableUsers({ userId: trimmed });
    if (typeof window !== 'undefined') {
      safeSetItem(USER_STORAGE_KEY, trimmed);
      // 本页自己登录、退出（在途时别的标签页换过号、提示层已经盖上）：换成的正是共用凭证此刻代表的身份，
      // 本页和共用凭证又对上了，提示层收起，不用再点 Reload
      if (storedIdentity() === trimmed) {
        // 提示层没盖着时这个标记不起作用：别的标签页下次换号盖上时（onStorage 里）会先复位
        closedByThisPageRef.current = true;
        setIdentityChange(null);
      }
    }
  }, [updateAvailableUsers]);

  const signOut = useCallback(async () => {
    const token = getLoginItem('session_token');
    try {
      const response = await authenticatedFetch('/api/auth/logout', { method: 'POST' });
      if (!response.ok && response.status !== 401) return false;
    } catch {
      return false;
    }
    // 等响应期间别的标签页登录了另一个账号（localStorage 各标签页共用）：退出的是旧凭证，
    // 不能把新账号的登录清掉，改为跟上新账号
    const current = getLoginItem('session_token');
    const currentAccount = getLoginItem('user_id');
    if (current && current !== token && currentAccount) {
      rewriteSessionCookie();
      setUserId(currentAccount);
      return true;
    }
    clearLocalLogin();
    // 用 setUserId 而不是只改状态：开发期刷新会读 learningSystem.userId，要一起换回访客
    setUserId(ensureGuestId());
    return true;
  }, [setUserId]);

  const setApiBaseUrl = useCallback((url: string) => {
    const trimmed = url.trim();
    if (!trimmed) {
      setApiBaseUrlState(getDefaultApiBaseUrl());
      setApiBaseUrlOverride(null);
      return;
    }
    setApiBaseUrlState(trimmed.replace(/\/$/, ''));
  }, []);

  const resetApiBaseUrl = useCallback(() => {
    setApiBaseUrlState(getDefaultApiBaseUrl());
    setApiBaseUrlOverride(null);
  }, []);

  const refreshUsers = useCallback(async () => {
    setUsersLoading(true);
    try {
      const remote = await fetchUsers({ limit: 200 }).catch(() => [] as UserProfileSummary[]);
      if (Array.isArray(remote) && remote.length > 0) {
        const normalized = remote.map(normalizeProfile);
        setAvailableUsers(prev => {
          const map = new Map<string, LearningUser>();
          prev.forEach(user => {
            map.set(user.userId, user);
          });
          normalized.forEach(user => {
            const existing = map.get(user.userId);
            map.set(user.userId, mergeUser(existing, user));
          });
          const next = sortUsers(Array.from(map.values()));
          persistUsers(next);
          return next;
        });
      } else {
        // 确保默认用户依然可用
        setAvailableUsers(prev => {
          if (prev.length === 0) {
            persistUsers(DEFAULT_USERS);
            return DEFAULT_USERS;
          }
          return prev;
        });
      }
    } catch (error) {
      console.warn('Failed to fetch users', error);
    } finally {
      setUsersLoading(false);
    }
  }, [persistUsers]);

  useEffect(() => {
    // 用户列表只供开发期的 UserSwitcher 使用，生产环境后端不提供
    if (IS_DEV) refreshUsers();
  }, [refreshUsers, apiBaseUrl]);

  const value = useMemo<LearningContextValue>(() => ({
    userId,
    setUserId,
    availableUsers,
    apiBaseUrl,
    setApiBaseUrl,
    resetApiBaseUrl,
    usersLoading,
    refreshUsers,
    signOut
  }), [apiBaseUrl, availableUsers, resetApiBaseUrl, setApiBaseUrl, setUserId, userId, usersLoading, refreshUsers, signOut]);

  return (
    <LearningContext.Provider value={value}>
      {children}
      {identityChange && typeof document !== 'undefined' && createPortal(
        <div
          role="alertdialog"
          data-no-swipe=""
          aria-modal="true"
          aria-labelledby="identity-change-title"
          aria-describedby="identity-change-body"
          // 能纵向滚动、白框 my-auto：空间够时居中，横屏或放大字号放不下时从顶上开始、能滚到 Reload
          className="fixed inset-0 z-[1000] flex flex-col items-center overflow-y-auto bg-slate-900/40 px-4 pt-[max(1rem,env(safe-area-inset-top))] pb-[max(1rem,env(safe-area-inset-bottom))]"
        >
          <div className="my-auto w-full max-w-[360px] shrink-0 rounded-2xl bg-white p-5 shadow-xl space-y-3 text-center">
            <h2 id="identity-change-title" className="text-lg font-bold text-slate-900">
              {identityChange.signedIn
                ? identityChange.username
                  ? <>Signed in as <span className="break-all">{identityChange.username}</span> in another tab</>
                  : 'Signed in to another account in another tab'
                : 'Signed out in another tab'}
            </h2>
            <p id="identity-change-body" className="text-sm text-slate-600">
              {identityChange.signedIn
                ? 'Reload this page to continue with that account.'
                : 'Reload this page to continue as a guest.'}
            </p>
            <button
              ref={reloadButtonRef}
              type="button"
              onClick={() => window.location.reload()}
              className="w-full h-11 rounded-xl text-white font-bold text-sm bg-gradient-to-r from-indigo-600 to-violet-600 hover:from-indigo-500 hover:to-violet-500"
            >
              Reload page
            </button>
          </div>
        </div>,
        document.body
      )}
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
