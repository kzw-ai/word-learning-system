// 登录失效提示层（ExpiredSignInAlert）开着没有：开着时底下的页面不能再交卷、不能被安卓返回键带走。
import { BackHandler, type NativeEventSubscription } from 'react-native';
import { acknowledgeSignInNotice, getDisplayedSignInNoticeId, getSignInNotice } from './signInNotice';

let visible = false;

export const setExpiredPromptVisible = (next: boolean) => {
  visible = next;
};

export const isExpiredPromptVisible = () => visible;

// 学习者在提示里选了什么：账号页发现退回访客时按它跳（选重新登录的去登录页，选以访客继续的回首页）。
// 只管刚选的这一下（10 秒内）：没被取走的不留到以后（之后在账号页退出登录时不该按它跳）
let choice: { value: 'signIn' | 'guest'; at: number } | null = null;
const CHOICE_TTL_MS = 10_000;

export const setExpiredChoice = (value: 'signIn' | 'guest') => {
  choice = { value, at: Date.now() };
};

/** 学习者自己退出登录、删号：之前提示里的选择作废 */
export const clearExpiredChoice = () => {
  choice = null;
};

/** 取走提示里刚做的选择（取一次就清掉） */
export const takeExpiredChoice = (): 'signIn' | 'guest' | null => {
  const taken = choice;
  choice = null;
  return taken && Date.now() - taken.at < CHOICE_TTL_MS ? taken.value : null;
};

/**
 * 安卓返回键监听（各页用它，不直接用 BackHandler）：提示层开着时一律吞掉；身份和数据没存好、读好的提示层（SignInNotice）
 * 开着时返回键关掉它，底下的页面不接着处理。返回键监听按后注册先调用，提示层显示以后底下的页面换了、
 * 重新注册监听，就排到了提示层前面；这里不管谁先谁后都拦得住
 */
export const addBackListener = (handler: () => boolean | undefined): NativeEventSubscription =>
  BackHandler.addEventListener('hardwareBackPress', () => {
    if (visible) return true;
    const notice = getSignInNotice();
    if (notice) {
      // 显示出来的就是这一条：关掉，算学习者看过。刚写进来还没显示（或正在换成新的一条）：只吞掉返回键，
      // 不算看过（学习者想返回上一页，还没看到它）
      if (getDisplayedSignInNoticeId() === notice.id) acknowledgeSignInNotice(notice.id);
      return true;
    }
    return handler();
  });
