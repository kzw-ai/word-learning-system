import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { PrimaryButton, SecondaryButton } from '@/components/app/PillButton';
import Router from 'next/router';
import {
  fetchUsers,
  getApiBaseUrl,
  getDefaultApiBaseUrl,
  setApiBaseUrlOverride
} from '@/src/lib/apiClient';
import type { UserProfileSummary } from '@/src/lib/types';
import { ensureGuestId, GUEST_STORAGE_KEY, hasStoredGuestId, isGuestId, safeGetItem, safeRemoveItem, safeSetItem, storedGuestId } from '@/src/lib/guestIdentity';
import { authenticatedFetch } from '@/src/lib/authClient';
import { LOGIN_CHECK_EVENT } from '@/src/lib/loginCheck';
import { clearLoginStorage, getLoginItem, isLoginExpiredWithBrowser, isLoginRemembered, setCookieSafely } from '@/src/lib/loginStore';
import { confirmReviewSent, forgetReviewData } from '@/src/lib/reviewRound';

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
/** done 退出了（或者改跟上了别的标签页新登的账号）；failed 服务器没确认，什么都没动；cancelled 还有作答没交上，他选了先不退 */
export type SignOutResult = 'done' | 'failed' | 'cancelled';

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
   * 请求失败（断网、服务器出错）时什么都不动，返回 failed：本地先清了的话，服务器那边的 cookie 还在，
   * 刷新后会按 cookie 又认回这个账号。401 表示服务器上已经没有这次登录，照样清本地。
   */
  signOut(): Promise<SignOutResult>;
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
  setCookieSafely('session_token=; Path=/; Max-Age=0');
};

/**
 * 共用存储此刻代表的身份（只读，不生成访客 ID）：登录了是账号；开发期切换过的测试用户；否则本设备的访客 ID。
 * 读不出来时为 null。顺序同下面的 readInitialUserId
 */
export const storedIdentity = (): string | null => {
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
  // 还没传上的学习位置保存也不留：每次保存一个键（见 LearningSessionContext 的 unsyncedKey），按前缀全删
  try {
    const prefix = `learningStateUnsynced:${accountId}:`;
    const keys: string[] = [];
    for (let i = 0; i < window.localStorage.length; i += 1) {
      const key = window.localStorage.key(i);
      if (key?.startsWith(prefix)) keys.push(key);
    }
    keys.forEach(safeRemoveItem);
  } catch {
    // 存储不可用：本来也存不进去
  }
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
  setCookieSafely(`session_token=${token}; Path=/${maxAge}; SameSite=Lax${secure}`);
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
 * 本页最近一次因为服务器说失效而清掉的登录凭证（见 dropExpiredLogin）。登录页据此分辨提交登录以后凭证变成没有，
 * 是本页清掉了提交时已经失效的旧凭证（这次登录照常生效），还是别的标签页退出了、通知还没送到（这次登录作废）
 */
let lastDroppedExpiredToken: string | null = null;
export const wasExpiredLoginDropped = (token: string) => token === lastDroppedExpiredToken;

/**
 * 还没确认作废的登录（迟到的登录响应，见 revokeSignIn）：页面关掉或者几次都没成，下次打开网站时接着作废。
 * 每个凭证一个键：几个标签页同时记、同时划掉互不覆盖（同 LearningSessionContext 的未上传保存）。
 * 存储不能用时记在这一页的内存里，恢复联网时还能再试
 */
const PENDING_REVOKE_PREFIX = 'login_revoke_pending:';
const pendingInMemory = new Set<string>();
const addPendingRevoke = (token: string) => {
  safeSetItem(PENDING_REVOKE_PREFIX + token, '1');
  // 存进去了就只认存储里的（别的标签页作废了会删掉它，本页不再重复作废）；存不进去才记在内存里
  let stored = false;
  try {
    stored = window.localStorage.getItem(PENDING_REVOKE_PREFIX + token) === '1';
  } catch {
    stored = false;
  }
  if (!stored) pendingInMemory.add(token);
};
const removePendingRevoke = (token: string) => {
  pendingInMemory.delete(token);
  safeRemoveItem(PENDING_REVOKE_PREFIX + token);
};
const readPendingRevokes = (): string[] => {
  const tokens = new Set<string>(Array.from(pendingInMemory));
  try {
    for (let i = 0; i < window.localStorage.length; i += 1) {
      const key = window.localStorage.key(i);
      if (key?.startsWith(PENDING_REVOKE_PREFIX) && key.length > PENDING_REVOKE_PREFIX.length) {
        tokens.add(key.slice(PENDING_REVOKE_PREFIX.length));
      }
    }
  } catch {
    // 存储不能用：只有内存里的
  }
  return Array.from(tokens);
};
const revoking = new Set<string>();

/**
 * 让服务器作废一次登录（它下发的 HttpOnly 登录 cookie 随之清掉，页面脚本改不了它），再按共用凭证补写 cookie。
 * 先记进待作废清单，确认作废了才划掉：页面在这之前关掉、或者三次都没成（断网、超时、服务器出错），
 * 下次打开网站、恢复联网时接着作废（resumePendingRevokes）。用 keepalive：看到提示就关掉页面也能发完
 */
export const revokeSignIn = async (token: string): Promise<boolean> => {
  // 空凭证不发：请求头空着时后端会改按浏览器里的登录 cookie 认人，作废的就成了正在用的登录
  if (!token || revoking.has(token)) return false;
  revoking.add(token);
  addPendingRevoke(token);
  let revoked = false;
  for (let attempt = 0; attempt < 3 && !revoked; attempt += 1) {
    if (attempt > 0) await new Promise(resolve => setTimeout(resolve, 1500 * attempt));
    try {
      const response = await authenticatedFetch('/api/auth/logout', {
        method: 'POST',
        keepalive: true,
        headers: { 'X-Session-Token': token }
      });
      revoked = response.ok;
    } catch {
      /* 再试 */
    }
  }
  if (revoked) removePendingRevoke(token);
  revoking.delete(token);
  rewriteSessionCookie();
  return revoked;
};

/**
 * 开始去注册页的那一刻是否登录着（见 pages/register.tsx）：点了「注册」、注册页还没加载出来的时候登录失效被清掉，
 * 注册页上就看不出这次注册是登录着开始的了
 */
let signedInWhenSignUpStarted = false;
export const wasSignedInWhenSignUpStarted = () => signedInWhenSignUpStarted;

/** 接着作废上次没作废成的登录。正在用的登录不作废（不会出现，防万一），直接划掉 */
const resumePendingRevokes = () => {
  const current = getLoginItem('session_token');
  readPendingRevokes().forEach(token => {
    if (token === current) removePendingRevoke(token);
    else void revokeSignIn(token);
  });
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

/** 回到前台时，距上次确认登录有效超过这么久就再校验一次 */
const REVALIDATE_IN_FOREGROUND_MS = 10 * 60_000;
/** 带登录凭证的请求被拒时立即校验（见 loginCheck），但两次之间至少隔这么久：一下子被拒好几个请求时只查一次 */
const REJECTED_CHECK_GAP_MS = 15_000;
/** 打开页面后这么久以内拿到「登录失效」直接退回访客；更晚的盖上提示（那时可能已经在作答） */
const OPENING_CHECK_MS = 3_000;
/** 在登录、注册页上：这里没有要保护的作答（浏览器自动填充还会被当成动过），登录失效照旧直接清，不盖提示 */
const onSignInPage = () => /^\/(login|register)(\/|$)/.test(window.location.pathname);

/** 算作学习者动过页面的事件：点、按键、触屏，以及只有 click、input 的辅助技术和输入法 */
const TOUCH_EVENTS = ['pointerdown', 'touchstart', 'keydown', 'click', 'input'] as const;

// 提示层一打开焦点就在这个按钮上：触屏上不画焦点框，看着像多了一圈边
const NO_TOUCH_RING = '[@media(hover:none)]:focus-visible:ring-0 [@media(hover:none)]:focus-visible:ring-offset-0';

export const LearningProvider: React.FC<React.PropsWithChildren<{}>> = ({ children }) => {
  // 初始值必须与 SSR 一致（不读 localStorage），挂载后由下方 effect 加载存储值，
  // 否则老用户回访时首次客户端渲染与预渲染 HTML 不一致，触发水合错误
  // 首帧为空：真实身份要到挂载后才能从 localStorage 读出。各处据此先不发请求，
  // 否则会先以一个不属于自己的 ID 请求一轮（现在会被后端拒绝）
  const [userId, setUserIdState] = useState<string>('');
  const [availableUsers, setAvailableUsers] = useState<LearningUser[]>(DEFAULT_USERS);
  const [apiBaseUrl, setApiBaseUrlState] = useState<string>(() => getDefaultApiBaseUrl());
  const [usersLoading, setUsersLoading] = useState(false);

  // 服务器明确说这个凭证失效了：清掉本机登录、退回访客。只处理被校验的那个凭证：
  // 响应慢时用户可能已重新登录，旧凭证的「失效」不能把刚登录的新账号清掉
  const dropExpiredLogin = useCallback((token: string) => {
    if (getLoginItem('session_token') !== token) return;
    lastDroppedExpiredToken = token;
    clearLocalLogin();
    // 和主动退出一样把 learningSystem.userId 也换回访客：开发期刷新会读它
    const guestId = ensureGuestId();
    safeSetItem(USER_STORAGE_KEY, guestId);
    setUserIdState(guestId);
  }, []);

  // 最近一次明确确认有效的登录凭证和时间：打开时的校验、回到前台的校验共用（换了凭证就从头算）
  const lastConfirmedRef = useRef<{ token: string; at: number } | null>(null);
  // 回到前台时发现登录失效了（凭证还在本机、页面还是这个账号）：不就地换成访客。练习页可能有没存上的作答、
  // 写了一半的答案，就地换身份会把它们清掉、离开确认也拦不住。盖一层提示，让学习者选重新登录还是以访客继续
  const [expiredToken, setExpiredToken] = useState<string | null>(null);
  const expiredTokenRef = useRef<string | null>(null);
  expiredTokenRef.current = expiredToken;

  // 页面一直开着（手机上几天不刷新很常见）：登录凭证可能在这期间过期、或在别的设备上退出了。打开时那次校验
  // 通过以后不会再查，之后的请求都按访客认人，作答一直存不上、只提示检查网络。回到前台时隔一阵再校验一次；
  // 带着登录凭证的请求被拒（401、403）时马上校验一次（同 App）
  useEffect(() => {
    let inFlight = false;
    // 校验在途时又有请求被拒：那次校验答「有效」也说明不了它（被拒可能发生在校验之后），在途的结束以后再补查。
    // 记下被拒时的凭证：在途的是旧凭证、被拒的是换上来的新凭证时，结束后替新凭证查
    let rejectedDuringFlightToken: string | null = null;
    // 补查到点时正在查（那次不一定是因为被拒查的）：它得到明确答复就算替补查查过了；没得到答复的话，补查照样要重试
    let retryDuringFlightToken: string | null = null;
    // 上一次因为请求被拒而校验的时刻（单调时钟）
    let lastRejectedCheck = -Infinity;
    // 因为被拒而校验、却没得到明确答复（断网、503）的连续次数，按凭证记：被拒的可能就这一次，不能因为一次临时故障就再也不查
    let unanswered = { token: '', count: 0 };
    // 请求被拒、却因为刚查过（或正在查）没有马上查：到点补查一次。只记一个，之后被拒的都等它。
    // 记下是替哪个凭证补查：到点时换了号、重新登录、退出了，这次补查就作废（不替新凭证查）
    let deferred: { timer: ReturnType<typeof setTimeout>; token: string; dueAt: number } | null = null;
    const deferRejected = (waitMs: number) => {
      const token = getLoginItem('session_token');
      if (!token) return;
      const wait = Math.max(1_000, waitMs);
      const dueAt = performance.now() + wait;
      if (deferred) {
        // 同一个凭证已经排着：它更早到点就用它，新要求的更早就改成新的
        if (deferred.token === token && deferred.dueAt <= dueAt) return;
        clearTimeout(deferred.timer);
      }
      const timer = setTimeout(() => {
        deferred = null;
        // 到点时正在查：那次是在这个补查排下以后才开始的，有答复就算替它查了；没答复的在那次结束时接着重试
        if (inFlight) {
          retryDuringFlightToken = token;
          return;
        }
        if (getLoginItem('session_token') === token) check(true);
      }, wait);
      deferred = { timer, token, dueAt };
    };
    const check = (rejected: boolean) => {
      if (expiredTokenRef.current) return;
      const token = getLoginItem('session_token');
      const account = getLoginItem('user_id');
      // 只校验本页正在用的这个登录：别的标签页换了号（本页盖着换号提示、等重新加载）时那是别人的凭证，
      // 不能替它判失效、更不能就地改本页的身份
      if (!token || !account || account !== userIdRef.current) return;
      // 正在查：被拒的这次可能发生在那次校验之后（那次答「有效」也说明不了它），等它结束再安排补查
      if (inFlight) {
        if (rejected) rejectedDuringFlightToken = token;
        return;
      }
      // 打开时、本页登录、别的标签页同一账号重新登录时都记下了确认时间。没记过的凭证（不知从何时起有效）就查。
      // 请求被拒时不等 10 分钟，只要求离上次确认、上次这样查过都隔够 15 秒（别的原因的 403，比如辨析题还没解锁，
      // 不会一直触发校验）。没隔够的到点补查：被拒的可能就这一次（之后没有请求再触发），不补查就一直不提示。
      // 设备时间往回调过（差是负的）按隔够了算
      const last = lastConfirmedRef.current;
      const gap = rejected ? REJECTED_CHECK_GAP_MS : REVALIDATE_IN_FOREGROUND_MS;
      const sinceConfirmed = last && last.token === token ? Date.now() - last.at : Infinity;
      if (sinceConfirmed >= 0 && sinceConfirmed < gap) {
        if (rejected) deferRejected(gap - sinceConfirmed);
        return;
      }
      if (rejected) {
        const sinceChecked = performance.now() - lastRejectedCheck;
        if (sinceChecked < REJECTED_CHECK_GAP_MS) {
          deferRejected(REJECTED_CHECK_GAP_MS - sinceChecked);
          return;
        }
        lastRejectedCheck = performance.now();
      }
      inFlight = true;
      let answered = false;
      authenticatedFetch('/api/auth/validate')
        .then(r => (r.ok ? r.json() : null))
        .then(result => {
          // 没得到明确答复（断网、503）：保持现状。回到前台时查的，下次回到前台再查；因为被拒查的，见 finally
          if (!result || result.success !== true) return;
          answered = true;
          if (result.valid !== false) {
            if (getLoginItem('session_token') === token) lastConfirmedRef.current = { token, at: Date.now() };
            return;
          }
          // 校验期间重新登录、退出、换了号：结果不属于现在的登录
          if (getLoginItem('session_token') !== token || getLoginItem('user_id') !== userIdRef.current) return;
          if (onSignInPage()) {
            // 登录、注册页上不盖提示。回到前台时查到的照旧直接清掉（同打开时的校验）；因为请求被拒查到的不清：
            // 不声不响地清会连带删掉这个账号还没传上的学习位置（clearLocalLogin），在这里重新登录会盖掉它，
            // 去别的页面时那里的校验会盖上提示、说清楚会丢什么
            if (!rejected) dropExpiredLogin(token);
            // 已经知道失效了：离开这一页、到别的页面再被拒时马上查、马上提示，不用等满 15 秒
            else lastRejectedCheck = -Infinity;
            return;
          }
          closedByThisPageRef.current = false;
          setExpiredToken(token);
        })
        .catch(() => undefined)
        .finally(() => {
          inFlight = false;
          const againToken = rejectedDuringFlightToken;
          rejectedDuringFlightToken = null;
          const retryToken = retryDuringFlightToken;
          retryDuringFlightToken = null;
          const current = getLoginItem('session_token');
          // 在途时被拒的是换上来的新凭证：这次的结果不属于它，接着替它查（限流照常算，没隔够就到点补查）
          if (againToken && againToken === current && againToken !== token) {
            check(true);
            return;
          }
          // 换了号、重新登录、退出了：之前的被拒和没答复的都不属于现在的登录
          if (current !== token) return;
          const again = againToken === token;
          if (answered) {
            unanswered = { token, count: 0 };
            if (again) {
              deferRejected(REJECTED_CHECK_GAP_MS);
            } else if (deferred?.token === token) {
              // 这次查之前被拒的都已经由它答复了：之前排下的补查不用再查
              clearTimeout(deferred.timer);
              deferred = null;
            }
            return;
          }
          if (!rejected && !again && retryToken !== token) return;
          // 因为被拒而查、没得到答复：隔 15、30、60 秒再查，最多三次；用完以后再有请求被拒，重新给三次（见 onRejected）
          const count = unanswered.token === token ? unanswered.count : 0;
          if (count >= 3) return;
          unanswered = { token, count: count + 1 };
          deferRejected(REJECTED_CHECK_GAP_MS * 2 ** count);
        });
    };
    const onVisible = () => {
      if (document.visibilityState === 'visible') check(false);
    };
    const onRejected = () => {
      // 上一轮重试次数用完了（没有排着的补查）：新的被拒重新开始一轮
      const token = getLoginItem('session_token');
      if (token && unanswered.token === token && unanswered.count >= 3 && !deferred) unanswered = { token, count: 0 };
      check(true);
    };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener(LOGIN_CHECK_EVENT, onRejected);
    return () => {
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener(LOGIN_CHECK_EVENT, onRejected);
      if (deferred) clearTimeout(deferred.timer);
    };
  }, [dropExpiredLogin]);

  // 开始去注册页时记下是否登录着（见 wasSignedInWhenSignUpStarted）
  useEffect(() => {
    const onStart = (url: string) => {
      if (/^\/register(?:[/?#]|$)/.test(url)) {
        signedInWhenSignUpStarted = Boolean(getLoginItem('session_token')) && !isLoginExpiredWithBrowser();
      }
    };
    Router.events.on('routeChangeStart', onStart);
    return () => Router.events.off('routeChangeStart', onStart);
  }, []);

  // 上次没作废成的迟到登录（见 revokeSignIn）：打开网站时接着作废；断网时没成的，恢复联网再试
  useEffect(() => {
    resumePendingRevokes();
    window.addEventListener('online', resumePendingRevokes);
    return () => window.removeEventListener('online', resumePendingRevokes);
  }, []);

  useEffect(() => {
    setUserIdState(readInitialUserId());

    const token = getLoginItem('session_token');
    // 本地存着的登录凭证可能已过期：校验，失效就清掉，退回访客身份。没得到明确答复（断网、服务器出错）时
    // 保持现状，隔一阵再校验，联网时立刻再校验：只校验一次的话，打开时断一下网，失效的凭证就一直留着，
    // 这次打开期间页面一直顶着它，取学习位置、记作答都被后端拒绝
    let stopped = false;
    let validating = false;
    let failures = 0;
    // 打开后多久以内拿到「失效」可以直接清：再晚，题目可能已经出来、学习者已经在作答了（第一次请求慢也一样）。
    // 这几秒里学习者已经点过、按过键（可能已经选了答案、点了 CHECK）也不直接清，盖上提示
    const openedAt = Date.now();
    let touched = false;
    const onTouch = () => {
      touched = true;
      TOUCH_EVENTS.forEach(type => window.removeEventListener(type, onTouch, true));
    };
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    const stop = () => {
      stopped = true;
      if (retryTimer) clearTimeout(retryTimer);
      window.removeEventListener('online', validate);
      TOUCH_EVENTS.forEach(type => window.removeEventListener(type, onTouch, true));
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
          if (result.valid !== false && token && getLoginItem('session_token') === token) {
            lastConfirmedRef.current = { token, at: Date.now() };
          }
          // 只有服务器明确答复「这个凭证无效」才清：503、500 是服务器的问题，不是登录失效，
          // 这时清掉会把人无故退回访客。响应较慢时用户可能已重新登录：只处理被校验的那个凭证，
          // 否则旧凭证的「失效」会把刚登录的新账号清掉
          if (result.valid === false && token) {
            // 页面刚打开（几秒以内）、学习者还没动过就拿到答复：没有进行中的作答，直接清。答复来得晚（第一次请求慢、
            // 或是隔了一阵的重试）、或者已经动过：学习者可能已经在作答，和回到前台发现失效一样盖上提示，不就地换身份
            if ((onSignInPage() || (Date.now() - openedAt < OPENING_CHECK_MS && !touched)) && !expiredTokenRef.current) {
              dropExpiredLogin(token);
            } else if (getLoginItem('session_token') === token && getLoginItem('user_id') === userIdRef.current) {
              if (!expiredTokenRef.current) closedByThisPageRef.current = false;
              setExpiredToken(token);
            }
          }
        })
        .catch(() => {
          validating = false;
          retry();
        });
    };
    if (token) {
      // 先按「刚确认过」记下：打开时的校验正在查，回到前台不用再查一遍；校验明确有效时会再刷新这个时间
      lastConfirmedRef.current = { token, at: Date.now() };
      // passive：只记一下，不拦滚动
      TOUCH_EVENTS.forEach(type => window.addEventListener(type, onTouch, { capture: true, passive: true }));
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
  const [identityChange, setIdentityChange] = useState<null | { signedIn: boolean; username: string | null; newGuest?: boolean }>(null);
  const reloadButtonRef = useRef<HTMLButtonElement>(null);
  // 提示层是本页自己登录 / 退出（setUserId）收起的：马上要跳走或重建页面，不还焦点
  const closedByThisPageRef = useRef(false);
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.storageArea !== window.localStorage) return;
      // 访客 ID 换了：别的标签页删掉了访客的数据。这一页还是原来那个访客的样子，记什么都会被拒
      const guestChanged = e.key === GUEST_STORAGE_KEY && isGuestId(userIdRef.current);
      if (e.key !== null && e.key !== 'session_token' && e.key !== 'user_id' && !guestChanged) return;
      const token = getLoginItem('session_token');
      const account = getLoginItem('user_id');
      // 别的标签页重新登录、退出了：失效的那个凭证已经不在，「登录已过期」的提示不再适用（同一账号重新登录，
      // 这一页接着用新凭证保存；换了号或退出，下面盖上换号提示）
      if (expiredTokenRef.current && token !== expiredTokenRef.current) setExpiredToken(null);
      const next = token && account ? account : ensureGuestId();
      // 别的标签页刚登录（同一账号重新登录也是新凭证）：这个凭证刚被服务器确认过
      if (token && account && lastConfirmedRef.current?.token !== token) lastConfirmedRef.current = { token, at: Date.now() };
      if (next === userIdRef.current) {
        // 换回了原来的身份（或只是同一账号重新登录）：这一页的状态仍然属于它
        setIdentityChange(null);
        return;
      }
      // 别的标签页换了号、要盖上（或换成另一个号）：这时才复位「本页自己收起」的标记。放在这里而不是 effect 里，
      // 免得本页登录和这次换号挤在同一帧、或合成一批时，标记被 effect 覆盖或残留
      closedByThisPageRef.current = false;
      setIdentityChange({ signedIn: Boolean(token && account), username: token && account ? getLoginItem('username') : null, newGuest: guestChanged });
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);
  // 按「盖没盖上」而不是按 identityChange 本身：盖着时又换了一次号，不重新记焦点（否则记到的是 Reload 按钮）。
  // 「登录已过期」的提示用同一层
  const identityOverlayOpen = identityChange !== null || expiredToken !== null;
  const overlayOpenRef = useRef(false);
  overlayOpenRef.current = identityOverlayOpen;
  const overlayRef = useRef<HTMLDivElement>(null);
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
  // 盖着的时候换了内容（「登录已过期」换成「别的标签页换了号」）：原来聚焦的按钮可能没了，焦点交给新的主按钮。
  // 写在上面那个 effect 后面：盖上时它先记下原来的焦点、再聚焦主按钮，这里才不会抢先把焦点移进提示层
  const showingIdentityChange = identityChange !== null;
  useEffect(() => {
    if (!identityOverlayOpen) return;
    const active = document.activeElement;
    if (!(active instanceof Node && overlayRef.current?.contains(active))) reloadButtonRef.current?.focus();
  }, [identityOverlayOpen, showingIdentityChange]);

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
      // 本页刚登录：这个凭证刚被服务器确认过
      const currentToken = getLoginItem('session_token');
      if (currentToken && getLoginItem('user_id') === trimmed && lastConfirmedRef.current?.token !== currentToken) {
        lastConfirmedRef.current = { token: currentToken, at: Date.now() };
      }
      if (storedIdentity() === trimmed) {
        // 只在提示层盖着、要由本页收起时才记（没盖着时记了会残留到下一次盖上）
        if (overlayOpenRef.current) closedByThisPageRef.current = true;
        setIdentityChange(null);
        // 本页重新登录、退出了：失效的那个凭证已经不在（本页自己写存储收不到 storage 事件）
        if (expiredTokenRef.current && getLoginItem('session_token') !== expiredTokenRef.current) setExpiredToken(null);
      }
    }
  }, [updateAvailableUsers]);

  const signOut = useCallback(async (): Promise<SignOutResult> => {
    const token = getLoginItem('session_token');
    const account = getLoginItem('user_id');
    // 混合复习里没交上的作答先交一次，还有交不上的问一句：退出以后就丢了
    const lost = account ? await confirmReviewSent(account, 'sign-out') : [];
    if (!lost) return 'cancelled';
    try {
      // 指明退出的是点按钮时的那个登录：问的那一会儿别的标签页可能登进了另一个账号，不能把那个新登录作废
      const response = await authenticatedFetch('/api/auth/logout', { method: 'POST', headers: token ? { 'X-Session-Token': token } : {} });
      if (!response.ok && response.status !== 401) return 'failed';
    } catch {
      return 'failed';
    }
    // 等响应期间别的标签页登录了另一个账号（localStorage 各标签页共用）：退出的是旧凭证，
    // 不能把新账号的登录清掉，改为跟上新账号
    const current = getLoginItem('session_token');
    const currentAccount = getLoginItem('user_id');
    if (current && current !== token && currentAccount) {
      if (account && account !== currentAccount) forgetReviewData(account, lost);
      rewriteSessionCookie();
      setUserId(currentAccount);
      return 'done';
    }
    clearLocalLogin();
    // 只在主动退出时清：登录过期自动退回访客的，再登录还能接着做、接着补交
    if (account) forgetReviewData(account, lost);
    // 用 setUserId 而不是只改状态：开发期刷新会读 learningSystem.userId，要一起换回访客
    setUserId(ensureGuestId());
    return 'done';
  }, [setUserId]);

  // 「登录已过期」提示的两个选择。以访客继续：清掉失效的登录、换成访客（这一页没存上的作答随之放弃）
  const continueAsGuest = useCallback(() => {
    const token = expiredTokenRef.current;
    setExpiredToken(null);
    if (token) dropExpiredLogin(token);
  }, [dropExpiredLogin]);
  // 重新登录：先去登录页（练习页有没存上的作答时会先问要不要离开；选留下就还盖着这层提示），
  // 到了登录页再清掉失效的登录。先清的话这一页马上按访客重建，来不及问
  // 跳转进行中两个按钮都不能点（连点、或改点以访客继续，都会和还在进行的跳转交错）
  const [signingInAgain, setSigningInAgain] = useState(false);
  const signInAgain = useCallback(() => {
    const token = expiredTokenRef.current;
    setSigningInAgain(true);
    Router.push('/login')
      .then(moved => {
        // 没跳成（练习页上选了留下）：还盖着提示，接着选。跳成了、提示也还是那一次的：收起，不还焦点（已经换了页）
        if (!moved || expiredTokenRef.current !== token) return;
        closedByThisPageRef.current = true;
        setExpiredToken(null);
        if (token) dropExpiredLogin(token);
      })
      .catch(() => undefined)
      .finally(() => setSigningInAgain(false));
  }, [dropExpiredLogin]);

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
      {(identityChange || expiredToken) && typeof document !== 'undefined' && createPortal(
        // 挂在 body 上，不写在外壳里：外壳在 #__next 里，盖着的时候 #__next 整个是 inert（见上），放进去这两个按钮也点不动。
        // 电脑和平板上照外壳的大小和圆角画（styles/globals.css 的 .app-shell），看着还是盖在手机面板上
        <div className="fixed inset-0 z-[1000] grid place-items-center">
          <div
            role="alertdialog"
            data-no-swipe=""
            aria-modal="true"
            aria-labelledby="identity-change-title"
            aria-describedby="identity-change-body"
            ref={overlayRef}
            // 能纵向滚动、白框 my-auto：空间够时居中，横屏或放大字号放不下时从顶上开始、能滚到按钮
            className="w-full h-full shell:w-[var(--app-w)] shell:h-[var(--app-h)] shell:rounded-[44px] flex flex-col items-center overflow-y-auto bg-ios-label/45 px-5 pt-[max(1rem,var(--safe-t))] pb-[max(1rem,var(--safe-b))]"
          >
            <div className="my-auto w-full max-w-[400px] shrink-0 rounded-panel bg-ios-surface p-6 flex flex-col gap-2">
              {identityChange ? (
                <>
                  <h2 id="identity-change-title" className="text-headline text-balance text-ios-label">
                    {identityChange.signedIn
                      ? identityChange.username
                        ? <>Signed in as <span className={`[overflow-wrap:anywhere] ${identityChange.username.length > 16 ? 'block text-body' : ''}`}>{identityChange.username}</span> in another tab</>
                        : 'Signed in to another account in another tab'
                      : identityChange.newGuest ? 'Learning data deleted in another tab' : 'Signed out in another tab'}
                  </h2>
                  <p id="identity-change-body" className="text-body text-balance text-ios-secondary">
                    {identityChange.signedIn
                      ? 'Reload this page to continue with that account.'
                      : identityChange.newGuest ? 'Reload this page to start fresh.' : 'Reload this page to continue as a guest.'}
                  </p>
                  <PrimaryButton ref={reloadButtonRef} className={`mt-4 ${NO_TOUCH_RING}`} onClick={() => window.location.reload()}>Reload page</PrimaryButton>
                </>
              ) : (
                <>
                  <h2 id="identity-change-title" className="text-headline text-balance text-ios-label">
                    Your <span className="whitespace-nowrap">sign-in</span> has expired
                  </h2>
                  <p id="identity-change-body" className="text-body text-balance text-ios-secondary">
                    Sign in again to keep saving your progress to your account. Either way, anything on this page that
                    hasn’t been saved yet will be lost.
                  </p>
                  <div className="mt-4 flex flex-col gap-2.5">
                    <PrimaryButton ref={reloadButtonRef} className={NO_TOUCH_RING} disabled={signingInAgain} onClick={signInAgain}>Sign in again</PrimaryButton>
                    <SecondaryButton disabled={signingInAgain} onClick={continueAsGuest}>Continue as a guest</SecondaryButton>
                  </div>
                </>
              )}
            </div>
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
