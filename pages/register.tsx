import React, { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/router';
import { focusFirstError, FormError, FormField, FormLink, FormSwitch } from '@/components/app/Form';
import NavBar, { NavIconButton } from '@/components/app/NavBar';
import { PageTitle } from '@/components/app/PageTitle';
import { PrimaryButton } from '@/components/app/PillButton';
import Screen from '@/components/app/Screen';
import { ResultIcon } from '@/components/app/icons';
import { authenticatedFetch } from '@/src/lib/authClient';
import { useSignIn } from '@/src/hooks/useSignIn';
import { canGoBackInApp } from '@/src/lib/inAppHistory';
import { storedGuestId } from '@/src/lib/guestIdentity';
import { getLoginItem, isLoginExpiredWithBrowser } from '@/src/lib/loginStore';
import { moveReviewData, sendBeforeSignUp } from '@/src/lib/reviewRound';
import { wasSignedInWhenSignUpStarted } from '@/src/context/LearningContext';

type Field = 'username' | 'email' | 'password' | 'confirmPassword';
/** 服务器说的是哪一格：写到那一格下面，光标也移过去 */
const fieldOf = (message: string): Field | null =>
  /email/i.test(message) && !/^Usernames/.test(message) ? 'email' : /username/i.test(message) && !/password/i.test(message) ? 'username'
    : /password/i.test(message) && !/username/i.test(message) ? 'password' : null;

const Register = () => {
  const router = useRouter();
  const [formData, setFormData] = useState({
    username: '',
    password: '',
    confirmPassword: '',
    email: '',
    remember_me: false
  });
  const { signIn, signInState } = useSignIn();
  // 注册请求在路上时用浏览器的后退离开了：不再替人登录
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  // 提交中（同步）：同一帧里连按两次回车时 loading 还没渲染出来，靠它挡住第二次
  const busyRef = useRef(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<Field, string>>>({});
  const [success, setSuccess] = useState(false);
  // 注册完接着用同一个账号密码登录上了；没登上（或者访客记录没并进去）时请人自己去登录页
  const [signedIn, setSignedIn] = useState(false);
  // 账号建好了，但访客的学习记录没并进去（后端只在注册时并一次）：记录还在这个浏览器的访客身份下，退出账号就回到它
  const [guestKept, setGuestKept] = useState(false);
  // 这张注册表是不是在登录着的时候打开、填写的：登录着注册不并访客（访客记录可能是共用这台电脑的另一个人的）。
  // 填表期间登录失效被清掉（本页不提示、直接退回访客）时，提交的请求已经是访客的了，靠这个告诉服务器仍然不并
  const signedInSeenRef = useRef(false);
  // 登录着：有登录凭证，而且不是随浏览器关闭就该作废的那种（没勾保持登录、浏览器关过又打开：它马上会被清掉，
  // 这个页面的 effect 比清它的 LearningProvider 先跑，不能把它当成登录着）
  const signedInNow = () => Boolean(getLoginItem('session_token')) && !isLoginExpiredWithBrowser();
  useEffect(() => {
    // 点「注册」时还登录着、注册页加载出来之前登录失效被清掉的，同样算登录着开始的
    if (signedInNow() || wasSignedInWhenSignUpStarted()) signedInSeenRef.current = true;
    const onStorage = (e: StorageEvent) => {
      if (e.storageArea === window.localStorage && e.key === 'session_token' && e.newValue) signedInSeenRef.current = true;
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busyRef.current) return;
    setError(null);

    // 一次把每一格的问题都标出来，光标移到第一处（顺序同表单，从上到下）
    const username = formData.username.trim();
    const email = formData.email.trim();
    const problems: Record<Field, string | undefined> = {
      username: !username ? 'Enter a username.' : username.includes('@') ? 'Usernames can’t contain @. Put your email in the email field.'
        : username.length < 2 || username.length > 30 ? 'Use 2 to 30 characters.' : undefined,
      email: email && !/^\S+@\S+\.\S+$/.test(email) ? 'Enter a full email address, or leave it empty.' : undefined,
      password: formData.password.length < 6 ? 'Use at least 6 characters.' : undefined,
      confirmPassword: formData.password !== formData.confirmPassword ? 'The passwords don’t match.' : undefined
    };
    setFieldErrors(problems);
    if (focusFirstError(problems)) return;

    busyRef.current = true;
    setLoading(true);
    // 混合复习存在本机的（没做完的一轮、没交上的作答）在这个访客名下，并了号跟着改
    const guest = storedGuestId();
    // 点 Sign up 这一刻的登录状态：注册回来时别的标签页登录了别的账号，就不自动登录，请人自己去登
    const signInAtSubmit = signInState();

    try {
      if (guest && !await sendBeforeSignUp(guest)) {
        if (mountedRef.current) setError('Some of your answers haven’t been saved yet. Check your connection and try again.');
        return;
      }
      // 等的时候离开了这一页：还没发，不注册了
      if (!mountedRef.current) return;
      const response = await authenticatedFetch('/api/auth/register', {
        method: 'POST',
        body: JSON.stringify({
          username: formData.username,
          password: formData.password,
          email: formData.email || null,
          ...(signedInSeenRef.current || signedInNow() ? { skip_guest_merge: true } : {})
        })
      });

      const result = await response.json();
      const merged = result.success && ['done', 'none'].includes(result.data?.guest_merge) && result.data?.user_id;
      // 已经离开这一页也要改：服务器那边并完了，没做完的一轮要在新账号名下才接着做得了
      if (guest && merged) moveReviewData(guest, String(merged));
      if (!mountedRef.current) return;

      if (result.success) {
        const mergeFailed = result.data?.guest_merge === 'failed';
        // 直接登录，不用把刚填的再填一遍。访客记录没并进去的先说清楚：登录以后看不到它，会以为丢了
        if (!mergeFailed) {
          const signedInNowWith = await signIn({ username: formData.username, password: formData.password, remember_me: formData.remember_me }, signInAtSubmit);
          if (signedInNowWith.status === 'left') return;
          setSignedIn(signedInNowWith.status === 'signed-in');
        }
        setGuestKept(mergeFailed);
        setSuccess(true);
      } else {
        const message: string = result.error || 'Sign-up failed. Please try again.';
        const field = fieldOf(message);
        if (field) {
          setFieldErrors({ [field]: /[.!?]$/.test(message) ? message : `${message}.` });
          document.getElementById(field)?.focus();
        } else {
          setError(message);
        }
      }
    } catch (err) {
      // 超时、断网：请求可能已经到了服务器、账号已经建好（只是响应没回来），再点注册会说用户名已被占用
      setError('We couldn’t confirm your sign-up. Check your connection. If the account was created, sign in with this username and password.');
    } finally {
      busyRef.current = false;
      setLoading(false);
    }
  };

  const set = (field: Field) => (e: React.ChangeEvent<HTMLInputElement>) => {
    setFormData({ ...formData, [field]: e.target.value });
    setFieldErrors(f => ({ ...f, [field]: undefined }));
  };

  if (success) {
    return (
      <Screen
        center
        nav={<NavBar />}
        footer={signedIn
          ? <PrimaryButton onClick={() => router.push('/')}>Continue</PrimaryButton>
          : <PrimaryButton onClick={() => router.push('/login')}>Sign in</PrimaryButton>}
      >
        <main className="flex flex-col items-center">
          <ResultIcon correct className="pop-in w-11 h-11" />
          <PageTitle
            className="mt-4"
            sub={guestKept
              ? 'Your account is ready, but your progress so far couldn’t be moved into it. It’s still in this browser under your guest profile: sign in to use your new account, and sign out any time to get back to it.'
              : signedIn ? 'You’re signed in, and your progress is saved to your account.' : 'Your account is ready. Sign in to start using it.'}
          >
            You’re signed up!
          </PageTitle>
        </main>
      </Screen>
    );
  }

  return (
    // 注册请求在路上时不能从这里离开：账号可能已经建好、进度也并进去了，人却不知道，回到首页看到的是空的
    <Screen
      nav={<NavBar left={<NavIconButton kind="back" label="Back" disabled={loading} onClick={() => (canGoBackInApp() ? router.back() : router.push('/'))} />} />}
      // 四格填下来，矮屏上跟在表单后面的按钮要滚很远才看到：固定在屏幕底部，出错的话也写在它上面
      footer={
        <>
          {error && <div className="mb-3"><FormError>{error}</FormError></div>}
          <PrimaryButton type="submit" form="sign-up" loading={loading}>Sign up</PrimaryButton>
        </>
      }
    >
      <main className="flex-1 flex flex-col gap-5 short:gap-2">
        <PageTitle sub="Keep your progress on every device.">Sign up</PageTitle>

        <form id="sign-up" onSubmit={handleSubmit} noValidate>
          <div className="flex flex-col gap-4 short:gap-2">
            <FormField id="username" label="Username" value={formData.username} onChange={set('username')} error={fieldErrors.username} autoComplete="username" enterKeyHint="next" required />
            <FormField id="email" label="Email (optional)" type="email" value={formData.email} onChange={set('email')} error={fieldErrors.email} hint="You can sign in with it" autoComplete="email" enterKeyHint="next" />
            <FormField id="password" label="Password" password value={formData.password} onChange={set('password')} error={fieldErrors.password} hint="At least 6 characters" autoComplete="new-password" enterKeyHint="next" required />
            <FormField id="confirmPassword" label="Confirm password" password value={formData.confirmPassword} onChange={set('confirmPassword')} error={fieldErrors.confirmPassword} autoComplete="new-password" enterKeyHint="go" required />
            <FormSwitch id="remember" label="Keep me signed in for 7 days" checked={formData.remember_me} onChange={remember_me => setFormData({ ...formData, remember_me })} />
            {/* 现在没有找回密码：填的时候就说，不等忘了才知道 */}
            <p className="-mt-1.5 short:mt-0 text-note text-balance text-ios-secondary">Keep your password safe. It can’t be reset yet.</p>
          </div>
        </form>

        <div className="flex flex-col">
          <FormLink action="Sign in" disabled={loading} onClick={() => router.push('/login')}>Already have an account?</FormLink>
          <FormLink action="Privacy policy" disabled={loading} onClick={() => router.push('/privacy')} />
        </div>
      </main>
    </Screen>
  );
};

export default Register;
