/**
 * 业务请求收到 401 之后怎么问校验接口（见 LearningContext）。
 *
 * 不直接认定登录失效：网关、代理也可能回 401（凭证其实还有效），先问校验接口，它明确说凭证无效才提示。
 * - 连着几个 401 合并：正在问、已经定了再问的时间、约好等别的校验结束再问、等回前台再问的，到时一起问。
 * - 正在进行的另一次校验（同一身份，401 之前发出的，那时凭证可能还有效）：等它结束再问一次。
 * - 没问出结论（网络、钥匙串一时出错）：过一会儿再问，合计最多再问 maxRetries 次。到时不在前台的，
 *   回到前台立刻问（不看回前台复验的节流：那个节流可能是 401 之前的一次成功校验记下的）。
 * - 问出结论（包括登录失效提示已经弹出）就清零、撤掉定时；换了身份（退出、换号、重新登录）从头算，旧的定时作废。
 * - 问的期间又来了 401：问出「有效」不能替它们作答（校验可能在凭证失效之前就查完了），立即再问一次；同一批只立即补问
 *   这一次，补问期间又来了的，按没问出结论的办法过一会儿再问（同样受次数上限）。
 * - 复用别处已经开始的校验时，按那次校验开始时的 401 次数判断（见 inFlightFor 的 mark）。
 * - 别处发起的校验（回前台复验）问出结论、期间没有新的 401：也算这批有了结论（见 observe）。
 * - 重问用完还没结论：这一批 401 不再问；之后再收到 401 只再问一次（不再重新排两次），问出结论才恢复。
 */
export type UnauthorizedRecheckDeps = {
  /** 当前身份和认证代次，例如 `user\n3` */
  identityKey: () => string;
  /** 登录失效提示已经弹出来了（等学习者选） */
  expiredShown: () => boolean;
  /** 校验当前凭证，返回有没有问出结论 */
  validate: () => Promise<boolean>;
  /** 这个身份正在进行的校验（没有就是 null）和它开始时这个身份收到过几次 401（markFor 记下的） */
  inFlightFor: (key: string) => { run: Promise<unknown>; mark: number } | null;
  isActive: () => boolean;
  delayMs: number;
  maxRetries: number;
};

type State = {
  key: string;
  /** 有没问出结论的 401 */
  pending: boolean;
  /** 这里发起的校验还没回来 */
  asking: boolean;
  /** 约好等进行中的另一次校验结束再问 */
  afterInFlight: boolean;
  timer: ReturnType<typeof setTimeout> | null;
  /** 没问出结论之后又排了几次 */
  retries: number;
  /** 该再问的时候不在前台：回前台立刻问 */
  onForeground: boolean;
  /** 这个身份收到过几次 401（校验开始时记下，结束时比较：期间有没有新的） */
  count: number;
  /** 这一批已经因为「问的期间又来了 401」多问过一次 */
  tailUsed: boolean;
};

const fresh = (key: string): State => ({
  key,
  pending: false,
  asking: false,
  afterInFlight: false,
  timer: null,
  retries: 0,
  onForeground: false,
  count: 0,
  tailUsed: false,
});

export function createUnauthorizedRecheck(deps: UnauthorizedRecheckDeps) {
  let state = fresh('');
  let disposed = false;

  const reset = (key: string) => {
    if (state.timer) clearTimeout(state.timer);
    state = fresh(key);
  };

  /** 问出结论：清零、撤掉定时 */
  const settle = (s: State) => {
    if (s.timer) clearTimeout(s.timer);
    s.timer = null;
    s.pending = false;
    s.retries = 0;
    s.onForeground = false;
    s.tailUsed = false;
  };

  /** 当前还是这一份状态、这个身份 */
  const current = (s: State) => !disposed && state === s && deps.identityKey() === s.key;

  const ask = (s: State) => {
    if (!current(s) || s.asking) return;
    if (deps.expiredShown()) {
      settle(s);
      return;
    }
    s.onForeground = false;
    s.asking = true;
    // validate 会复用进行中的那次校验：按它开始时的次数算，不按现在的
    const mark = deps.inFlightFor(s.key)?.mark ?? s.count;
    void deps.validate().then(
      settled => afterAsk(s, settled, mark),
      () => afterAsk(s, false, mark)
    );
  };

  const afterAsk = (s: State, answered: boolean, mark: number) => {
    s.asking = false;
    // 身份换了（退出、换号）：这份状态作废，不再排定时
    if (!current(s)) return;
    if (deps.expiredShown()) {
      settle(s);
      return;
    }
    let settled = answered;
    // 问出了「有效」，但问的期间又来了 401：这个结论早于最新的 401
    const staleAnswer = settled && s.count !== mark;
    if (staleAnswer) {
      if (!s.tailUsed) {
        s.tailUsed = true;
        ask(s);
        return;
      }
      // 补问期间又来了 401：这批不再立即问，下面按没问出结论的退避再问
      settled = false;
    }
    if (settled) {
      settle(s);
      return;
    }
    if (s.timer) return;
    if (s.retries >= deps.maxRetries) {
      // 重问用完：这一批不再问（retries 不清零：之后的 401 只问一次）。立即补问的机会留给下一批。
      // 最后这次问出的「有效」早于最新的 401（凭证可能就在这期间失效）：还欠那个 401 一次校验，
      // 留到下次回前台问（不看节流，每次回前台最多一次）
      s.tailUsed = false;
      if (staleAnswer) {
        s.onForeground = true;
        return;
      }
      s.pending = false;
      s.onForeground = false;
      return;
    }
    s.retries += 1;
    if (!deps.isActive()) {
      s.onForeground = true;
      return;
    }
    const timer = setTimeout(() => {
      if (s.timer !== timer) return;
      s.timer = null;
      if (!current(s)) return;
      if (deps.isActive()) ask(s);
      else s.onForeground = true;
    }, deps.delayMs);
    s.timer = timer;
  };

  return {
    /** 有业务请求收到 401 */
    onUnauthorized() {
      if (disposed) return;
      const key = deps.identityKey();
      if (state.key !== key) reset(key);
      const s = state;
      s.pending = true;
      s.count += 1;
      if (s.asking || s.timer || s.afterInFlight) return;
      // 约好回前台再问、现在还在后台：到时一起问
      if (s.onForeground && !deps.isActive()) return;
      const inFlight = deps.inFlightFor(key)?.run;
      if (inFlight) {
        s.afterInFlight = true;
        const done = () => {
          s.afterInFlight = false;
          // 等的那次之后已经问出结论、或者排上了再问：不用补问
          if (s.pending && !s.timer && !(s.onForeground && !deps.isActive())) ask(s);
        };
        void inFlight.then(done, done);
      } else {
        ask(s);
      }
    },
    /** 别处要开始一次校验：记下这时收到过几次 401（结束时交给 observe） */
    markFor(key: string): number {
      return state.key === key ? state.count : 0;
    },
    /**
     * 别处发起的校验结束了。问出结论、而且开始以后这个身份没再收到 401：这批 401 有了结论，清零、撤掉定时。
     * 开始以后又来了 401 的不算（可能是凭证失效之前查的），照这里的安排再问
     */
    observe(key: string, mark: number, settled: boolean) {
      const s = state;
      if (!settled || s.key !== key || !current(s)) return;
      if (deps.expiredShown() || s.count === mark) settle(s);
    },
    /** 回到前台：有约好回前台再问的就问 */
    onForeground() {
      const s = state;
      if (s.pending && s.onForeground && !s.timer) ask(s);
    },
    dispose() {
      disposed = true;
      reset('');
    },
    /** 测试用 */
    snapshot() {
      const { timer, ...rest } = state;
      return { ...rest, hasTimer: timer !== null };
    },
  };
}
