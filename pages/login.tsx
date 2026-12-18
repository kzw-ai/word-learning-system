import React, { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/router';
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { AlertCircle, Eye, EyeOff, Info, LogIn } from 'lucide-react';
import { authenticatedFetch } from "@/src/lib/authClient";
import { clearLocalLogin, forgetAccountLocally, rewriteSessionCookie, useLearningContext } from '@/src/context/LearningContext';
import { ensureGuestId, isGuestId } from '@/src/lib/guestIdentity';
import { getLoginItem, saveLogin } from '@/src/lib/loginStore';

const Login = () => {
  const router = useRouter();
  const { userId, setUserId } = useLearningContext();
  const [formData, setFormData] = useState({
    username: '',
    password: '',
    remember_me: false
  });
  const [showPassword, setShowPassword] = useState(false);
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
  // 展开后再滚：展开前滚的话，确认框撑开后两个按钮会落到屏幕下面
  useEffect(() => {
    if (deleteOpen && scrollToDelete.current) {
      deleteSectionRef.current?.scrollIntoView({ block: 'center' });
    }
  }, [deleteOpen]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);

    try {
      const response = await authenticatedFetch('/api/auth/login', {
        method: 'POST',
        // 用户名首尾的空格去掉（App 端一样）：手机输入法常在词后自动补空格
        body: JSON.stringify({ ...formData, username: formData.username.trim() })
      });

      const result = await response.json();

      if (result.success) {
        // 原来登着的账号：saveLogin 失败时会连它的凭证一起清掉，之后就读不到是谁了，先记下
        const previousAccount = getLoginItem('user_id');
        // 保存登录凭证（没勾保持登录的，关浏览器即失效，见 loginStore）
        if (!saveLogin(result.data, formData.remember_me)) {
          // 本地存不进去，服务器却已经下发了登录 cookie：页面按访客显示，请求却按 cookie 认成这个账号。
          // 让服务器作废这次登录（cookie 就是它，会一并清掉），和提示的「没登录上」一致
          // 那个请求回来得晚、期间又有新的登录时，它会清掉新登录的 cookie：回来后按共用凭证补写
          authenticatedFetch('/api/auth/logout', {
            method: 'POST',
            headers: { 'X-Session-Token': result.data.session_token }
          }).catch(() => {}).finally(rewriteSessionCookie);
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
        // 学习系统随即改用账号身份；此前只存了 user_id，学习页仍用旧身份，
        // 请求里的用户与登录凭证对不上而被拒绝
        setUserId(result.data.user_id);

        // 跳转到首页
        router.push('/');
      } else {
        setError(result.error || 'Sign-in failed');
      }
    } catch (err) {
      setError('Network error. Please try again later.');
    } finally {
      setLoading(false);
    }
  };

  const handleDeleteAccount = async () => {
    const target = deleteTarget.userId;
    if (!target) return;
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
      setDeleting(false);
    }
  };

  const inputClass =
    // 浅灰底加细边框，放在白卡片上也看得出是输入框
    // 手机上 16px（text-base）：iOS Safari 聚焦小于 16px 的输入框会放大页面，这个类会盖过 mobile.css 的全局 16px
    'w-full px-4 py-3 text-base md:text-sm bg-slate-50 border border-slate-200 rounded-xl ' +
    'placeholder:text-slate-500 focus:outline-none focus:bg-white focus:border-indigo-400 focus:ring-2 focus:ring-indigo-200 ' +
    'transition-all';

  return (
    <div className="flex items-center justify-center min-h-[100dvh] bg-gray-50">
      <div className="w-full max-w-[430px] h-[100dvh] overflow-hidden modern-gradient-bg relative">
        <div className="h-full pt-[calc(env(safe-area-inset-top)+1rem)] pb-[calc(env(safe-area-inset-bottom)+1rem)] px-5 flex flex-col relative z-20 overflow-y-auto">
          {/* Header */}
          <div className="mt-6 mb-8">
            <div className="w-14 h-14 rounded-2xl bg-gradient-to-tr from-indigo-500 to-violet-600 flex items-center justify-center shadow-sm shadow-indigo-200 mb-4">
              <LogIn size={26} className="text-white" strokeWidth={2.2} />
            </div>
            <h1 className="text-2xl font-bold text-slate-900 tracking-tight">
              Sign in
            </h1>
            <p className="text-sm text-slate-600 mt-1 font-medium">Sign in to continue learning</p>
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
                  Username or email
                </Label>
                <input
                  id="username"
                  type="text"
                  value={formData.username}
                  onChange={(e) => setFormData({ ...formData, username: e.target.value })}
                  className={inputClass}
                  placeholder="Username or email"
                  required
                />
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="password" className="text-sm font-medium text-gray-700">
                  Password
                </Label>
                <div className="relative">
                  <input
                    id="password"
                    type={showPassword ? 'text' : 'password'}
                    value={formData.password}
                    onChange={(e) => setFormData({ ...formData, password: e.target.value })}
                    className={`${inputClass} pr-11`}
                    placeholder="Password"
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

              <div className="flex items-center min-h-9 pt-1">
                <input
                  id="remember"
                  type="checkbox"
                  checked={formData.remember_me}
                  onChange={(e) => setFormData({ ...formData, remember_me: e.target.checked })}
                  className="mr-2.5 w-5 h-5 accent-indigo-600"
                />
                <Label htmlFor="remember" className="py-2 text-sm text-slate-600 cursor-pointer">
                  Keep me signed in for 7 days
                </Label>
              </div>
            </div>

            <Button
              type="submit"
              disabled={loading}
              className="w-full h-12 rounded-2xl border-none text-white font-bold tracking-wide text-sm bg-gradient-to-r from-indigo-600 to-violet-600 hover:from-indigo-500 hover:to-violet-500 shadow-md shadow-indigo-500/20 disabled:from-gray-300 disabled:to-gray-300 disabled:shadow-none transition-all duration-300"
            >
              {loading ? 'Signing in…' : 'Sign in'}
            </Button>

            <div className="text-center">
              <button
                type="button"
                onClick={() => router.push('/register')}
                className="inline-block py-2 text-sm text-indigo-700 hover:text-indigo-800 font-semibold transition-colors"
              >
                No account yet? Sign up
              </button>
            </div>

            {/* 测试账号只在开发库里有密码（生产启动时不设测试密码，见 migrate_auth_system） */}
            {process.env.NODE_ENV !== 'production' && (
              <div className="glass-card rounded-2xl p-4 bg-indigo-50/60">
                <p className="text-sm text-indigo-900 mb-1 font-semibold flex items-center gap-1.5"><Info size={15} aria-hidden="true" /> Test accounts</p>
                <p className="text-sm text-indigo-700">
                  Default password for the test users:
                  <code className="bg-indigo-100 px-1.5 py-0.5 rounded-md ml-1">password123</code>
                </p>
              </div>
            )}
          </form>

          {/* 删除账号（上架要求：App 内可删除账号） */}
          <div id="delete-account" ref={deleteSectionRef} className="pt-6">
            {deleteError && (
              <p className="text-sm text-rose-700 mb-2 text-center" role="alert">{deleteError}</p>
            )}
            {deleteOpen ? (
              <div className="glass-panel rounded-2xl p-4 border border-rose-200 bg-rose-50/70 space-y-3 text-center">
                <p className="text-sm font-semibold text-rose-800">
                  {deleteTarget.username
                    ? <>Delete the account <span className="font-bold">{deleteTarget.username}</span> permanently?</>
                    : 'Delete your account permanently?'}
                </p>
                <p className="text-sm text-slate-600">
                  This deletes your account and all learning records. This cannot be undone.
                </p>
                <div className="flex gap-2">
                  <Button
                    variant="ghost"
                    onClick={() => setDeleteOpen(false)}
                    disabled={deleting}
                    className="flex-1 h-10 rounded-xl bg-white border border-slate-200 text-slate-700 text-sm font-semibold hover:bg-slate-50"
                  >
                    Cancel
                  </Button>
                  <Button
                    onClick={handleDeleteAccount}
                    disabled={deleting}
                    className="flex-1 h-10 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-sm font-bold disabled:opacity-60"
                  >
                    {deleting ? 'Deleting…' : 'Delete permanently'}
                  </Button>
                </div>
              </div>
            ) : (
              <div className="text-center">
                <button
                  type="button"
                  onClick={openDelete}
                  className="inline-block py-2 text-sm text-rose-700 hover:text-rose-800 font-semibold transition-colors"
                >
                  Delete my account
                </button>
              </div>
            )}
          </div>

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

export default Login;
