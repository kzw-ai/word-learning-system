// 请求超时：fetch 本身不会超时，弱网或网络「黑洞」时登录、注册、退出会一直转圈，返回键也被锁住。
// 超过时限就中止，调用方按网络错误处理（显示「网络错误，请重试」）。
// 时限一直管到响应体读完：expo/fetch 拿到响应头就返回，服务器发了头、响应体却挂住时，
// 读响应体（json()、text() 等）也会在时限到了被中止。调用方自己传了 signal 的不另加。
export const REQUEST_TIMEOUT_MS = 20_000;

const BODY_READERS = ['json', 'text', 'arrayBuffer', 'blob'] as const;

/** 读完（或读失败）响应体时调用 done */
const onBodyRead = (response: Response, done: () => void): Response => {
  for (const name of BODY_READERS) {
    const original = response[name];
    if (typeof original !== 'function') continue;
    const read = (original as () => Promise<unknown>).bind(response);
    Object.defineProperty(response, name, { value: () => read().finally(done), configurable: true });
  }
  return response;
};

export const fetchWithTimeout = async (
  input: string,
  init: RequestInit = {},
  timeoutMs: number = REQUEST_TIMEOUT_MS,
): Promise<Response> => {
  if (init.signal) return fetch(input, init);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let response: Response;
  try {
    response = await fetch(input, { ...init, signal: controller.signal });
  } catch (error) {
    clearTimeout(timer);
    throw error;
  }
  // 不读响应体的调用方：计时器到点时请求早已结束，那次中止什么也不做
  return onBodyRead(response, () => clearTimeout(timer));
};
