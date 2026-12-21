// 登录成功后保存凭证、注册成功后换新的访客 ID（从登录、注册页抽出来，便于和冷启动的 prepareStoredAuth 一起单测）。
import {
  beginAuthTransition,
  getActiveAuthUserId,
  getAuthEpoch,
  getSessionToken,
  getSignInCount,
  isAuthTransitioning,
  noteSignIn,
  setActiveAuthUserId,
  setInMemorySession,
  setStoredTokenIgnored,
  snapshotSignIn,
} from './authHeaders';
import { allowGuestIdPersistenceNow, commitGuestId, isGuestId, resetGuestId } from './guestIdentity';
import { withTimeout } from './withTimeout';
import {
  AUTH_CLEAR_PENDING_KEY,
  INSTALL_MARKER_KEY,
  KEYCHAIN_STEP_TIMEOUT_MS,
  LOCAL_STEP_TIMEOUT_MS,
  removeAuthKeys,
  removeLocalWithRetry,
  setLocalWithRetry,
  setSecureWithRetry,
} from './storage';

export interface SignInCredentials {
  session_token: string;
  user_id: string;
  username: string;
}

/**
 * 保存这次登录的凭证，返回下次打开 App 还能不能保持登录。
 *
 * 勾了「保持登录 7 天」：先记下待清理记号，再写三项凭证、补安装标记（启动时没能写上的话），最后才撤掉记号。
 * 中途哪一步没做成（或者 App 在中途被杀掉），下次启动看到待清理记号会把写了一半的凭证删掉（见 prepareStoredAuth），
 * 不会出现「拼凑的一份」，也不会出现「告诉学习者下次要重新登录，冷启动却还登着」。
 *
 * 没勾、或者没保存住：只保留内存凭证，这次能用，冷启后退出登录。写了一半的凭证、以前的旧凭证都删掉，
 * 免得下次启动读到旧账号或拼凑的一份；删不掉就本次不读钥匙串（内存凭证优先，不受影响），记下下次启动先重删
 * （第一步已经记下的待清理记号也还在）。
 *
 * 钥匙串有一步过了时限（系统密钥服务卡住）：按没保存住处理，后面不再碰钥匙串（排在卡住那一步后面的也只会一起等着），
 * 这次只用内存凭证。卡住的写入以后迟到写上了也不要紧：待清理记号还在、本次不读钥匙串，下次启动先删掉。
 * 本机存储（待清理记号、安装标记）有一步过了时限也一样：按没保存住处理，后面不再碰本机存储（排在它后面的也只会一起等着），
 * 保证这次登录有个结果、不一直占着身份切换的队列
 */
export interface SignInSaveResult {
  /** 下次打开 App 还能不能保持登录 */
  saved: boolean;
  /**
   * 说不准下次打开是什么状态：没保存住，钥匙串里的凭证（之前账号的，或这次写了一部分的）又没删掉，
   * 「下次启动先删」的待清理记号也没确知写上（本机存储卡住过、写不进）。下次打开可能还是登录着的、甚至是之前的账号，
   * 要告诉学习者（没勾保持登录的也要）
   */
  uncertain: boolean;
}

export const saveSignIn = async (data: SignInCredentials, keepSignedIn: boolean): Promise<SignInSaveResult> => {
  noteSignIn(data.user_id);
  const signInsAtStart = getSignInCount();
  let keychainStuck = false;
  const keychainUsable = () => !keychainStuck;
  const keychainStep = (step: () => Promise<boolean>): Promise<boolean> =>
    keychainStuck
      ? Promise.resolve(false)
      : withTimeout(step(), KEYCHAIN_STEP_TIMEOUT_MS, 'Keychain did not respond').catch(() => {
        keychainStuck = true;
        return false;
      });
  let localStuck = false;
  const localUsable = () => !localStuck;
  const localStep = (step: () => Promise<boolean>): Promise<boolean> =>
    localStuck
      ? Promise.resolve(false)
      : withTimeout(step(), LOCAL_STEP_TIMEOUT_MS, 'Local storage did not respond').catch(() => {
        localStuck = true;
        return false;
      });
  let saved = false;
  // 待清理记号确知在本机存储里：第一步写上了，之后没撤掉，也没有撤到一半过了时限（撤没撤掉说不准）
  let markInPlace = false;
  // 第一步写记号过了时限（后面的都没做），之后在返回之前迟到写上了：记号也确知还在
  let firstMarkTimedOut = false;
  let firstMarkLanded = false;
  if (keepSignedIn) {
    setInMemorySession(null, null);
    const firstMark = setLocalWithRetry(AUTH_CLEAR_PENDING_KEY, '1', localUsable).then(ok => {
      if (ok) firstMarkLanded = true;
      return ok;
    });
    markInPlace = await localStep(() => firstMark);
    firstMarkTimedOut = !markInPlace && localStuck;
    saved =
      markInPlace &&
      (await keychainStep(() => setSecureWithRetry('session_token', data.session_token, keychainUsable))) &&
      (await keychainStep(() => setSecureWithRetry('user_id', data.user_id, keychainUsable))) &&
      (await keychainStep(() => setSecureWithRetry('username', data.username, keychainUsable))) &&
      (await localStep(() => setLocalWithRetry(INSTALL_MARKER_KEY, '1', localUsable))) &&
      (await localStep(() => removeLocalWithRetry(AUTH_CLEAR_PENDING_KEY, localUsable)).then(removed => {
        // 前面几步都做成了才会走到这里：这时卡住的就是撤记号这一步
        if (removed || localStuck) markInPlace = false;
        return removed;
      }));
  }
  if (saved) {
    setStoredTokenIgnored(false);
    // 钥匙串里是这次的凭证、安装标记也写好了：启动时没能判断安装状态、只放内存的访客 ID 可以存了（见 guestIdentity）
    allowGuestIdPersistenceNow();
    return { saved: true, uncertain: false };
  }
  let uncertain = false;
  // 钥匙串里的 token 或账号 ID 确认删掉了：没删完也不能恢复登录（下次启动要同时读到这两项，见 startupIdentity）
  let cannotRestore = false;
  if (await keychainStep(() => removeAuthKeys(keychainUsable, key => {
    if (key === 'session_token' || key === 'user_id') cannotRestore = true;
  }))) {
    await localStep(() => removeLocalWithRetry(AUTH_CLEAR_PENDING_KEY, localUsable));
    // 钥匙串已经清空：补上安装标记，下次启动不会再当成新装处理
    if (await localStep(() => setLocalWithRetry(INSTALL_MARKER_KEY, '1', localUsable))) allowGuestIdPersistenceNow();
  } else {
    setStoredTokenIgnored(true);
    // 凭证没删掉：记下待清理，下次启动先删。本机存储卡住过（前面某一步过了时限）也要排上：排在卡住的那一步后面
    // （比如迟到完成的撤销记号之后），不然下次启动凭证还在、记号却撤掉了，又登回去（和告诉学习者的相反）。
    // 卡住过就不等它；出错照样重试，开始了新的登录就不再重试（迟到写上的记号会让下次启动删掉新登录的凭证）
    const mark = setLocalWithRetry(AUTH_CLEAR_PENDING_KEY, '1', () => getSignInCount() === signInsAtStart);
    // 还能恢复登录（token、账号 ID 都没确认删掉），第一步的记号不确知还在，补写的也没确知写上（卡住过没等、写不进）：
    // 下次打开可能还登录着，见 uncertain
    const marked = localStuck ? false : await localStep(() => mark);
    uncertain = !cannotRestore && !markInPlace && !(firstMarkTimedOut && firstMarkLanded) && !marked;
  }
  setInMemorySession(data.session_token, data.username);
  return { saved: false, uncertain };
};

/** 同 saveSignIn，只要下次打开还能不能保持登录 */
export const persistSignIn = async (data: SignInCredentials, keepSignedIn: boolean): Promise<boolean> =>
  (await saveSignIn(data, keepSignedIn)).saved;

// 身份切换的队列：登录保存凭证（commitSignIn）、注册后换新的访客 ID（rotateGuestAfterSignUp）同一时间只做一次
let identityQueue: Promise<unknown> = Promise.resolve();
const enqueueIdentityChange = <T>(task: () => Promise<T>): Promise<T> => {
  const run = identityQueue.then(task);
  identityQueue = run.catch(() => undefined);
  return run;
};
let queuedSignIns = 0;
let signInAttempts = 0;
let newestCommittedAttempt = 0;

/**
 * 等进行中、排着的登录保存和注册后的访客轮换都做完（清理凭证之前：不和正在写的新凭证交错；
 * 轮换做完结束过渡会改认证代次，不能落在清理中途，见 LearningContext 的 clearAuth）
 */
export const waitForSignIns = (): Promise<void> => identityQueue.then(() => undefined);

/**
 * 登录页发出登录请求时取号（见 commitSignIn 的 attempt）。两个登录页先后提交、响应倒着回来时以后提交的为准：
 * 不然后提交的先保存完、看到后面排着一次不跳首页，先提交的保存完、页面不在最前面也不跳，最后生效的是先提交的账号、
 * 前台停在后提交的登录页上
 */
export const startSignInAttempt = (): number => {
  signInAttempts += 1;
  return signInAttempts;
};

export interface CommittedSignIn {
  /** 下次打开 App 还能不能保持登录（persistSignIn 的结果） */
  saved: boolean;
  /** 做完时后面还排着别的登录（另一个登录页又提交成功了）：这一次很快会被取代，页面上不用再提示、跳转 */
  superseded: boolean;
  /** 说不准下次打开是什么状态（见 SignInSaveResult） */
  uncertain: boolean;
}

/**
 * 登录成功以后：保存凭证（persistSignIn）、发布新身份，整段同一时间只做一次。两个登录页先后提交成功时
 * （深链接又打开了一个），后一次等前一次做完再开始，最后生效的是后提交成功的那次。
 * 不排队的话两次的保存会交错：前一次卡在钥匙串上、过了时限走「只用内存凭证」，会把它的凭证放进内存，
 * 后一次保存成功却不再碰内存凭证，界面是后一个账号、请求带的是前一个账号的凭证。
 * publish：发布新身份（同步做完）；整段在认证过渡里，发布完才结束过渡。
 * attempt：发登录请求时取的号（startSignInAttempt）。比它后提交的登录已经开始保存了，这次就不保存、不发布，
 * 按被取代返回（服务器上这次的会话没人用，到期作废）
 */
export const commitSignIn = (
  data: SignInCredentials,
  keepSignedIn: boolean,
  publish: () => void,
  attempt?: number,
): Promise<CommittedSignIn> => {
  if (attempt !== undefined) {
    if (attempt < newestCommittedAttempt) return Promise.resolve({ saved: false, superseded: true, uncertain: false });
    newestCommittedAttempt = attempt;
  }
  queuedSignIns += 1;
  return enqueueIdentityChange(async () => {
    // 写入新账号凭证期间标记认证过渡态，防止旧访客 tracker 携带新账号 token 发送请求或期间新建错误 tracker
    const endTransition = beginAuthTransition();
    try {
      const { saved, uncertain } = await saveSignIn(data, keepSignedIn);
      publish();
      return { saved, superseded: queuedSignIns > 1, uncertain };
    } finally {
      queuedSignIns -= 1;
      endTransition();
    }
  });
};

export type SignUpIdentity =
  | { kind: 'guest'; guestId: string; epoch: number }
  | { kind: 'account' }
  | { kind: 'not-ready' };

/**
 * 注册时交接哪个访客（同步判断，不读存储）：服务器按注册请求头里的 X-Guest-Id 把它的记录并进新账号。
 * - 生效的是访客、不在切换身份：交接它。注册请求带上这时的认证代次 epoch（读请求头前后都核对，身份变了就不发，
 *   见 authenticatedFetch），请求头就一定是它；
 * - 登录着（深链接进了注册页；凭证可能已经失效、只是还没查出来）：照常注册，但不交接访客、之后也不换掉它，
 *   请求也不带身份（withoutIdentity）。带着凭证的话，读凭证期间退回了访客，请求头就成了访客，服务器把它并进新账号，
 *   这边却当没交接；反过来不交接却在登录失效退回它以后换掉它，它名下的记录（没并进新账号）就找不回了；
 * - 身份还没定下来、正在切换：先不注册，稍后再试
 */
export const signUpIdentity = (): SignUpIdentity => {
  const active = getActiveAuthUserId();
  if (!active || isAuthTransitioning()) return { kind: 'not-ready' };
  if (!isGuestId(active)) return { kind: 'account' };
  return { kind: 'guest', guestId: active, epoch: getAuthEpoch() };
};

// 读当前凭证（确认没有登录用）；钥匙串偶发读错 getSessionToken 自己会重试，还是读不出来返回 'unreadable'
const readTokenForCheck = () => getSessionToken().catch(() => 'unreadable' as const);

/**
 * 注册成功、访客的记录并进了新账号以后：换一个新的访客 ID（以后从账号退出时回到它），返回换了没有。
 * 和登录排同一个队列，同一时间只做一次身份切换。轮到它时再核对：生效的还是提交注册时的那个访客、
 * 没在别的身份切换中（退出清理之类）、没有登录凭证，不是的话不换：
 * - 两个注册页先后注册成功：前一个已经换好，后一个不再换。不然后一个的新 ID 写进存储、请求头用上了，
 *   生效身份和界面却停在前一个的，请求体和请求头对不上，补传会被当成别人的会话拒收、删掉作答；
 * - 排在后面的登录等轮换做完再保存，不会在轮换中途发布账号身份。轮换结束过渡也就不会落在那之后开始的退出清理中途
 *   （清理先等这个队列做完），不会出现凭证删了、身份还是账号的情况。
 * 然后清掉原访客在本机的学习位置，生成新 ID、写进存储；写进了、仍没有登录才换上（请求头、身份、界面一起换）。
 * 确认不了（读不出凭证、写不进存储）就不换：存储、请求头、界面都还是原来的，重启后也一样。
 * 每一步都有时限（读凭证时身份是访客，不碰钥匙串），不会一直占着队列挡住登录。
 * stillWanted：注册页还开着（关了就不换）；clearOldGuest：清原访客在本机的学习位置；publish：同步提交界面身份
 */
export const rotateGuestAfterSignUp = (
  submittedGuestId: string,
  { stillWanted, clearOldGuest, publish }: {
    stillWanted: () => boolean;
    clearOldGuest: (guestId: string) => Promise<unknown>;
    publish: (guestId: string) => void;
  },
): Promise<boolean> =>
  enqueueIdentityChange(async () => {
    if (!stillWanted() || isAuthTransitioning() || getActiveAuthUserId() !== submittedGuestId) return false;
    // 兜底：记下现在这次（访客的）身份，期间身份变了（登录、退回别的访客）也不换
    const noSignInSince = snapshotSignIn();
    const endTransition = beginAuthTransition();
    try {
      // 读不出凭证时当作已经有登录：宁可不清访客缓存、不换，也不冒险覆盖账号
      if (await readTokenForCheck()) return false;
      await clearOldGuest(submittedGuestId);
      const freshGuestId = await resetGuestId({ commit: false });
      if (
        stillWanted()
        && !(await readTokenForCheck())
        // 新 ID 写进存储了才换（写不进就都还是原来的：这次和重启后都是同一个访客）。写入卡住过了时限的
        // （写没写上不知道）也换，记为没存上、接着补存（见 commitGuestId）
        && (await commitGuestId(freshGuestId, { requirePersisted: true }))
        && noSignInSince()
      ) {
        setActiveAuthUserId(freshGuestId);
        endTransition();
        publish(freshGuestId);
        return true;
      }
      return false;
    } finally {
      endTransition();
    }
  });
