// 身份和数据没存好、读好的提示（根布局上的 SignInNotice）：显示、换成新的一条、收起、学习者自己关掉；开着时安卓返回键关掉它
import { BackHandler } from 'react-native';
import { addBackListener, setExpiredPromptVisible } from '../expiredPrompt';
import {
  acknowledgeSignInNotice, dismissSignedInNotices, dismissSignInNotice, getSignInNotice, isSignInNoticeAcknowledged,
  setDisplayedSignInNotice, showSignInNotice, SIGN_IN_NOTICE_COPY, subscribeSignInNotice,
} from '../signInNotice';

afterEach(() => {
  dismissSignInNotice();
  setDisplayedSignInNotice(null);
  jest.restoreAllMocks();
});

// 页面的返回键监听：拿到注册上的回调
const captureBack = () => {
  let onBack: ((...args: never[]) => unknown) | undefined;
  jest.spyOn(BackHandler, 'addEventListener').mockImplementation((_event, handler) => {
    onBack = handler;
    return { remove: jest.fn() };
  });
  const pageBack = jest.fn(() => true);
  addBackListener(pageBack);
  return { back: () => onBack!(), pageBack };
};

describe('身份和数据没存好、读好的提示', () => {
  it('新登录的结果换掉之前那次的提示，收起时通知订阅者', () => {
    const seen: (string | null)[] = [];
    const unsubscribe = subscribeSignInNotice(() => seen.push(getSignInNotice()?.kind ?? null));
    showSignInNotice('not-saved');
    showSignInNotice('uncertain');
    dismissSignInNotice();
    // 已经收起：不再通知
    dismissSignInNotice();
    unsubscribe();
    showSignInNotice('not-saved');
    expect(seen).toEqual(['not-saved', 'uncertain', null]);
  });

  it('点的是旧提示的「OK」（按下时还是旧的，松手前换成了新登录的提示）、程序按旧 id 收起：新提示不跟着关', () => {
    showSignInNotice('not-saved');
    const old = getSignInNotice()!;
    showSignInNotice('uncertain');
    acknowledgeSignInNotice(old.id);
    dismissSignInNotice(old.id);
    expect(getSignInNotice()?.kind).toBe('uncertain');
    acknowledgeSignInNotice(getSignInNotice()!.id);
    expect(getSignInNotice()).toBeNull();
  });

  it('登录失效时只收起说「这次已经登录」的两种（not-saved、uncertain），别的不动', () => {
    for (const kind of ['not-saved', 'uncertain'] as const) {
      showSignInNotice(kind);
      dismissSignedInNotices();
      expect(getSignInNotice()).toBeNull();
    }
    for (const kind of ['sign-in-not-loaded', 'data-not-loaded', 'progress-not-kept', 'sign-out-not-saved', 'sign-out-and-progress'] as const) {
      showSignInNotice(kind);
      dismissSignedInNotices();
      expect(getSignInNotice()?.kind).toBe(kind);
    }
  });

  it('学习者自己关掉才记下这条说的事；被程序收起、被新的一条换掉、点的是旧提示的「OK」都不算', () => {
    showSignInNotice('progress-not-kept', ['progress:guest_N1']);
    dismissSignInNotice();
    expect(isSignInNoticeAcknowledged('progress:guest_N1')).toBe(false);
    showSignInNotice('progress-not-kept', ['progress:guest_N1']);
    const old = getSignInNotice()!;
    showSignInNotice('sign-out-not-saved');
    acknowledgeSignInNotice(old.id);
    expect(isSignInNoticeAcknowledged('progress:guest_N1')).toBe(false);
    expect(getSignInNotice()?.kind).toBe('sign-out-not-saved');
    showSignInNotice('data-not-loaded', ['sign-in:guest_N2', 'progress:guest_N2']);
    acknowledgeSignInNotice(getSignInNotice()!.id);
    expect(isSignInNoticeAcknowledged('sign-in:guest_N2')).toBe(true);
    expect(isSignInNoticeAcknowledged('progress:guest_N2')).toBe(true);
    expect(getSignInNotice()).toBeNull();
  });

  it('各提示的文案（和原来系统提示框的逐字一致）', () => {
    expect(SIGN_IN_NOTICE_COPY).toMatchSnapshot();
  });

  it('每种提示都有标题和正文；合成的两条两件事都说到', () => {
    for (const { title, message } of Object.values(SIGN_IN_NOTICE_COPY)) {
      expect(title.length).toBeGreaterThan(0);
      expect(message.length).toBeGreaterThan(0);
    }
    expect(SIGN_IN_NOTICE_COPY['sign-out-and-progress'].message).toMatch(/sign out again[\s\S]*may be lost/);
    expect(SIGN_IN_NOTICE_COPY['data-not-loaded'].message).toMatch(/may be lost[\s\S]*won’t be added to your account/);
  });

  it('提示显示出来以后安卓返回键关掉它（算学习者看过），底下页面的返回处理不执行；关掉以后照常', () => {
    const { back, pageBack } = captureBack();
    showSignInNotice('progress-not-kept', ['progress:guest_N3']);
    setDisplayedSignInNotice(getSignInNotice()!.id);
    expect(back()).toBe(true);
    expect(pageBack).not.toHaveBeenCalled();
    expect(getSignInNotice()).toBeNull();
    expect(isSignInNoticeAcknowledged('progress:guest_N3')).toBe(true);
    setDisplayedSignInNotice(null);
    expect(back()).toBe(true);
    expect(pageBack).toHaveBeenCalledTimes(1);
  });

  it('提示刚写进来还没显示（或显示的还是换掉之前那条）：返回键只吞掉，不关、不算看过，底下页面也不返回', () => {
    const { back, pageBack } = captureBack();
    showSignInNotice('sign-out-not-saved');
    const old = getSignInNotice()!.id;
    setDisplayedSignInNotice(old);
    showSignInNotice('progress-not-kept', ['progress:guest_N5']);
    expect(back()).toBe(true);
    setDisplayedSignInNotice(null);
    expect(back()).toBe(true);
    expect(pageBack).not.toHaveBeenCalled();
    expect(getSignInNotice()?.kind).toBe('progress-not-kept');
    expect(isSignInNoticeAcknowledged('progress:guest_N5')).toBe(false);
  });

  it('登录失效提示开着时：返回键不关登录提示，也不算学习者看过（登录提示的让开登记还没跟上也一样）', () => {
    const { back, pageBack } = captureBack();
    showSignInNotice('progress-not-kept', ['progress:guest_N4']);
    // 登录提示刚显示出来、失效提示随即盖上：让开的登记还没清掉时，也由失效提示拦下
    setDisplayedSignInNotice(getSignInNotice()!.id);
    setExpiredPromptVisible(true);
    try {
      expect(back()).toBe(true);
      expect(pageBack).not.toHaveBeenCalled();
      expect(getSignInNotice()?.kind).toBe('progress-not-kept');
      expect(isSignInNoticeAcknowledged('progress:guest_N4')).toBe(false);
    } finally {
      setExpiredPromptVisible(false);
    }
  });
});
