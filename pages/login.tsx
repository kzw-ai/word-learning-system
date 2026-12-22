import React, { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/router';
import { FormField, FormLink, FormSwitch } from '@/components/app/Form';
import NavBar, { NavButton } from '@/components/app/NavBar';
import { PrimaryButton, SecondaryButton } from '@/components/app/PillButton';
import Screen from '@/components/app/Screen';
import { Card } from '@/components/app/Section';
import { NoticeLine } from '@/components/app/icons';
import { authenticatedFetch } from '@/src/lib/authClient';
import {
  clearLocalLogin, forgetAccountLocally, revokeSignIn, rewriteSessionCookie, useLearningContext, wasExpiredLoginDropped
} from '@/src/context/LearningContext';
import { ensureGuestId, isGuestId } from '@/src/lib/guestIdentity';
import { canKeepSessionSignIn, getLoginItem, saveLogin } from '@/src/lib/loginStore';

const Login = () => {
  const router = useRouter();
  const { userId, setUserId } = useLearningContext();
  const [formData, setFormData] = useState({
    username: '',
    password: '',
    remember_me: false
  });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const deleteSectionRef = useRef<HTMLDivElement>(null);
  // 打开确认框时记下要删的是哪个账号：同一浏览器另一个标签页换登了别的账号时，
  // 这个页面发出的请求会带上新账号的凭证，后端据此拒绝，不会删错
  const [deleteTarget, setDeleteTarget] = useState<{ userId: string | null; username: string | null }>({ userId: null, username: null });
  const scrollToDelete = useRef(false);
  // 登录请求回来时这一页还在不在：离开以后回来的登录不再生效（见 handleSubmit）
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  // 别的标签页改登录（登录、退出、换号）的次数：登录请求在路上时它变了，这次登录作废（见 handleSubmit）。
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
  const openDelete = () => {
    setDeleteError(null);
    // 没有确定要删的账号就不展开：以前访客也能展开，请求不带要删的账号，后端就不核对，
    // 另一个标签页这时登录了某个账号，删掉的就是它
    if (!userId || isGuestId(userId)) {
      setDeleteError('Sign in first to delete your account.');
      return;
    }
    // 删号只认请求头里的凭证（防别的网站借 cookie 代发）：本地没有凭证（开发期切换的测试用户等）就先登录
    if (!getLoginItem('session_token')) {
      setDeleteError('Sign in again to delete your account.');
      return;
    }
    setDeleteTarget({ userId, username: getLoginItem('username') });
    setDeleteOpen(true);
  };
  // 首页账号菜单的 Delete account 带着 #delete-account 进来：直接展开确认框。
  // 身份要等挂载后才读出来（靠 cookie 认出的登录还要等服务器答复），是账号了再展开
  useEffect(() => {
    if (userId && !isGuestId(userId) && window.location.hash === '#delete-account' && !scrollToDelete.current && !deleteOpen) {
      scrollToDelete.current = true;
      openDelete();
    }
  }, [userId]);
  // 展开以后原来的链接没了：焦点交给确认框，键盘和读屏接着从这里走。
  // 展开后再滚：展开前滚的话，确认框撑开后两个按钮会落到屏幕下面。自己点开的只滚到刚好露出来
  useEffect(() => {
    if (!deleteOpen) return;
    deleteSectionRef.current?.focus({ preventScroll: true });
    deleteSectionRef.current?.scrollIntoView({ block: scrollToDelete.current ? 'center' : 'nearest' });
  }, [deleteOpen]);

  // 登录或删号进行中（同步）：同一帧里连按两次回车时 loading 还没渲染出来，靠它挡住第二次；两件事也不同时做
  const busyRef = useRef(false);
  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busyRef.current || loading || deleting) return;
    busyRef.current = true;
    setError(null);
    setLoading(true);
    // 提交时的登录状态：请求回来时别的标签页登录、退出、换了号（登录了又退出也算），或者已经离开了这一页，
    // 这次登录就作废，不能把人登回先提交的这个账号（同 App）
    const tokenAtSubmit = getLoginItem('session_token');
    const accountAtSubmit = getLoginItem('user_id');
    const changesAtSubmit = otherTabSignInChangesRef.current;

    try {
      const response = await authenticatedFetch('/api/auth/login', {
        method: 'POST',
        // 用户名首尾的空格去掉（App 端一样）：手机输入法常在词后自动补空格
        body: JSON.stringify({ ...formData, username: formData.username.trim() })
      });

      const result = await response.json();

      const nowToken = getLoginItem('session_token');
      // 凭证变成没有、而且正是本页把提交时那个已经失效的旧凭证清掉了（打开时的校验发现失效）：不算被超过
      const droppedHere = nowToken === null && tokenAtSubmit !== null && wasExpiredLoginDropped(tokenAtSubmit);
      const overtaken = !mountedRef.current || otherTabSignInChangesRef.current !== changesAtSubmit
        // 别的标签页的改动可能还没随 storage 事件送到：当场读共用凭证，和提交时不一样就算（退出了、换了号）
        || (nowToken !== tokenAtSubmit && !droppedHere)
        || (nowToken !== null && getLoginItem('user_id') !== accountAtSubmit);
      if (result.success && overtaken) {
        // 服务器已经下发了这次登录的 cookie：让它作废这次登录，不留一个页面不知道的登录
        void revokeSignIn(result.data.session_token);
        if (mountedRef.current) setError('You signed in or out in another tab while this was loading. Try again.');
        return;
      }
      if (result.success && !formData.remember_me && !canKeepSessionSignIn()) {
        // 没勾保持登录、浏览器却不让写 cookie：存了也是刷新就掉。这次登录作废，原来登着的账号（和它没传上的学习位置）不动
        void revokeSignIn(result.data.session_token);
        if (mountedRef.current) {
          setError('This browser is blocking cookies, so a sign-in that ends with the browser can’t be kept. Allow cookies for this site, or tick “Keep me signed in”.');
        }
        return;
      }
      if (result.success) {
        // 原来登着的账号：saveLogin 失败时会连它的凭证一起清掉，之后就读不到是谁了，先记下
        const previousAccount = getLoginItem('user_id');
        // 保存登录凭证（没勾保持登录的，关浏览器即失效，见 loginStore）
        if (!saveLogin(result.data, formData.remember_me)) {
          // 本地存不进去，服务器却已经下发了登录 cookie：页面按访客显示，请求却按 cookie 认成这个账号。
          // 让服务器作废这次登录（cookie 就是它，会一并清掉），和提示的「没登录上」一致
          void revokeSignIn(result.data.session_token);
          // saveLogin 失败时已清掉本机的登录（原先登着的账号也在内）：页面跟着退回访客，不能还显示原账号
          clearLocalLogin();
          // 原账号也一起退出了：和正常退出一样，不把它的学习位置留在这台电脑上
          if (previousAccount) forgetAccountLocally(previousAccount);
          setUserId(ensureGuestId());
          setError('This browser is blocking site storage, so you can’t stay signed in. Allow site data and try again.');
          return;
        }
        // 直接换登了另一个账号：原账号在这台电脑上等于退出了，同样不留它的学习位置和「今天先跳过复习」
        if (previousAccount && previousAccount !== String(result.data.user_id)) {
          forgetAccountLocally(previousAccount);
          try {
            localStorage.removeItem('review-first-skipped');
          } catch {
            /* 存储不可用就算了 */
          }
        }
        // 服务器下发的登录 cookie 可能被同时在路上的另一个作废请求的响应清掉了（它在这次登录的 cookie 到之后才回来）：
        // 按刚存好的凭证补写一份（服务器下发的还在时浏览器会忽略这次写入）
        rewriteSessionCookie();
        // 学习系统随即改用账号身份；此前只存了 user_id，学习页仍用旧身份，
        // 请求里的用户与登录凭证对不上而被拒绝
        setUserId(result.data.user_id);

        // 跳转到首页
        router.push('/');
      } else if (mountedRef.current) {
        setError(result.error || 'Sign-in failed');
      }
    } catch (err) {
      if (mountedRef.current) setError('Network error. Please try again later.');
    } finally {
      busyRef.current = false;
      if (mountedRef.current) setLoading(false);
    }
  };

  const handleDeleteAccount = async () => {
    const target = deleteTarget.userId;
    if (!target || busyRef.current || loading || deleting) return;
    busyRef.current = true;
    setDeleting(true);
    setDeleteError(null);
    try {
      const response = await authenticatedFetch('/api/auth/account/delete', {
        method: 'POST',
        body: JSON.stringify({ confirm_user_id: target }),
      });
      const result = await response.json();
      if (response.ok && result.success) {
        const current = getLoginItem('session_token') ? getLoginItem('user_id') : null;
        if (!current || current === target) {
          // 清除本地登录态，退回访客身份。等响应时别的标签页重新登了同一个账号也一样清：
          // 账号删了，那次登录也跟着作废了
          clearLocalLogin();
          setUserId(ensureGuestId());
        } else {
          // 等响应的时候别的标签页登录了另一个账号：只忘掉被删的账号，不动那个新登录
          forgetAccountLocally(target);
          setUserId(current);
        }
        router.push('/');
      } else {
        setDeleteError(
          response.status === 401
            ? 'Sign in first to delete your account.'
            : response.status === 409
              ? 'You signed in to a different account in another tab. Reload this page and try again.'
              : (result.error || 'Could not delete the account.')
        );
      }
    } catch {
      setDeleteError('Network error. Please try again later.');
    } finally {
      // 删号响应（哪怕响应体没读完）可能已让浏览器清掉登录 cookie，而本机这时登着别的账号（等响应时
      // 别的标签页登录的）：按共用凭证补写一份。没有登录凭证、或 cookie 本来就在时什么也不改
      rewriteSessionCookie();
      busyRef.current = false;
      setDeleting(false);
    }
  };

  return (
    <Screen nav={<NavBar title="Sign in" left={<NavButton direction="back" onClick={() => router.push('/')}>Home</NavButton>} />}>
      <main className="w-full desk:max-w-[440px] mx-auto flex flex-col gap-5 pb-[env(safe-area-inset-bottom)] desk:pb-10">
        <p className="text-[17px] desk:text-lg text-ios-secondary">Sign in to continue learning.</p>

        <form onSubmit={handleSubmit} className="flex flex-col gap-5">
          <div className="flex flex-col gap-4">
            <FormField
              id="username"
              label="Username or email"
              value={formData.username}
              onChange={(e) => setFormData({ ...formData, username: e.target.value })}
              placeholder="Username or email"
              autoComplete="username"
              required
            />
            <FormField
              id="password"
              label="Password"
              password
              value={formData.password}
              onChange={(e) => setFormData({ ...formData, password: e.target.value })}
              placeholder="Password"
              autoComplete="current-password"
              required
            />
            <FormSwitch
              id="remember"
              label="Keep me signed in for 7 days"
              checked={formData.remember_me}
              onChange={(checked) => setFormData({ ...formData, remember_me: checked })}
            />
          </div>
          {error && <NoticeLine role="alert">{error}</NoticeLine>}
          {/* 删号进行中不能同时登录（两个操作都改共用的登录凭证，交错时谁先谁后说不清） */}
          <PrimaryButton type="submit" loading={loading} disabled={deleting}>Sign in</PrimaryButton>
        </form>

        <div className="flex flex-col">
          <FormLink action="Sign up" onClick={() => router.push('/register')}>No account yet?</FormLink>
          <FormLink action="Privacy policy" onClick={() => router.push('/privacy')} />
        </div>

        {/* 测试账号只在开发库里有密码（生产启动时不设测试密码，见 migrate_auth_system） */}
        {process.env.NODE_ENV !== 'production' && (
          <p className="text-center text-[15px] text-ios-secondary">Test accounts use the password <code>password123</code></p>
        )}

        {/* 删除账号（上架要求：App 内可删除账号） */}
        <div id="delete-account" ref={deleteSectionRef} tabIndex={-1} className="flex flex-col gap-3 outline-none">
          {deleteError && <NoticeLine role="alert" className="justify-center">{deleteError}</NoticeLine>}
          {deleteOpen ? (
            <Card className="p-5 flex flex-col gap-3">
              <h2 className="text-[17px] desk:text-lg font-semibold leading-snug text-ios-label">
                {deleteTarget.username
                  ? <>Delete the account <span className="break-words [overflow-wrap:anywhere]">{deleteTarget.username}</span> permanently?</>
                  : 'Delete your account permanently?'}
              </h2>
              <p className="text-[15px] desk:text-base leading-snug text-ios-secondary">This deletes your account and all learning records. This cannot be undone.</p>
              <div className="mt-1 flex flex-col gap-2">
                {/* 登录进行中同样不能删号 */}
                <SecondaryButton onCard destructive loading={deleting} disabled={loading} onClick={handleDeleteAccount}>Delete permanently</SecondaryButton>
                <SecondaryButton onCard disabled={deleting} onClick={() => setDeleteOpen(false)}>Cancel</SecondaryButton>
              </div>
            </Card>
          ) : (
            <FormLink action="Delete my account" onClick={openDelete} />
          )}
        </div>
      </main>
    </Screen>
  );
};

export default Login;
