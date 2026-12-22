import React, { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/router';
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { AlertCircle, CheckCircle2, ChevronDown, Eye, EyeOff, UserPlus } from 'lucide-react';
import { authenticatedFetch } from "@/src/lib/authClient";
import { getLoginItem, isLoginExpiredWithBrowser } from '@/src/lib/loginStore';
import { wasSignedInWhenSignUpStarted } from '@/src/context/LearningContext';

const Register = () => {
  const router = useRouter();
  const [formData, setFormData] = useState({
    username: '',
    password: '',
    confirmPassword: '',
    email: '',
    native_language: 'English'
  });
  const [showPassword, setShowPassword] = useState(false);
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

  const inputClass =
    // 浅灰底加细边框，放在白卡片上也看得出是输入框
    // 手机上 16px（text-base）：iOS Safari 聚焦小于 16px 的输入框会放大页面，这个类会盖过 mobile.css 的全局 16px
    'w-full px-4 py-3 text-base md:text-sm bg-slate-50 border border-slate-200 rounded-xl ' +
    'placeholder:text-slate-500 focus:outline-none focus:bg-white focus:border-indigo-400 focus:ring-2 focus:ring-indigo-200 ' +
    'transition-all';

  if (success) {
    return (
      <div className="flex items-center justify-center min-h-[100dvh] bg-gray-50">
        <div className="w-full max-w-[430px] h-[100dvh] overflow-hidden modern-gradient-bg relative">
          <div className="h-full flex flex-col items-center justify-center px-8">
            <div className="glass-panel rounded-3xl p-8 text-center w-full">
              <div className="w-14 h-14 rounded-full bg-emerald-50 border border-emerald-100 flex items-center justify-center mx-auto mb-4">
                <CheckCircle2 size={30} className="text-emerald-700" aria-hidden="true" />
              </div>
              <h2 className="text-2xl font-bold text-slate-900 mb-2">
                You’re signed up!
              </h2>
              {guestKept ? (
                <p className="text-sm text-slate-600 mb-6">
                  Your account is ready, but your progress so far couldn’t be moved into it. It’s still in this browser under your guest profile: sign in to use your new account, and sign out any time to get back to it.
                </p>
              ) : (
                <>
                  <p className="text-sm text-slate-600 mb-1">Your account is ready</p>
                  <p className="text-sm text-slate-600 mb-6">Taking you to sign in…</p>
                </>
              )}
              <Button
                onClick={() => router.push('/login')}
                className="w-full h-12 rounded-2xl border-none text-white font-bold tracking-wide text-sm bg-gradient-to-r from-indigo-600 to-violet-600 hover:from-indigo-500 hover:to-violet-500 shadow-md shadow-indigo-500/20 transition-all duration-300"
              >
                Sign in now
              </Button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="flex items-center justify-center min-h-[100dvh] bg-gray-50">
      <div className="w-full max-w-[430px] h-[100dvh] overflow-hidden modern-gradient-bg relative">
        <div className="h-full pt-[calc(env(safe-area-inset-top)+1rem)] pb-[calc(env(safe-area-inset-bottom)+1rem)] px-5 flex flex-col relative z-20 overflow-y-auto">
          {/* Header */}
          <div className="mt-6 mb-6">
            <div className="w-14 h-14 rounded-2xl bg-gradient-to-tr from-indigo-500 to-violet-600 flex items-center justify-center shadow-sm shadow-indigo-200 mb-4">
              <UserPlus size={26} className="text-white" strokeWidth={2.2} />
            </div>
            <h1 className="text-2xl font-bold text-slate-900 tracking-tight">
              Sign up
            </h1>
            <p className="text-sm text-slate-600 mt-1 font-medium">Create an account to keep your progress on any device</p>
          </div>

          {/* Form */}
          <form onSubmit={handleSubmit} className="space-y-4">
            {error && (
              <div className="glass-panel rounded-2xl p-4 border-red-200 bg-red-50/80">
                <p className="text-sm text-red-600 flex items-start gap-2" role="alert"><AlertCircle size={18} className="shrink-0 mt-px" aria-hidden="true" /><span>{error}</span></p>
              </div>
            )}

            <div className="glass-panel rounded-2xl p-5 space-y-4">
              <div className="space-y-1.5">
                <Label htmlFor="username" className="text-sm font-medium text-gray-700">
                  Username <span className="text-rose-600" aria-hidden="true">*</span>
                </Label>
                <input
                  id="username"
                  type="text"
                  value={formData.username}
                  onChange={(e) => setFormData({ ...formData, username: e.target.value })}
                  className={inputClass}
                  placeholder="Username"
                  required
                />
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="email" className="text-sm font-medium text-gray-700">
                  Email (optional)
                </Label>
                <input
                  id="email"
                  type="email"
                  value={formData.email}
                  onChange={(e) => setFormData({ ...formData, email: e.target.value })}
                  className={inputClass}
                  placeholder="Email"
                />
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="password" className="text-sm font-medium text-gray-700">
                  Password <span className="text-rose-600" aria-hidden="true">*</span>
                </Label>
                <div className="relative">
                  <input
                    id="password"
                    type={showPassword ? 'text' : 'password'}
                    value={formData.password}
                    onChange={(e) => setFormData({ ...formData, password: e.target.value })}
                    className={`${inputClass} pr-11`}
                    placeholder="At least 6 characters"
                    required
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword(!showPassword)}
                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                    className="absolute right-1 top-1/2 -translate-y-1/2 p-2.5 text-slate-500 hover:text-slate-700 transition-colors"
                  >
                    {showPassword ? <EyeOff size={18} /> : <Eye size={18} />}
                  </button>
                </div>
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="confirmPassword" className="text-sm font-medium text-gray-700">
                  Confirm password <span className="text-rose-600" aria-hidden="true">*</span>
                </Label>
                <input
                  id="confirmPassword"
                  type={showPassword ? 'text' : 'password'}
                  value={formData.confirmPassword}
                  onChange={(e) => setFormData({ ...formData, confirmPassword: e.target.value })}
                  className={inputClass}
                  placeholder="Type the password again"
                  required
                />
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="native_language" className="text-sm font-medium text-gray-700">
                  Native language
                </Label>
                {/* 去掉了浏览器自带的下拉样式，自己补一个箭头，看得出是下拉框 */}
                <div className="relative">
                <select
                  id="native_language"
                  value={formData.native_language}
                  onChange={(e) => setFormData({ ...formData, native_language: e.target.value })}
                  className={`${inputClass} appearance-none pr-10`}
                >
                  <option value="English">English</option>
                  <option value="Spanish">Español</option>
                  <option value="French">Français</option>
                  <option value="German">Deutsch</option>
                  <option value="Japanese">日本語</option>
                  <option value="Korean">한국어</option>
                </select>
                <ChevronDown size={18} className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-500 pointer-events-none" aria-hidden="true" />
                </div>
              </div>
            </div>

            <Button
              type="submit"
              disabled={loading}
              className="w-full h-12 rounded-2xl border-none text-white font-bold tracking-wide text-sm bg-gradient-to-r from-indigo-600 to-violet-600 hover:from-indigo-500 hover:to-violet-500 shadow-md shadow-indigo-500/20 disabled:from-gray-300 disabled:to-gray-300 disabled:shadow-none transition-all duration-300"
            >
              {loading ? 'Signing up…' : 'Sign up'}
            </Button>

            <div className="text-center">
              <button
                type="button"
                onClick={() => router.push('/login')}
                className="inline-block py-2 text-sm text-indigo-700 hover:text-indigo-800 font-semibold transition-colors"
              >
                Already have an account? Sign in
              </button>
            </div>
          </form>

          {/* Bottom Action */}
          <div className="mt-auto pt-6">
            <Button
              variant="ghost"
              onClick={() => router.push('/')}
              className="w-full h-11 rounded-2xl text-gray-600 bg-white/50 hover:bg-white/80 border border-white/60 transition-all"
            >
              Back to home
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
};

export default Register;
