// 请求超时：fetch 本身不会超时，弱网或网络「黑洞」时请求会一直挂着。练习页收尾要等作答、
// 建会话、结束会话这些请求，挂住时「SAVING…」一直转，Continue 也点不了，只能离开页面丢掉作答。
// 超过时限就中止，调用方按网络错误处理（练习页把作答记成没存上，提示点 Continue 重试）。
// 时限一直管到响应体读完：服务器发了响应头、响应体却挂住时，json()、text() 等也会被中止。
// 调用方自己传了 signal 的不另加。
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
