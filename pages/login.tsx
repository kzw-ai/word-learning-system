import React, { useEffect, useRef, useState } from 'react';
import Head from 'next/head';
import { useRouter } from 'next/router';
import { ShieldCheck, UserRound } from 'lucide-react';
import { focusFirstError, FormError, FormField, FormLink, FormSwitch } from '@/components/app/Form';
import NavBar, { NavIconButton } from '@/components/app/NavBar';
import { PageTitle } from '@/components/app/PageTitle';
import { PrimaryButton, SecondaryButton } from '@/components/app/PillButton';
import Screen from '@/components/app/Screen';
import { ListRow, Panel } from '@/components/app/Section';
import { authenticatedFetch } from '@/src/lib/authClient';
import { clearLocalLogin, forgetAccountLocally, rewriteSessionCookie, useLearningContext } from '@/src/context/LearningContext';
import { useLearningSession } from '@/src/context/LearningSessionContext';
import { useClickSettle } from '@/src/hooks/useClickSettle';
import { useSignIn } from '@/src/hooks/useSignIn';
import { ensureGuestId, isGuestId } from '@/src/lib/guestIdentity';
import { canGoBackInApp } from '@/src/lib/inAppHistory';
import { getLoginItem } from '@/src/lib/loginStore';
import { forgetReviewData } from '@/src/lib/reviewRound';

/**
 * 浏览器标签页的标题跟着这一页显示的内容走：登录表单是 Sign in，账号页是 Account。
 * _app 也给每一页写了标题，两边都写时最后渲染的生效，它在学习位置变化时会再渲染一次，所以这里也跟着学习位置渲染，总在它后面
 */
const TabTitle = ({ children }: { children: string }) => {
  useLearningSession();
  return <Head><title>{`${children} · Word Learning`}</title></Head>;
};

const Login = () => {
  const router = useRouter();
  const { userId, setUserId, signOut } = useLearningContext();
  const { signIn } = useSignIn();
  const [formData, setFormData] = useState({
    username: '',
    password: '',
    remember_me: false
  });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // 哪一格没填
  const [fieldErrors, setFieldErrors] = useState<{ username?: string; password?: string }>({});
  // 登录成了，正在回首页：页面保持原样，不先闪一下另一种样子（身份这时已经变了）
  const [leaving, setLeaving] = useState(false);
  // 已经登录、要换一个账号登，或者要先重新登一次才能删号：显示登录表单
  const [wantsForm, setWantsForm] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  // 删号成了：留在这一页说一声，不直接跳回首页（那里看不出账号是删了还是只是退出了）
  const [deleted, setDeleted] = useState(false);
  // 撤不回来的操作：确认框刚出现的片刻里不收「Delete permanently」。在设置页连点两下 Delete account，
  // 第二下正好落在它上面，那句确认还没看到账号就没了
  const settleDelete = useClickSettle(deleteOpen);
  const deleteSectionRef = useRef<HTMLDivElement>(null);
  // 打开确认框时记下要删的是哪个账号：同一浏览器另一个标签页换登了别的账号时，
  // 这个页面发出的请求会带上新账号的凭证，后端据此拒绝，不会删错
  const [deleteTarget, setDeleteTarget] = useState<{ userId: string | null; username: string | null }>({ userId: null, username: null });
  const openDelete = () => {
    setDeleteError(null);
    // 没有确定要删的账号就不展开：以前访客也能展开，请求不带要删的账号，后端就不核对，
    // 另一个标签页这时登录了某个账号，删掉的就是它
    if (!userId || isGuestId(userId)) {
      setError('Sign in first to delete your account.');
      return;
    }
    // 删号只认请求头里的凭证（防别的网站借 cookie 代发）：本地没有凭证（开发期切换的测试用户等）就先登录
    if (!getLoginItem('session_token')) {
      setWantsForm(true);
      setError('Sign in again to delete your account.');
      return;
    }
    setDeleteTarget({ userId, username: getLoginItem('username') });
    setDeleteOpen(true);
  };
  // 从哪里来的回哪里去（设置页、注册页）；直接打开这个网址的回首页
  const goBack = () => (canGoBackInApp() ? router.back() : router.push('/'));
  // 设置页的 Delete account 带着 #delete-account 进来：直接是确认框，Cancel 回设置页。
  // 身份要等挂载后才读出来（靠 cookie 认出的登录还要等服务器答复），知道是谁了再展开；没登录的提示先登录
  const [fromSettings, setFromSettings] = useState(false);
  useEffect(() => {
    if (userId && window.location.hash === '#delete-account' && !fromSettings) {
      setFromSettings(true);
      openDelete();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userId]);
  // 展开以后原来的按钮没了：焦点交给确认框，键盘和读屏接着从这里走；取消以后还给 Delete account
  const deleteLinkRef = useRef<HTMLDivElement>(null);
  const wasDeleteOpen = useRef(false);
  useEffect(() => {
    if (deleteOpen) deleteSectionRef.current?.focus({ preventScroll: true });
    else if (wasDeleteOpen.current) deleteLinkRef.current?.querySelector('button')?.focus();
    wasDeleteOpen.current = deleteOpen;
  }, [deleteOpen]);
  const closeDelete = () => {
    if (fromSettings) {
      goBack();
      return;
    }
    setDeleteOpen(false);
  };

  // 登录或删号进行中（同步）：同一帧里连按两次回车时 loading 还没渲染出来，靠它挡住第二次；两件事也不同时做
  const busyRef = useRef(false);
  const badPasswords = useRef(0);
  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busyRef.current || loading || deleting) return;
    const missing = {
      username: formData.username.trim() ? undefined : 'Enter your username or email.',
      password: formData.password ? undefined : 'Enter your password.'
    };
    setFieldErrors(missing);
    setError(null);
    if (focusFirstError(missing)) return;
    busyRef.current = true;
    setLoading(true);
    const result = await signIn(formData);
    busyRef.current = false;
    if (result.status === 'left') return;
    if (result.status === 'cancelled') {
      setLoading(false);
      return;
    }
    if (result.status === 'failed') {
      setLoading(false);
      if (result.badPassword) badPasswords.current += 1;
      // 现在没有找回密码：连着两次不对，多半是忘了，说清楚，不让人一直找「Forgot password」
      setError(result.badPassword && badPasswords.current > 1
        ? `${result.error.replace(/([^.!?])$/, '$1.')} Passwords can’t be reset yet, so if you’ve forgotten yours, you’ll need a new account.`
        : result.error);
      return;
    }
    // 按钮一直转圈到页面换掉；没跳成才解开
    setLeaving(true);
    const moved = await router.push('/').catch(() => false);
    if (!moved) {
      setLoading(false);
      setLeaving(false);
    }
  };

  const handleSignOut = async () => {
    if (signingOut) return;
    setSigningOut(true);
    setError(null);
    const result = await signOut();
    setSigningOut(false);
    if (result === 'failed') setError('Couldn’t sign out. Check your connection and try again.');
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
        setDeleted(true);
        forgetReviewData(target);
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
      } else if (response.status === 401) {
        // 登录失效了：确认框里没有登录的地方，换成登录表单
        setDeleteOpen(false);
        setWantsForm(true);
        setError('Sign in again to delete your account.');
      } else {
        setDeleteError(
          response.status === 409
            ? 'You signed in to a different account in another tab. Reload this page and try again.'
            : (result.error || 'Couldn’t delete the account. Please try again.')
        );
      }
    } catch {
      setDeleteError('Couldn’t connect. Check your connection and try again.');
    } finally {
      // 删号响应（哪怕响应体没读完）可能已让浏览器清掉登录 cookie，而本机这时登着别的账号（等响应时
      // 别的标签页登录的）：按共用凭证补写一份。没有登录凭证、或 cookie 本来就在时什么也不改
      rewriteSessionCookie();
      busyRef.current = false;
      setDeleting(false);
    }
  };

  const signedIn = Boolean(userId) && !isGuestId(userId);
  // 已经登录的人看到的是账号页，不是一张空的登录表单（以前点 Delete account 落在登录表单底下，像跳错了页、像已经被登出）
  const viewNow = signedIn && !wantsForm ? 'account' : 'form';
  const shownView = useRef(viewNow);
  if (!leaving && !loading && !deleting) shownView.current = viewNow;

  if (deleted) {
    return (
      <Screen center nav={<NavBar />} footer={<PrimaryButton onClick={() => router.push('/')}>Back to home</PrimaryButton>}>
        <TabTitle>Account</TabTitle>
        <main>
          <PageTitle sub="Your account and its learning records are gone. You can keep studying without an account.">Account deleted</PageTitle>
        </main>
      </Screen>
    );
  }

  if (shownView.current === 'account') {
    const name = deleteTarget.username ?? getLoginItem('username');
    return (
      <Screen nav={<NavBar left={<NavIconButton kind="back" label="Back" disabled={deleting} onClick={deleteOpen ? closeDelete : goBack} />} />}>
        <TabTitle>Account</TabTitle>
        <main ref={deleteSectionRef} tabIndex={-1} className="flex-1 flex flex-col gap-5 outline-none pb-[var(--safe-b)]">
          {deleteOpen ? (
            <>
              {/* 长用户名放不进标题的一行，会从名字中间断开：单独写在说明上面 */}
              <PageTitle
                sub={<>
                  {name && name.length > 16 && <span className="block font-semibold text-ios-label [overflow-wrap:anywhere]">{name}</span>}
                  This deletes your account and all learning records. This cannot be undone.
                </>}
              >
                {name && name.length <= 16
                  ? <>Delete the account <span className="break-words [overflow-wrap:anywhere]">{name}</span> permanently?</>
                  : 'Delete your account permanently?'}
              </PageTitle>
              {deleteError && <FormError>{deleteError}</FormError>}
              {/* 跟在说明后面，不放屏幕底部：设置页的 Delete account 在下半屏，连着点会落到它上面 */}
              <div className="flex flex-col gap-2.5">
                <SecondaryButton destructive loading={deleting} {...settleDelete(handleDeleteAccount)}>Delete permanently</SecondaryButton>
                <SecondaryButton disabled={deleting} onClick={closeDelete}>Cancel</SecondaryButton>
              </div>
            </>
          ) : (
            <>
              <PageTitle sub={<><span className="whitespace-nowrap">Signed in as</span> <span className="font-semibold text-ios-label break-words [overflow-wrap:anywhere]">{name || 'your account'}</span></>}>Account</PageTitle>
              {error && <FormError>{error}</FormError>}
              <Panel>
                <ListRow icon={UserRound} label="Sign in to a different account" onClick={() => setWantsForm(true)} />
                <ListRow icon={ShieldCheck} label="Privacy policy" onClick={() => router.push('/privacy')} />
              </Panel>
              <div className="flex flex-col gap-2">
                <SecondaryButton loading={signingOut} onClick={handleSignOut}>Sign out</SecondaryButton>
                {/* 删除账号（上架要求：App 内可删除账号） */}
                <div ref={deleteLinkRef} className="contents">
                  <FormLink action="Delete account" destructive onClick={openDelete} />
                </div>
              </div>
            </>
          )}
        </main>
      </Screen>
    );
  }

  return (
    <Screen nav={<NavBar left={<NavIconButton kind="back" label="Back" onClick={goBack} />} />}>
      <TabTitle>Sign in</TabTitle>
      {/* 还不知道登录着没有：先不显示表单，免得登录着的人看到它闪一下 */}
      <main className={`flex-1 flex flex-col gap-5 pb-[var(--safe-b)] ${userId ? '' : 'invisible'}`}>
        <PageTitle sub="Keep your progress on every device.">Sign in</PageTitle>
        <form onSubmit={handleSubmit} noValidate className="flex flex-col gap-5">
          <div className="flex flex-col gap-4">
            <FormField
              id="username"
              label="Username or email"
              value={formData.username}
              onChange={(e) => {
                setFormData({ ...formData, username: e.target.value });
                setFieldErrors(f => ({ ...f, username: undefined }));
              }}
              error={fieldErrors.username}
              autoComplete="username"
              enterKeyHint="next"
              required
            />
            <FormField
              id="password"
              label="Password"
              password
              value={formData.password}
              onChange={(e) => {
                setFormData({ ...formData, password: e.target.value });
                setFieldErrors(f => ({ ...f, password: undefined }));
              }}
              error={fieldErrors.password}
              autoComplete="current-password"
              enterKeyHint="go"
              required
            />
            <FormSwitch
              id="remember"
              label="Keep me signed in for 7 days"
              checked={formData.remember_me}
              onChange={(checked) => setFormData({ ...formData, remember_me: checked })}
            />
          </div>
          {error && <FormError>{error}</FormError>}
          <PrimaryButton type="submit" loading={loading}>Sign in</PrimaryButton>
        </form>

        <div className="flex flex-col">
          <FormLink action="Sign up" onClick={() => router.push('/register')}>No account yet?</FormLink>
          <FormLink action="Privacy policy" onClick={() => router.push('/privacy')} />
        </div>

        {/* 测试账号只在开发库里有密码（生产启动时不设测试密码，见 migrate_auth_system） */}
        {process.env.NODE_ENV !== 'production' && (
          <p className="text-center text-note text-ios-secondary">Test accounts use the password <code>password123</code></p>
        )}
      </main>
    </Screen>
  );
};

export default Login;
