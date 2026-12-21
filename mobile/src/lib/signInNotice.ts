// 登录没能保存好时给学习者的提示（根布局上的 SignInNotice 显示）。
// 不用系统提示框（Alert.alert）：两个登录页先后登录完（深链接又打开了一个），或者别的页面开着系统提示框时，
// iOS 会把后弹的丢掉，等着它关掉的登录页就一直停在「提交中」；被盖住的登录页自己弹的也可能被吞掉。
// 这里是一层普通视图，不和系统提示框互斥，跨页面一直在，登录页也不用等它。
import { useSyncExternalStore } from 'react';

/**
 * not-saved：勾了保持登录但没保存住，下次打开要重新登录（这次照常能学）；
 * uncertain：说不准下次打开是什么状态（本机留着的凭证没删掉、记号也没确知写上，见 SignInSaveResult）
 */
export type SignInNoticeKind = 'not-saved' | 'uncertain';

/** id：每次显示都换一个，关掉时核对（学习者点的是旧提示的「OK」时，刚换上来的新提示不跟着关） */
export interface SignInNotice {
  id: number;
  kind: SignInNoticeKind;
}

let current: SignInNotice | null = null;
let lastId = 0;
const listeners = new Set<() => void>();

const emit = () => {
  for (const listener of listeners) listener();
};

/** 这次登录生效了：按它的结果显示（之前那次登录的提示已经过时，一并换掉） */
export const showSignInNotice = (kind: SignInNoticeKind) => {
  lastId += 1;
  current = { id: lastId, kind };
  emit();
};

/** 收起提示。给了 id 的只收起那一条（已经换成新的就不动） */
export const dismissSignInNotice = (id?: number) => {
  if (current === null || (id !== undefined && current.id !== id)) return;
  current = null;
  emit();
};

export const getSignInNotice = (): SignInNotice | null => current;

export const subscribeSignInNotice = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

export const useSignInNotice = (): SignInNotice | null =>
  useSyncExternalStore(subscribeSignInNotice, getSignInNotice);

/** 有没有要显示的登录提示（根布局用它让底下的页面在读屏、触摸上让开） */
export const useSignInNoticeVisible = (): boolean => useSignInNotice() !== null;
