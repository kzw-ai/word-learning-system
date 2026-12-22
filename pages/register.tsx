import React, { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/router';
import { FormField, FormLink } from '@/components/app/Form';
import NavBar, { NavButton } from '@/components/app/NavBar';
import { PrimaryButton } from '@/components/app/PillButton';
import Screen from '@/components/app/Screen';
import { MessageCard } from '@/components/app/Section';
import { DoneIcon, NoticeLine } from '@/components/app/icons';
import { authenticatedFetch } from '@/src/lib/authClient';
import { getLoginItem, isLoginExpiredWithBrowser } from '@/src/lib/loginStore';
import { wasSignedInWhenSignUpStarted } from '@/src/context/LearningContext';

const LANGUAGES = [
  { value: 'English', label: 'English' },
  { value: 'Spanish', label: 'Español' },
  { value: 'French', label: 'Français' },
  { value: 'German', label: 'Deutsch' },
  { value: 'Japanese', label: '日本語' },
  { value: 'Korean', label: '한국어' },
];

const Register = () => {
  const router = useRouter();
  const [formData, setFormData] = useState({
    username: '',
    password: '',
    confirmPassword: '',
    email: '',
    native_language: 'English'
  });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState(false);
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
  // 注册成功后 3 秒自动去登录页。访客记录没并进去时不跳：留时间看清说明（同 App）。
  // 定时器跟着成功页走：先点了 Sign in now、或已离开这一页（包括请求还没回来就离开）都不会再把人拉回登录页
  useEffect(() => {
    if (!success || guestKept) return;
    const timer = setTimeout(() => router.push('/login'), 3000);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [success, guestKept]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    // 客户端验证
    if (formData.password !== formData.confirmPassword) {
      setError('The passwords don’t match');
      return;
    }

    if (formData.password.length < 6) {
      setError('Use at least 6 characters for the password');
      return;
    }

    if (!formData.username.trim()) {
      setError('Please enter a username');
      return;
    }

    setLoading(true);

    try {
      const response = await authenticatedFetch('/api/auth/register', {
        method: 'POST',
        body: JSON.stringify({
          username: formData.username,
          password: formData.password,
          email: formData.email || null,
          native_language: formData.native_language,
          ...(signedInSeenRef.current || signedInNow() ? { skip_guest_merge: true } : {})
        })
      });

      const result = await response.json();

      if (result.success) {
        const mergeFailed = result.data?.guest_merge === 'failed';
        setGuestKept(mergeFailed);
        setSuccess(true);
      } else {
        setError(result.error || 'Sign-up failed');
      }
    } catch (err) {
      // 超时、断网：请求可能已经到了服务器、账号已经建好（只是响应没回来），再点注册会说用户名已被占用
      setError('We couldn’t confirm your sign-up. Check your connection. If the account was created, sign in with this username and password.');
    } finally {
      setLoading(false);
    }
  };

  const set = (field: keyof typeof formData) => (e: React.ChangeEvent<HTMLInputElement>) => setFormData({ ...formData, [field]: e.target.value });

  if (success) {
    return (
      <Screen
        nav={<NavBar title="Sign up" />}
        footer={<PrimaryButton onClick={() => router.push('/login')}>Sign in now</PrimaryButton>}
      >
        <MessageCard icon={<DoneIcon />} title="You’re signed up!">
          {guestKept
            ? 'Your account is ready, but your progress so far couldn’t be moved into it. It’s still in this browser under your guest profile: sign in to use your new account, and sign out any time to get back to it.'
            : 'Your account is ready. Taking you to sign in…'}
        </MessageCard>
      </Screen>
    );
  }

  return (
    <Screen nav={<NavBar title="Sign up" left={<NavButton direction="back" onClick={() => router.push('/')}>Home</NavButton>} />}>
      <main className="w-full desk:max-w-[440px] mx-auto flex flex-col gap-5 pb-[env(safe-area-inset-bottom)] desk:pb-10">
        <p className="text-[17px] desk:text-lg leading-snug text-balance text-ios-secondary">Create an account to keep your progress on any device.</p>

        <form onSubmit={handleSubmit} className="flex flex-col gap-5">
          <div className="flex flex-col gap-4">
            <FormField id="username" label="Username" value={formData.username} onChange={set('username')} placeholder="Username" autoComplete="username" required />
            <FormField id="email" label="Email (optional)" type="email" value={formData.email} onChange={set('email')} placeholder="Email" autoComplete="email" />
            <FormField id="password" label="Password" password value={formData.password} onChange={set('password')} hint="At least 6 characters" placeholder="Password" autoComplete="new-password" required />
            <FormField id="confirmPassword" label="Confirm password" password value={formData.confirmPassword} onChange={set('confirmPassword')} placeholder="Type it again" autoComplete="new-password" required />

            <fieldset className="flex flex-col gap-1.5">
              <legend className="mb-1.5 px-1 text-[15px] desk:text-base font-semibold text-ios-secondary">Native language</legend>
              {/* 选中样式同练习选项：蓝色细框加浅蓝底 */}
              <div className="flex flex-wrap gap-2">
                {LANGUAGES.map(({ value, label }) => {
                  const active = formData.native_language === value;
                  return (
                    <label
                      key={value}
                      className={`relative min-h-10 px-4 inline-flex items-center rounded-full border-2 text-[15px] desk:text-base text-ios-label cursor-pointer transition-colors has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ios-tint has-[:focus-visible]:ring-offset-2 has-[:focus-visible]:ring-offset-ios-bg ${
                        active ? 'border-ios-tint bg-ios-tint-bg font-semibold' : 'border-transparent bg-ios-surface font-medium hover:border-ios-separator'
                      }`}
                    >
                      <input type="radio" name="native_language" value={value} checked={active} onChange={set('native_language')} className="sr-only" />
                      {label}
                    </label>
                  );
                })}
              </div>
            </fieldset>
          </div>
          {/* 紧挨着按钮：放在表单最上面的话，小屏上点完按钮看不到，像是没反应 */}
          {error && <NoticeLine role="alert">{error}</NoticeLine>}
          <PrimaryButton type="submit" loading={loading}>Sign up</PrimaryButton>
        </form>

        <FormLink action="Sign in" onClick={() => router.push('/login')}>Already have an account?</FormLink>
      </main>
    </Screen>
  );
};

export default Register;
