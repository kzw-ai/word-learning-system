// 登录没保存好的提示（根布局上的 SignInNotice）：显示、换成新登录的结果、收起；开着时安卓返回键关掉它
import { BackHandler } from 'react-native';
import { addBackListener } from '../expiredPrompt';
import { dismissSignInNotice, getSignInNotice, showSignInNotice, subscribeSignInNotice } from '../signInNotice';

afterEach(() => {
  dismissSignInNotice();
  jest.restoreAllMocks();
});

describe('登录没保存好的提示', () => {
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

  it('点的是旧提示的「OK」（按下时还是旧的，松手前换成了新登录的提示）：新提示不跟着关', () => {
    showSignInNotice('not-saved');
    const old = getSignInNotice()!;
    showSignInNotice('uncertain');
    dismissSignInNotice(old.id);
    expect(getSignInNotice()?.kind).toBe('uncertain');
    dismissSignInNotice(getSignInNotice()!.id);
    expect(getSignInNotice()).toBeNull();
  });

  it('提示开着时安卓返回键关掉它，底下页面的返回处理不执行；关掉以后照常', () => {
    let onBack: ((...args: never[]) => unknown) | undefined;
    jest.spyOn(BackHandler, 'addEventListener').mockImplementation((_event, handler) => {
      onBack = handler;
      return { remove: jest.fn() };
    });
    const pageBack = jest.fn(() => true);
    addBackListener(pageBack);
    showSignInNotice('uncertain');
    expect(onBack!()).toBe(true);
    expect(pageBack).not.toHaveBeenCalled();
    expect(getSignInNotice()).toBeNull();
    expect(onBack!()).toBe(true);
    expect(pageBack).toHaveBeenCalledTimes(1);
  });
});
