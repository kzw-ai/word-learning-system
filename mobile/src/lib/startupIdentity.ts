// 启动时确定身份（从 LearningContext 抽出来，便于单测）：登录账号（钥匙串有 token + user_id）> 访客（读或生成 guest id）。
import { AppState } from 'react-native';
import { getActiveAuthUserId, getAuthEpoch, isAuthTransitioning, setStoredTokenIgnored } from './authHeaders';
import { ensureGuestId, isGuestIdSaved, keepNewGuestIdInMemoryThisRun, takeTemporaryGuestIdThisRun } from './guestIdentity';
import { prepareStoredAuth } from './startupAuth';
import { readSecureWithRetry } from './storage';

/**
 * 按访客启动时要告诉学习者什么：sign-in，钥匙串里可能有账号没读出来（卡住、出错）；progress，用的访客 ID 还没确知存进存储
 * （临时的、只放内存的、写入卡住或出错的），这次学的重启后可能找不回；sign-in-and-progress，两样都有；none，都没有
 */
export type StartupNotice = 'none' | 'sign-in' | 'progress' | 'sign-in-and-progress';

export type StartupIdentity =
  | { kind: 'account'; id: string }
  | { kind: 'guest'; id: string; notice: StartupNotice }
  /** 这次运行已经有生效的身份（Provider 重新挂载）：沿用它，不再按存储重新判断（只在内存里的登录，存储里没有） */
  | { kind: 'current'; id: string }
  /** 启动期间身份已经换过了（登录之类，已经由那边定下）：启动的结果作废，沿用现在生效的身份 */
  | { kind: 'superseded' };

/**
 * 确定身份最多等这么久（只算 App 在前台的时间）。原生存储（钥匙串、AsyncStorage）的调用一直不回来（不报错也不结束）时，
 * 按读不出处理、按访客启动（同读出错）：身份一直空着的话，学习位置不读、各页面一直停在加载中。正常启动远用不了这么久
 */
export const STARTUP_IDENTITY_TIMEOUT_MS = 8_000;
/**
 * 等不下去以后，再给读访客 ID 这么久（也只算前台时间）：卡住的常常只是钥匙串，访客 ID 读得出来就用原来的访客
 * （学的不丢，也能注册）；还读不出就用只在内存里的临时 ID
 */
export const STARTUP_GUEST_GRACE_MS = 1_500;

let inFlight: Promise<StartupIdentity> | null = null;

/**
 * 同一时间只走一套：Provider 重新挂载、开发时 effect 跑两次，都共用进行中的这一次（各走一套的话，两套各自读写存储、
 * 改全局的身份开关，到点的那套还会把另一套定下的身份换掉）。走完以后、这次运行已经有生效的身份时再调用，沿用那个身份
 */
export const resolveStartupIdentity = (): Promise<StartupIdentity> => {
  // 正在切换身份（登录、退出做到一半时重新挂载）：不沿用切换前的身份，等切换做完由 Provider 的订阅跟上
  if (isAuthTransitioning()) return Promise.resolve({ kind: 'superseded' });
  // 已经有生效的身份（这次运行定下过；启动还卡在存储时登录做完了，那次启动到头也是作废）：沿用它，不等进行中的那次
  const current = getActiveAuthUserId();
  if (current) return Promise.resolve({ kind: 'current', id: current });
  if (inFlight) return inFlight;
  const run = startupRun();
  inFlight = run;
  void run.then(() => {
    if (inFlight === run) inFlight = null;
  });
  return run;
};

// 计时只算前台：刚打开就切到后台、锁屏、拉下控制中心（inactive）时，那段时间钟照走，回到前台时到点的计时可能抢在
// 存储的回调之前，把正常登录着的学习者当成访客。初始状态读不出（unknown）时照常计时，免得一直收不到 active 又一直卡住
const isForeground = (state: string | null | undefined) => state !== 'background' && state !== 'inactive';

const startupRun = (): Promise<StartupIdentity> =>
  new Promise<StartupIdentity>(resolve => {
    // starting：正常流程在走；fallback：等不下去了，改按访客启动（之后正常流程迟到的结果一律不用，迟到的启动清理也不再
    // 删凭证、改开关：不能过一会儿又把身份换成账号）；done：定下了
    let state: 'starting' | 'fallback' | 'done' = 'starting';
    // 启动期间身份换过了（深链接直接进登录页登录了之类）：作废，什么都不再改，由换身份的那边做主
    const epochAtStart = getAuthEpoch();
    const authChanged = () => isAuthTransitioning() || getAuthEpoch() !== epochAtStart;
    const alive = () => state === 'starting' && !authChanged();
    // 安装状态定下了（不是新装，或新装留下的旧凭证处理好了）：等不下去时新生成的访客 ID 也可以照常写进存储
    let installSettled = false;
    // 确知这次没有该用的账号：钥匙串明确读出没有凭证，或者不该用（新装时上一次安装留下的、上次退出了待删的）。
    // 没确知的（读卡住、读出错、凭证不全、不知道是不是新装）按访客启动时，要告诉学习者登录可能没读出来
    let noAccount = false;
    // 启动期间只读一次访客 ID，正常流程和等不下去以后共用：各读一次的话，两次结果交错（一次出错生成临时 ID、
    // 另一次迟到读出原来的）会把已经定下的 ID 换掉
    let guestTask: Promise<string> | undefined;
    const guest = () => (guestTask ??= ensureGuestId());
    let timer: ReturnType<typeof setTimeout> | undefined;
    let foreground = isForeground(AppState.currentState);

    const finish = (from: 'starting' | 'fallback', identity: StartupIdentity) => {
      if (state !== from) return;
      state = 'done';
      clearTimeout(timer);
      appState.remove();
      resolve(authChanged() ? { kind: 'superseded' } : identity);
    };
    const guestResult = (id: string): StartupIdentity => {
      const progress = !isGuestIdSaved(id);
      const signIn = !noAccount;
      const notice: StartupNotice = signIn && progress ? 'sign-in-and-progress' : signIn ? 'sign-in' : progress ? 'progress' : 'none';
      return { kind: 'guest', id, notice };
    };

    // 按现在的阶段在前台计时：starting 等满时限放弃，fallback 等满宽限用临时 ID
    const schedule = () => {
      clearTimeout(timer);
      if (!foreground) return;
      if (state === 'starting') timer = setTimeout(giveUp, STARTUP_IDENTITY_TIMEOUT_MS);
      else if (state === 'fallback') timer = setTimeout(useTemporary, STARTUP_GUEST_GRACE_MS);
    };

    const giveUp = () => {
      if (state !== 'starting') return;
      if (authChanged()) {
        finish('starting', { kind: 'superseded' });
        return;
      }
      state = 'fallback';
      // 同读出错：这次运行不用钥匙串里的凭证（界面是访客，请求不能按账号发）
      setStoredTokenIgnored(true);
      // 不知道是不是新装：这次新生成的访客 ID 只放内存（同 startupAuth 的 installUnknownThisRun）
      if (!installSettled) keepNewGuestIdInMemoryThisRun();
      void guest().then(id => finish('fallback', guestResult(id)));
      schedule();
    };

    const useTemporary = () => {
      if (state !== 'fallback') return;
      // 作废了（期间登录了之类）：不再改访客 ID 的状态
      if (authChanged()) {
        finish('fallback', { kind: 'superseded' });
        return;
      }
      finish('fallback', guestResult(takeTemporaryGuestIdThisRun()));
    };

    const appState = AppState.addEventListener('change', next => {
      if (state === 'done') return;
      foreground = isForeground(next);
      schedule();
    });
    schedule();

    void (async () => {
      // 正常流程在这里停下：作废了（身份换过了）就结束这次启动；等不下去了就交给等访客 ID 的那边
      const stop = () => {
        if (state === 'starting' && authChanged()) finish('starting', { kind: 'superseded' });
      };
      // 新装（重装后钥匙串里留着上次的凭证）、上次退出没删掉凭证：这两种都按访客启动，见 startupAuth。
      // 清理本身出了意外也按访客启动，不让身份一直空着
      const result = await prepareStoredAuth({
        alive,
        onInstallSettled: () => { installSettled = true; },
        onNoAccount: () => { noAccount = true; },
      }).catch(() => {
        if (alive()) {
          // 按访客启动，就别再读钥匙串里的凭证：界面是访客、请求却按旧账号发，身份对不上。
          // 也不知道是不是新装：新访客 ID 只放内存
          setStoredTokenIgnored(true);
          if (!installSettled) keepNewGuestIdInMemoryThisRun();
        }
        return 'signed-out' as const;
      });
      if (!alive()) return stop();
      if (result === 'ok') {
        // 偶发读错先重试：读不出来这次就按访客启动，学的都记在访客名下
        const token = await readSecureWithRetry('session_token', alive);
        if (!alive()) return stop();
        // 明确没有（null）：确知没登录。读出错（undefined）不算
        if (token === null) noAccount = true;
        // 没有 token 就不用读账号 ID 了（读卡住的话白等到时限）
        const accountId = token ? await readSecureWithRetry('user_id', alive) : null;
        if (!alive()) return stop();
        if (token && accountId) {
          finish('starting', { kind: 'account', id: accountId });
          return;
        }
        // 读出错（undefined）或凭证不全（有 token 没账号 ID）：这次按访客启动，钥匙串里的也别再用，
        // 否则界面是访客，请求过一会儿又读到 token、按账号发。不删：下次启动再读
        if (token !== null) setStoredTokenIgnored(true);
      }
      const id = await guest();
      // 等的期间等不下去了的，由等访客 ID 的那边定（finish 只认 starting）；身份换过了的作废（见 finish）
      finish('starting', guestResult(id));
    })();
  });
