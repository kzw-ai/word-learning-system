/**
 * 网页端登录凭证的存放。
 *
 * 同一个浏览器同一时刻只登录一个账号：凭证放 localStorage，各标签页共用一份，
 * 一个标签页登录、退出，别的标签页随 storage 事件跟上（见 LearningContext）。
 * 以前没勾保持登录时放 sessionStorage（每个标签页一份），而浏览器的登录 cookie 是各标签页共用的，
 * 两个标签页登着不同账号时，页面显示的身份和请求实际用的身份会对不上，作答可能写进另一个账号。
 *
 * 登录页的「Keep me signed in for 7 days」：
 * - 勾了：关掉浏览器再开仍是登录状态（服务器会话七天有效）。
 * - 没勾：同时写一个会话 cookie（不带 Max-Age，浏览器关掉就没了）作记号。下次打开页面时
 *   凭证还在、记号却没了，说明浏览器关过，登录作废（见 isLoginExpiredWithBrowser）。
 *   公共电脑上不勾保持登录，关掉浏览器后下一个人不会进到上一个人的账号。
 */
export const LOGIN_KEYS = ['session_token', 'user_id', 'username'] as const;
export type LoginKey = (typeof LOGIN_KEYS)[number];

/** '0'：没勾保持登录。没有这一项按勾了算（这个记号出现之前的登录都是七天的） */
const REMEMBER_KEY = 'login_remember';
const ALIVE_COOKIE = 'login_alive';

const read = (key: string): string | null => {
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
};

const remove = (store: 'localStorage' | 'sessionStorage', key: string) => {
  if (typeof window === 'undefined') return;
  try {
    window[store].removeItem(key);
  } catch {
    // 存储被禁用时本来就没存进去
  }
};

/**
 * 写 cookie。浏览器把站点数据全禁了时，设置 document.cookie 也可能抛错：吞掉，
 * 不能让清登录、存登录的流程半路中断（同 guestIdentity 写访客 cookie）
 */
export const setCookieSafely = (cookie: string) => {
  if (typeof document === 'undefined') return;
  try {
    document.cookie = cookie;
  } catch {
    // 写不进去就算了：cookie 只是兜底，请求都带身份请求头
  }
};

const hasAliveCookie = (): boolean => {
  if (typeof document === 'undefined') return false;
  try {
    return document.cookie.split(';').some(c => c.trim().startsWith(`${ALIVE_COOKIE}=`));
  } catch {
    return false;
  }
};

const writeAliveCookie = () => {
  const secure = window.location.protocol === 'https:' ? '; Secure' : '';
  setCookieSafely(`${ALIVE_COOKIE}=1; Path=/; SameSite=Lax${secure}`);
};

export const getLoginItem = (key: LoginKey): string | null => read(key);

/** 这次登录是否勾了保持登录 */
export const isLoginRemembered = (): boolean => read('session_token') !== null && read(REMEMBER_KEY) !== '0';

/** 没勾保持登录、浏览器关过又打开：这次登录该作废了。页面加载时查一次 */
export const isLoginExpiredWithBrowser = (): boolean =>
  read('session_token') !== null && read(REMEMBER_KEY) === '0' && !hasAliveCookie();

/** 清掉登录凭证（退出、删号、登录失效、浏览器关过） */
export const clearLoginStorage = () => {
  [...LOGIN_KEYS, REMEMBER_KEY].forEach(key => {
    remove('localStorage', key);
    // 早先的版本没勾保持登录时存在 sessionStorage，一并清掉
    remove('sessionStorage', key);
  });
  setCookieSafely(`${ALIVE_COOKIE}=; Path=/; Max-Age=0`);
};

/** 登录凭证存好以后在这一页发的通知：这一页自己写存储收不到 storage 事件（学习位置据此重发因登录失效没发出去的保存） */
export const LOGIN_SAVED_EVENT = 'learning-login-saved';

/**
 * 没勾保持登录时能不能登录：要靠「这次浏览器还开着」的会话 cookie 分辨浏览器关没关过，写不进去（浏览器拒绝 cookie）的话，
 * 刷新一下就会被当成浏览器关过、登录被清掉。在存新登录之前查（写一次再读回来），查不过就不存，原来登着的不动
 */
export const canKeepSessionSignIn = (): boolean => {
  if (typeof window === 'undefined') return false;
  // 写一个这次才有的值再读回同一个值：之前就有的同名 cookie 证明不了这次写得进去
  const nonce = Math.random().toString(36).slice(2, 10);
  const secure = window.location.protocol === 'https:' ? '; Secure' : '';
  setCookieSafely(`${ALIVE_COOKIE}=${nonce}; Path=/; SameSite=Lax${secure}`);
  try {
    return document.cookie.split(';').some(c => c.trim() === `${ALIVE_COOKIE}=${nonce}`);
  } catch {
    return false;
  }
};

/** 存登录凭证；存不进去（浏览器禁用了网站存储）返回 false */
export const saveLogin = (
  data: { session_token: string; user_id: string; username: string },
  remember: boolean,
): boolean => {
  if (typeof window === 'undefined') return false;
  try {
    // 直接覆盖，不先清：先清的话别的标签页会先收到一次「退出」，短暂变成访客
    LOGIN_KEYS.forEach(key => remove('sessionStorage', key));
    // 取存储对象本身也可能抛错（浏览器禁用了网站存储），放在 try 里
    const store = window.localStorage;
    // 「这次浏览器还开着」的会话 cookie 先写：别的标签页恰好在下面几步之间加载时，看到的是
    // 「不保持登录 + cookie 在」，不会把刚写进去的登录当成浏览器关过而清掉
    if (!remember) writeAliveCookie();
    store.setItem(REMEMBER_KEY, remember ? '1' : '0');
    store.setItem('username', data.username);
    store.setItem('user_id', data.user_id);
    // token 最后写：别的标签页从 storage 事件读到 token 时，账号 ID 已经是新的了
    store.setItem('session_token', data.session_token);
    if (remember) {
      setCookieSafely(`${ALIVE_COOKIE}=; Path=/; Max-Age=0`);
    }
    try {
      window.dispatchEvent(new Event(LOGIN_SAVED_EVENT));
    } catch {
      // 只是通知：发不出去不影响登录
    }
    return true;
  } catch {
    clearLoginStorage();
    return false;
  }
};
