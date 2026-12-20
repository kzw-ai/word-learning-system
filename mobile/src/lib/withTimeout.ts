/** 等 promise，超过 ms 毫秒就按出错处理（它之后才完成的结果不再用）。onTimeout：超时的那一刻调用（告诉还在做的那件事别再往下做） */
export const withTimeout = <T>(promise: Promise<T>, ms: number, message: string, onTimeout?: () => void): Promise<T> =>
  new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      onTimeout?.();
      reject(new Error(message));
    }, ms);
    promise.then(
      value => { clearTimeout(timer); resolve(value); },
      error => { clearTimeout(timer); reject(error); },
    );
  });
