import { useEffect, useRef } from 'react';
import { useLearningContext } from '@/context/LearningContext';
import { markIdentityVerified } from '@/lib/answerOutbox';
import { authenticatedFetch } from '@/lib/authClient';
import { setActiveAuthUserId } from '@/lib/authHeaders';
import { dismissSignInNotice, showSignInNotice } from '@/lib/signInNotice';
import { commitSignIn, startSignInAttempt } from '@/lib/signInPersistence';

/**
 * signed-in：登录上了，跳转由调用的页面做。superseded：后来又提交的登录取代了这一次，不跳（由它来）。
 * left：请求回来时已经离开了这一页，什么也不用做
 */
export type SignInResult = { status: 'signed-in' } | { status: 'superseded' } | { status: 'left' } | { status: 'failed'; error: string; badPassword?: boolean };

/** 用账号密码登录，登录页和注册页（注册完直接登录）共用（同网页 useSignIn） */
export const useSignIn = () => {
  const { setUserId } = useLearningContext();
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  return async ({ username, password, keepSignedIn }: { username: string; password: string; keepSignedIn: boolean }): Promise<SignInResult> => {
    // 取号：响应回来时比它后提交的登录已经在保存了，这次就不保存（以学习者最后一次提交为准，见 commitSignIn）
    const attempt = startSignInAttempt();
    try {
      // 登录不并库（后端 login 不读 X-Guest-Id）；只有注册才把访客记录并入账号
      const response = await authenticatedFetch('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ username: username.trim(), password, remember_me: keepSignedIn }),
      });
      const result = await response.json();
      if (!mountedRef.current) return { status: 'left' };
      if (!result.success) return { status: 'failed', error: result.error || 'Sign-in failed. Please try again.', badPassword: response.status === 401 };
      // 保存凭证（勾了保持登录时先记待清理记号、最后才撤，见 persistSignIn）；没保存住只保留内存凭证。
      // 和别的登录页实例提交的登录排队，一次做完（发布了身份）才轮到下一次，见 commitSignIn
      const { saved, superseded, uncertain } = await commitSignIn(result.data, keepSignedIn, () => {
        // 凭证已经换成这次登录的：身份切换做完，不看页面还在不在（页面中途被关掉就停下的话，
        // 界面还是原来的身份，请求却带着新账号的内存凭证）。只有页面上的事（清密码、提示、跳转）看页面在不在
        // 刚从服务器登录拿到的凭证：身份确认过了（补传收到 403 可以当真拒收，见 answerOutbox）
        markIdentityVerified(result.data.user_id);
        setActiveAuthUserId(result.data.user_id);
        setUserId(result.data.user_id);
      }, attempt);
      // 这次登录生效了（没被后来的取代）：按它的结果给提示，或者收起之前那次登录的提示（已经过时）。
      // 不管页面还在不在、在不在最前面：提示层在根布局上（见 SignInNotice），页面被盖住时没有别人替它说；
      // 也不等学习者关掉它（不用系统提示框，iOS 上不会被别的提示框挤掉、让页面一直停在提交中）
      if (!superseded) {
        // 说不准下次打开是什么状态（见 SignInSaveResult）：不管勾没勾保持登录都说，不承诺下次要重新登录
        if (uncertain) showSignInNotice('uncertain');
        // 勾了保持登录但凭证存不进本机（重试过）：这次照常能学，告诉学习者下次打开要重新登录，不悄悄变成访客
        else if (keepSignedIn && !saved) showSignInNotice('not-saved');
        else dismissSignInNotice();
      }
      if (!mountedRef.current) return { status: 'left' };
      return { status: superseded ? 'superseded' : 'signed-in' };
    } catch {
      return mountedRef.current ? { status: 'failed', error: 'Couldn’t connect. Check your connection and try again.' } : { status: 'left' };
    }
  };
};
