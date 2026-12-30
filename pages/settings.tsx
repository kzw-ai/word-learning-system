import React, { useState } from 'react';
import { useRouter } from 'next/router';
import { HelpCircle, LogIn, LogOut, Scale, Shield, Trash2, UserPlus, UserRound } from 'lucide-react';
import { FormSwitch } from '@/components/app/Form';
import NavBar from '@/components/app/NavBar';
import { PageTitle } from '@/components/app/PageTitle';
import Screen from '@/components/app/Screen';
import { ListRow, Panel, Section } from '@/components/app/Section';
import LevelPicker from '@/components/app/LevelPicker';
import { NoticeLine } from '@/components/app/icons';
import { Onboarding } from '@/components/Onboarding';
import { useLearningContext } from '@/src/context/LearningContext';
import { useNotStudyingPage } from '@/src/context/LearningSessionContext';
import { LEVEL_NOT_SAVED, levelNote, useHskLevel } from '@/src/hooks/useHskLevel';
import { autoPlayOn, setAutoPlay } from '@/src/lib/autoPlay';
import { isGuestId } from '@/src/lib/guestIdentity';
import { getLoginItem } from '@/src/lib/loginStore';

/** 设置：等级、自动发音，账号（登录、注册、退出、删号），说明。以前在首页的「Settings」一组和右上角的账号菜单里 */
const SettingsBody = () => {
  const router = useRouter();
  const { userId, signOut } = useLearningContext();
  // 不在学的页面：刚离开的学习页不用等交接时间，暂存的服务器位置马上按时间比较
  useNotStudyingPage();
  const { level, levels, levelKnown, levelError, chooseLevel, stats, statsFailed, reloadStats } = useHskLevel(userId);
  // 首帧（身份还没读出来）和服务器生成的页面一致，按默认的开着；身份一到整页重建，再读这台设备记的
  const [autoPlay, setAutoPlayShown] = useState(() => (userId ? autoPlayOn() : true));
  const [showOnboarding, setShowOnboarding] = useState(false);

  // 登录与否和全站的学习身份同一个来源（LearningContext），不另用 useAuth：两套各自判断时，
  // 登录过期会出现这里显示 Sign in、请求却还以账号身份发出而被拒
  const signedIn = Boolean(userId) && !isGuestId(userId);
  const [signingOut, setSigningOut] = useState(false);
  const [signOutFailed, setSignOutFailed] = useState(false);
  const handleSignOut = async () => {
    if (signingOut) return;
    setSigningOut(true);
    setSignOutFailed(false);
    // 服务器确认退出才算退出；成功后身份换成访客，外层按 userId 重建这一页，旧账号的等级不会留下。人留在设置页，看得到已经退出了
    const result = await signOut();
    // 成功时身份一般已变，这一份已经换掉；但等的时候别的标签页又登录了同一个账号，身份没变，这里要复位，
    // 否则一直停在「Signing out…」
    setSigningOut(false);
    setSignOutFailed(result === 'failed');
  };

  const go = (path: string) => () => void router.push(path).catch(() => false);

  return (
    <>
      {/* 横过来的手机：顶栏是空的，让出这一行；几组设置排成两栏 */}
      <Screen tab="settings" wide nav={<div className="flat:hidden"><NavBar /></div>}>
        <main className="flex-1 flex flex-col gap-7 short:gap-6 flat:grid flat:grid-cols-2 flat:items-start flat:content-start flat:gap-y-4">
          <PageTitle className="flat:col-span-2">Settings</PageTitle>

          <Section title="Learning">
            <LevelPicker levels={levels} value={levelKnown ? level : null} onChange={chooseLevel} />
            {levelError ? <NoticeLine role="alert">{LEVEL_NOT_SAVED}</NoticeLine>
              // 不知道是哪一级时都不选中：说一声为什么
              : statsFailed && !levelKnown ? (
                <NoticeLine role="alert">
                  Couldn’t load your level.{' '}
                  <button type="button" onClick={reloadStats} className="inline-block py-3 -my-3 rounded-lg text-ios-tint hover:text-ios-tint-pressed focus:outline-none focus-visible:ring-2 focus-visible:ring-ios-tint">
                    Try again
                  </button>
                </NoticeLine>
              ) : <p className="mb-2.5 text-note text-balance text-ios-secondary">{/* 六个等级在窄屏上只剩数字，这里写明是 HSK 几 */levelKnown ? `${levels.length > 5 ? `HSK ${level} · ` : ''}${levelNote(level, stats, statsFailed)}` : '\u00a0'}</p>}
            <FormSwitch panel id="auto-play" label="Play words automatically" checked={autoPlay} onChange={on => { setAutoPlay(on); setAutoPlayShown(on); }} />
          </Section>

          <Section title="Account">
            {/* 首帧还不知道登录着没有：占着位置，不先显示成没登录 */}
            <div className={`flex flex-col gap-2.5 ${userId ? '' : 'invisible'}`}>
              {signedIn ? (
                <>
                  <Panel>
                    <div className="pl-4 flex items-center gap-3.5">
                      <UserRound size={22} strokeWidth={2} className="shrink-0 text-ios-secondary" aria-hidden="true" />
                      <p className="flex-1 min-w-0 min-h-[64px] py-2.5 pr-4 flex flex-col justify-center">
                        <span className="text-note text-ios-secondary">Signed in as</span>
                        <span className="text-body font-semibold leading-snug [overflow-wrap:anywhere]">{getLoginItem('username') || 'your account'}</span>
                      </p>
                    </div>
                    <ListRow icon={LogOut} label={signingOut ? 'Signing out…' : 'Sign out'} chevron={false} aria-busy={signingOut} onClick={handleSignOut} />
                    {/* 删除账号在登录页底部（上架要求能在应用里删号）；带上锚点直接打开确认框。
                        退出请求还没回来时不让去删号：退出成功会清掉凭证，删号页拿不到登录状态 */}
                    <ListRow icon={Trash2} label="Delete account" destructive disabled={signingOut} onClick={go('/login#delete-account')} />
                  </Panel>
                  {signOutFailed && <NoticeLine role="alert">Couldn’t sign out. Check your connection and try again.</NoticeLine>}
                </>
              ) : (
                <>
                  {/* 访客的记录跟着这个浏览器里的访客身份走，只有注册会把它并进账号；登录已有的账号不并 */}
                  <p className="text-note text-ios-secondary"><span className="inline-block text-balance">Your progress is saved on our server, but only this browser can open it.</span>{' '}<span className="inline-block text-balance">Sign up to use it on any device.</span></p>
                  <Panel>
                    <ListRow icon={UserPlus} label="Sign up" onClick={go('/register')} />
                    <ListRow icon={LogIn} label="Sign in" onClick={go('/login')} />
                    {/* 没注册也要能删掉服务器上的记录（应用商店要求）；去的那一页先问一句 */}
                    <ListRow icon={Trash2} label="Delete my learning data" destructive onClick={go('/delete-data')} />
                  </Panel>
                </>
              )}
            </div>
          </Section>

          <Section title="About">
            <Panel>
              <ListRow icon={HelpCircle} label="How it works" onClick={() => setShowOnboarding(true)} />
              <ListRow icon={Shield} label="Privacy policy" onClick={go('/privacy')} />
              <ListRow icon={Scale} label="Third-party licenses" onClick={go('/licenses')} />
            </Panel>
            <p className="text-note text-ios-secondary text-balance">Zici (<span lang="zh-CN" className="font-zh">字词</span>, zìcí) means “characters and words”.</p>
          </Section>

          {process.env.NODE_ENV !== 'production' && (
            // 全站统计和端口探测，面向开发者，不展示给学习者
            <div className="flat:col-span-2 flex justify-center gap-4 text-note text-ios-secondary">
              <button type="button" className="h-11" onClick={go('/learning-stats')}>System stats</button>
              <button type="button" className="h-11" onClick={go('/system-status')}>Diagnostics</button>
            </div>
          )}
        </main>
      </Screen>

      <Onboarding open={showOnboarding} onClose={() => setShowOnboarding(false)} />
    </>
  );
};

/** 身份一变（登录、退出、登录过期）就按新身份重建：等级、账号这些状态都属于旧身份 */
const Settings = () => {
  const { userId } = useLearningContext();
  return <SettingsBody key={userId || 'pending'} />;
};

export default Settings;
