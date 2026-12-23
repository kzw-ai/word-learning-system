// 登录、退出、启动时身份和本机数据没能存好、读好的提示（根布局上的 SignInNotice 显示）。
// 不用系统提示框（Alert.alert）：两个登录页先后登录完（深链接又打开了一个），或者别的页面开着系统提示框时，
// iOS 会把后弹的丢掉，等着它关掉的登录页就一直停在「提交中」；被盖住的登录页自己弹的、退出后跳回首页的转场中弹的，
// 也可能被吞掉。这里是一层普通视图，不和系统提示框互斥，跨页面一直在，登录页也不用等它。
// 同一时间只显示一条：新的一条是身份最新的状态，换掉之前那条
import { useSyncExternalStore } from 'react';

/**
 * 登录（这次登录生效以后）：
 * - not-saved：勾了保持登录但没保存住，下次打开要重新登录（这次照常能学）；
 * - uncertain：说不准下次打开是什么状态（本机留着的凭证没删掉、记号也没确知写上，见 SignInSaveResult）。
 * 启动时按访客进入（见 startupIdentity 的 StartupNotice）：
 * - sign-in-not-loaded：钥匙串里的登录没读出来；
 * - data-not-loaded：登录没读出来，访客 ID 也没存住。
 * 访客 ID 没存住（启动时，或退回访客时）：progress-not-kept，这次学的关掉 App 后可能找不回。
 * 退出（含登录失效退回访客）：
 * - sign-out-not-saved：凭证没删掉、「下次启动先删」的记号也没确知写上，下次打开可能又是登录着的；
 * - sign-out-and-progress：上面这条，加上退回的访客 ID 也没存住（合成一条说）。
 */
export type SignInNoticeKind =
  | 'not-saved'
  | 'uncertain'
  | 'sign-in-not-loaded'
  | 'data-not-loaded'
  | 'progress-not-kept'
  | 'sign-out-not-saved'
  | 'sign-out-and-progress';

const SIGN_OUT_NOT_SAVED = 'This device couldn’t remove your saved sign-in. '
  + 'If the app opens signed in next time, sign out again from the Account page.';

/** 各种提示的标题和正文（界面是英文的） */
export const SIGN_IN_NOTICE_COPY: Record<SignInNoticeKind, { title: string; message: string }> = {
  'not-saved': {
    title: 'Couldn’t keep you signed in',
    message: 'You’re signed in for now, but this device couldn’t save your sign-in. '
      + 'You’ll need to sign in again the next time you open the app.',
  },
  uncertain: {
    title: 'Sign-in not fully saved',
    message: 'You’re signed in for now, but this device couldn’t update its saved sign-in. '
      + 'The next time you open the app, it may still be signed in, possibly to an earlier account. '
      + 'If so, sign out from the Account page.',
  },
  'sign-in-not-loaded': {
    title: 'Your sign-in didn’t load',
    message: 'This device couldn’t load your saved sign-in, so you’re studying as a guest for now. '
      + 'If you were signed in, close and reopen the app to try again. '
      + 'What you study as a guest won’t be added to your account.',
  },
  'data-not-loaded': {
    title: 'Your data didn’t load',
    message: 'This device couldn’t load your saved data, so you’re using a temporary guest profile for now. '
      + 'What you study now may be lost when the app closes, and it won’t be added to your account. '
      + 'If you were signed in, close and reopen the app to try again.',
  },
  'progress-not-kept': {
    title: 'Your progress may not be kept',
    message: 'This device couldn’t save your data, so what you study now may be lost when the app closes. '
      + 'Close and reopen the app to try again.',
  },
  'sign-out-not-saved': {
    title: 'Sign-out not fully saved',
    message: SIGN_OUT_NOT_SAVED,
  },
  'sign-out-and-progress': {
    title: 'Sign-out not fully saved',
    message: `${SIGN_OUT_NOT_SAVED} This device also couldn’t save your data, so what you study now may be lost when the app closes.`,
  },
};

/**
 * id：每次显示都换一个，关掉时核对（学习者点的是旧提示的「OK」时，刚换上来的新提示不跟着关）。
 * ackKeys：这条说的事（如「访客 X 的进度可能保不住」）。学习者自己关掉才算看过，之后同样的事不再说；
 * 被程序收起、被新的一条换掉的不算（学习者可能还没读到）
 */
export interface SignInNotice {
  id: number;
  kind: SignInNoticeKind;
  ackKeys: readonly string[];
}

let current: SignInNotice | null = null;
let lastId = 0;
// 学习者自己关掉过的提示说的事（这次运行内）
const acknowledged = new Set<string>();
// 提示层上真的显示出来的那一条（界面提交以后 SignInNotice 登记；让开、收起时清掉）。
// 页面的安卓返回键只关这一条：刚写进来还没显示、正在换成新的一条时，学习者还没看到
let displayedId: number | null = null;
const listeners = new Set<() => void>();

const emit = () => {
  for (const listener of listeners) listener();
};

/** 显示一条提示（之前那条说的是更早的身份状态，已经过时，一并换掉） */
export const showSignInNotice = (kind: SignInNoticeKind, ackKeys: readonly string[] = []) => {
  lastId += 1;
  current = { id: lastId, kind, ackKeys };
  emit();
};

/** 提示过时了，由程序收起（不算学习者看过）。给了 id 的只收起那一条（已经换成新的就不动） */
export const dismissSignInNotice = (id?: number) => {
  if (current === null || (id !== undefined && current.id !== id)) return;
  current = null;
  emit();
};

/**
 * 登录失效了：收起说「这次已经登录」的提示（not-saved、uncertain，说的是已经失效的那次登录）。别的提示不动。
 * 不算学习者看过；退回访客以后按退出的结果再说（见 LearningContext 的 runClearAuth）
 */
export const dismissSignedInNotices = () => {
  if (current === null || (current.kind !== 'not-saved' && current.kind !== 'uncertain')) return;
  current = null;
  emit();
};

/** 学习者自己关掉（点「OK」、按安卓返回键）：记下这条说的事，再收起。给了 id 的只关那一条 */
export const acknowledgeSignInNotice = (id?: number) => {
  if (current === null || (id !== undefined && current.id !== id)) return;
  for (const key of current.ackKeys) acknowledged.add(key);
  current = null;
  emit();
};

/** 提示层登记现在显示出来的是哪一条（没有显示的传 null） */
export const setDisplayedSignInNotice = (id: number | null) => {
  displayedId = id;
};

export const getDisplayedSignInNoticeId = (): number | null => displayedId;

/** 这件事学习者已经看过、自己关掉了 */
export const isSignInNoticeAcknowledged = (key: string): boolean => acknowledged.has(key);

export const getSignInNotice = (): SignInNotice | null => current;

export const subscribeSignInNotice = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

export const useSignInNotice = (): SignInNotice | null =>
  useSyncExternalStore(subscribeSignInNotice, getSignInNotice);

/** 有没有要显示的提示（根布局用它让底下的页面在读屏、触摸上让开） */
export const useSignInNoticeVisible = (): boolean => useSignInNotice() !== null;
