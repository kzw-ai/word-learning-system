import { useEffect, useRef } from 'react';
import { authenticatedFetch } from '@/src/lib/authClient';
import {
  clearLocalLogin, forgetAccountLocally, revokeSignIn, rewriteSessionCookie, useLearningContext, wasExpiredLoginDropped
} from '@/src/context/LearningContext';
import { ensureGuestId } from '@/src/lib/guestIdentity';
import { canKeepSessionSignIn, getLoginItem, saveLogin } from '@/src/lib/loginStore';
import { confirmReviewSent, forgetReviewData } from '@/src/lib/reviewRound';

/** left：请求回来时已经离开了这一页，什么也不用做；cancelled：原来的账号还有作答没交上，他选了先不换 */
export type SignInResult = { status: 'signed-in' } | { status: 'failed'; error: string; badPassword?: boolean } | { status: 'left' | 'cancelled' };

/** 某一刻的登录状态：登录请求回来时和它比，看中间有没有被别的标签页的登录、退出超过 */
export interface SignInState {
  token: string | null;
  account: string | null;
  otherTabChanges: number;
}

/**
 * 用账号密码登录，登录页和注册页（注册完直接登录）共用。成功时凭证已经存好、全站身份已经换过来，跳转由调用的页面做。
 * signInState：现在的登录状态。注册页在点 Sign up 那一刻就要取：注册请求在路上时别的标签页登录了另一个账号，
 * 注册回来再自动登录会把它顶掉
 */
export const useSignIn = () => {
  const { setUserId } = useLearningContext();
  // 登录请求回来时这一页还在不在：离开以后回来的登录不再生效
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  // 别的标签页改登录（登录、退出、换号）的次数：登录请求在路上时它变了，这次登录作废。
  // 只数别的标签页的（storage 事件只发给别的页面）：本页自己清掉失效的旧凭证不算
  const otherTabSignInChangesRef = useRef(0);
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.storageArea !== window.localStorage) return;
      if (e.key === null || e.key === 'session_token' || e.key === 'user_id') otherTabSignInChangesRef.current += 1;
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

  const signInState = (): SignInState => ({
    token: getLoginItem('session_token'),
    account: getLoginItem('user_id'),
    otherTabChanges: otherTabSignInChangesRef.current
  });
  /** 提交（at）以后别的标签页登录、退出、换了号（登录了又退出也算），或者已经离开了这一页：不能把人登回先提交的这个账号（同 App） */
  const overtaken = (at: SignInState) => {
    const now = signInState();
    // 凭证变成没有、而且正是本页把提交时那个已经失效的旧凭证清掉了（打开时的校验发现失效）：不算被超过
    const droppedHere = now.token === null && at.token !== null && wasExpiredLoginDropped(at.token);
    return !mountedRef.current || now.otherTabChanges !== at.otherTabChanges
      // 别的标签页的改动可能还没随 storage 事件送到：当场读共用凭证，和提交时不一样就算（退出了、换了号）
      || (now.token !== at.token && !droppedHere)
      || (now.token !== null && now.account !== at.account);
  };

  const signIn = async (
    { username, password, remember_me }: { username: string; password: string; remember_me: boolean },
    since: SignInState = signInState()
  ): Promise<SignInResult> => {
    const failed = (error: string, badPassword = false): SignInResult =>
      mountedRef.current ? { status: 'failed', error, badPassword } : { status: 'left' };

    const OVERTAKEN = 'You signed in or out in another tab while this was loading. Try again.';
    if (overtaken(since)) return failed(OVERTAKEN);

    let response: Response;
    let result: { success?: boolean; error?: string; data: Parameters<typeof saveLogin>[0] };
    try {
      response = await authenticatedFetch('/api/auth/login', {
        method: 'POST',
        // 用户名首尾的空格去掉（App 端一样）：手机输入法常在词后自动补空格
        body: JSON.stringify({ username: username.trim(), password, remember_me })
      });
      result = await response.json();
    } catch {
      return failed('Couldn’t connect. Check your connection and try again.');
    }
    if (!result.success) return failed(result.error || 'Sign-in failed. Please try again.', response.status === 401);

    if (overtaken(since)) {
      // 服务器已经下发了这次登录的 cookie：让它作废这次登录，不留一个页面不知道的登录
      void revokeSignIn(result.data.session_token);
      return failed(OVERTAKEN);
    }
    if (!remember_me && !canKeepSessionSignIn()) {
      // 没勾保持登录、浏览器却不让写 cookie：存了也是刷新就掉。这次登录作废，原来登着的账号（和它没传上的学习位置）不动
      void revokeSignIn(result.data.session_token);
      return failed('This browser is blocking cookies, so you’d be signed out right away. Allow cookies for this site, or turn on “Keep me signed in for 7 days”.');
    }
    // 原来登着的账号：saveLogin 失败时会连它的凭证一起清掉，之后就读不到是谁了，先记下
    const previousAccount = getLoginItem('user_id');
    // 换登另一个账号：原账号在这台电脑上等于退出了，没交上的复习作答先交（这时请求还带着它的凭证）。lost 是他同意丢掉的
    let lost: string[] = [];
    if (previousAccount && previousAccount !== String(result.data.user_id)) {
      const goOn = await confirmReviewSent(previousAccount, 'switch', () => mountedRef.current);
      if (!goOn || overtaken(since)) {
        void revokeSignIn(result.data.session_token);
        return goOn ? failed(OVERTAKEN) : mountedRef.current ? { status: 'cancelled' } : { status: 'left' };
      }
      lost = goOn;
    }
    // 保存登录凭证（没勾保持登录的，关浏览器即失效，见 loginStore）
    if (!saveLogin(result.data, remember_me)) {
      // 本地存不进去，服务器却已经下发了登录 cookie：页面按访客显示，请求却按 cookie 认成这个账号。
      // 让服务器作废这次登录（cookie 就是它，会一并清掉），和提示的「没登录上」一致
      void revokeSignIn(result.data.session_token);
      // saveLogin 失败时已清掉本机的登录（原先登着的账号也在内）：页面跟着退回访客，不能还显示原账号
      clearLocalLogin();
      // 原账号也一起退出了：和正常退出一样，不把它的学习位置留在这台电脑上
      if (previousAccount) {
        forgetAccountLocally(previousAccount);
        forgetReviewData(previousAccount, lost);
      }
      setUserId(ensureGuestId());
      return failed('This browser is blocking site storage, so you can’t stay signed in. Allow site data and try again.');
    }
    // 直接换登了另一个账号：原账号在这台电脑上等于退出了，同样不留它的学习位置和「今天先跳过复习」
    if (previousAccount && previousAccount !== String(result.data.user_id)) {
      forgetAccountLocally(previousAccount);
      forgetReviewData(previousAccount, lost);
      try {
        localStorage.removeItem('review-first-skipped');
      } catch {
        /* 存储不可用就算了 */
      }
    }
    // 服务器下发的登录 cookie 可能被同时在路上的另一个作废请求的响应清掉了（它在这次登录的 cookie 到之后才回来）：
    // 按刚存好的凭证补写一份（服务器下发的还在时浏览器会忽略这次写入）
    rewriteSessionCookie();
    // 学习系统随即改用账号身份；此前只存了 user_id，学习页仍用旧身份，请求里的用户与登录凭证对不上而被拒绝
    setUserId(result.data.user_id);
    return { status: 'signed-in' };
  };
  return { signIn, signInState };
};
