/* eslint-disable import/first -- jest.mock 必须在 import 之前 */
jest.mock('../apiClient', () => ({
  saveHskLevel: jest.fn(),
}));
jest.mock('../storage', () => ({
  getLocalWithRetry: () => Promise.resolve(null),
  setLocalWithRetry: () => Promise.resolve(true),
}));
let mockActiveUserId: string | null = 'guest_a';
jest.mock('../authHeaders', () => ({
  getActiveAuthUserId: () => mockActiveUserId,
  isAuthTransitioning: () => false,
}));

import { chosenLevel } from '../chosenLevel';
import {
  acknowledgeLevelFailure,
  beginLevelRead,
  chooseLevel,
  getLevelState,
  levelIsKnown,
  levelSaved,
  noteServerLevel,
  resetLevelStoreForTests,
  shownLevel,
  subscribeLevel,
  type Level,
} from '../levelStore';

/** 可控的保存：每次调用记下等级，等测试放行（成功或失败） */
const makeSaver = () => {
  const calls: { level: Level; resolve: () => void; reject: () => void }[] = [];
  const save = (_owner: string, level: Level) =>
    new Promise<void>((resolve, reject) => {
      calls.push({ level, resolve, reject: () => reject(new Error('offline')) });
    });
  return { calls, save };
};
const tick = () => new Promise(resolve => setTimeout(resolve, 0));

describe('levelStore', () => {
  beforeEach(() => {
    resetLevelStoreForTests();
    mockActiveUserId = 'guest_a';
  });

  it('没读到也没选过时不知道是哪一级；正在存、读到以后才算知道', () => {
    expect(levelIsKnown(getLevelState('guest_a'))).toBe(false);
    const { save } = makeSaver();
    void chooseLevel('guest_a', 3, save);
    expect(levelIsKnown(getLevelState('guest_a'))).toBe(true);
    noteServerLevel('guest_b', beginLevelRead('guest_b'), 4);
    expect(levelIsKnown(getLevelState('guest_b'))).toBe(true);
  });

  it('连点按先后存，被后来的选择取代、还没发的不发', async () => {
    const { calls, save } = makeSaver();
    void chooseLevel('guest_a', 3, save);
    await tick(); // 第一次已经发出
    void chooseLevel('guest_a', 4, save);
    void chooseLevel('guest_a', 3, save);
    await tick();
    expect(calls.map(c => c.level)).toEqual([3]);
    calls[0].resolve();
    await tick();
    // 第二次（4）轮到时已被第三次取代，不发；第三次发
    expect(calls.map(c => c.level)).toEqual([3, 3]);
    calls[1].resolve();
    await expect(levelSaved('guest_a')).resolves.toBe(true);
    const state = getLevelState('guest_a');
    expect(state.confirmed).toBe(3);
    expect(state.chosen).toBeNull();
    expect(state.pending).toBe(false);
  });

  it('离开首页再回来：新首页看到正在存的选择，存完的结果也看得到', async () => {
    const { calls, save } = makeSaver();
    noteServerLevel('guest_a', beginLevelRead('guest_a'), 4);
    // 首页 A 选了 3，保存很慢；A 卸载，首页 B 挂上
    void chooseLevel('guest_a', 3, save);
    let notified = 0;
    const unsubscribe = subscribeLevel('guest_a', () => {
      notified += 1;
    });
    expect(shownLevel(getLevelState('guest_a'))).toBe(3);
    // B 的统计在保存完成前发出、读到旧的 4：不采用
    const staleRead = beginLevelRead('guest_a');
    await tick();
    calls[0].resolve();
    await tick();
    expect(noteServerLevel('guest_a', staleRead, 4)).toBe(false);
    expect(shownLevel(getLevelState('guest_a'))).toBe(3);
    expect(notified).toBeGreaterThan(0);
    // 保存完成后重取的统计照常采用
    expect(noteServerLevel('guest_a', beginLevelRead('guest_a'), 3)).toBe(true);
    unsubscribe();
  });

  it('统计在保存期间发出、保存完成后才回来：也不采用', async () => {
    const { calls, save } = makeSaver();
    const read = beginLevelRead('guest_a');
    void chooseLevel('guest_a', 3, save);
    await tick();
    calls[0].resolve();
    await tick();
    expect(noteServerLevel('guest_a', read, 4)).toBe(false);
    expect(getLevelState('guest_a').confirmed).toBe(3);
  });

  it('没存上：显示退回服务器上的等级，记下没存上；版本号变了（首页会重取）', async () => {
    const { calls, save } = makeSaver();
    noteServerLevel('guest_a', beginLevelRead('guest_a'), 4);
    const before = getLevelState('guest_a').version;
    const result = chooseLevel('guest_a', 3, save);
    const waiting = levelSaved('guest_a');
    await tick();
    calls[0].reject();
    await expect(result).resolves.toBe(false);
    await expect(waiting).resolves.toBe(false);
    const state = getLevelState('guest_a');
    expect(shownLevel(state)).toBe(4);
    expect(state.failed).toBe(true);
    expect(state.version).toBe(before + 1);
    // 之后再等（没有排着的）不挡 Start
    await expect(levelSaved('guest_a')).resolves.toBe(true);
    acknowledgeLevelFailure('guest_a');
    expect(getLevelState('guest_a').failed).toBe(false);
  });

  it('这台设备上记着最后选的和存上没有：存完以前关了 App、没存上，下次照它补存', async () => {
    const { calls, save } = makeSaver();
    void chooseLevel('guest_a', 1, save);
    expect(chosenLevel()).toEqual({ userId: 'guest_a', level: 1, saved: false });
    await tick(); // 第一次已经发出
    void chooseLevel('guest_a', 2, save);
    await tick();
    calls[0].resolve();
    await tick();
    // 先发的那次存上了，不能把后选的记成存上了
    expect(chosenLevel()).toEqual({ userId: 'guest_a', level: 2, saved: false });
    calls[1].reject();
    await tick();
    expect(chosenLevel()).toEqual({ userId: 'guest_a', level: 2, saved: false });
    void chooseLevel('guest_a', 2, save);
    await tick();
    calls[2].resolve();
    await tick();
    expect(chosenLevel()).toEqual({ userId: 'guest_a', level: 2, saved: true });
  });

  it('前一次没存上、后一次存上了：按后一次算，不报没存上', async () => {
    const { calls, save } = makeSaver();
    void chooseLevel('guest_a', 3, save);
    await tick();
    void chooseLevel('guest_a', 4, save);
    await tick();
    calls[0].reject();
    await tick();
    calls[1].resolve();
    await expect(levelSaved('guest_a')).resolves.toBe(true);
    const state = getLevelState('guest_a');
    expect(state.failed).toBe(false);
    expect(state.confirmed).toBe(4);
  });

  it('新访客首次保存和后来的选择走同一条队列：后选的不被先发的盖掉', async () => {
    const { calls, save } = makeSaver();
    // 首页 A 点 Start：保存默认显示的 4，很慢
    const start = chooseLevel('guest_a', 4, save);
    await tick();
    // 回到首页 B，选了 3
    void chooseLevel('guest_a', 3, save);
    await tick();
    calls[0].resolve();
    await start;
    await tick();
    expect(calls.map(c => c.level)).toEqual([4, 3]);
    calls[1].resolve();
    await levelSaved('guest_a');
    expect(getLevelState('guest_a').confirmed).toBe(3);
  });

  it('当前身份已经不是它（换号、退回访客）：不发，也不报没存上', async () => {
    const { calls, save } = makeSaver();
    mockActiveUserId = 'user_b';
    await expect(chooseLevel('guest_a', 3, save)).resolves.toBe(true);
    expect(calls).toHaveLength(0);
    const state = getLevelState('guest_a');
    expect(state.chosen).toBeNull();
    expect(state.failed).toBe(false);
  });

  it('还没轮到发就被后来的选择取代：只发最后一次', async () => {
    const { calls, save } = makeSaver();
    void chooseLevel('guest_a', 3, save);
    void chooseLevel('guest_a', 4, save);
    await tick();
    expect(calls.map(c => c.level)).toEqual([4]);
    calls[0].resolve();
    await levelSaved('guest_a');
    expect(getLevelState('guest_a').confirmed).toBe(4);
  });

  it('不同身份分开', async () => {
    const { calls, save } = makeSaver();
    void chooseLevel('guest_a', 3, save);
    expect(shownLevel(getLevelState('user_b'))).toBe(4);
    expect(getLevelState('user_b').pending).toBe(false);
    await tick();
    calls[0].resolve();
    await levelSaved('guest_a');
  });

  it('读到有效统计才算确认过服务器等级；服务器还没存过也算确认过', () => {
    expect(getLevelState('guest_a').serverKnown).toBe(false);
    noteServerLevel('guest_a', beginLevelRead('guest_a'), null);
    const state = getLevelState('guest_a');
    expect(state.serverKnown).toBe(true);
    expect(state.confirmed).toBeNull();
  });

  it('统计在保存期间回来（不采用）、保存又失败：服务器等级算没确认过（Start 不会拿默认的 4 去改）', async () => {
    const { calls, save } = makeSaver();
    const read = beginLevelRead('guest_a');
    void chooseLevel('guest_a', 3, save);
    expect(noteServerLevel('guest_a', read, 3)).toBe(false);
    await tick();
    calls[0].reject();
    await levelSaved('guest_a');
    const state = getLevelState('guest_a');
    expect(state.serverKnown).toBe(false);
    expect(state.confirmed).toBeNull();
    expect(shownLevel(state)).toBe(4);
  });

  it('存上了但响应丢了：重取统计读到的正是没存上的那个，不再提示没存上', async () => {
    const { calls, save } = makeSaver();
    noteServerLevel('guest_a', beginLevelRead('guest_a'), 4);
    void chooseLevel('guest_a', 3, save);
    await tick();
    calls[0].reject();
    await levelSaved('guest_a');
    expect(getLevelState('guest_a').failed).toBe(true);
    expect(getLevelState('guest_a').failedChoice).toBe(3);
    expect(noteServerLevel('guest_a', beginLevelRead('guest_a'), 3)).toBe(true);
    const state = getLevelState('guest_a');
    expect(state.failed).toBe(false);
    expect(shownLevel(state)).toBe(3);
  });

  it('重取读到的不是没存上的那个：仍提示没存上', async () => {
    const { calls, save } = makeSaver();
    noteServerLevel('guest_a', beginLevelRead('guest_a'), 4);
    void chooseLevel('guest_a', 3, save);
    await tick();
    calls[0].reject();
    await levelSaved('guest_a');
    noteServerLevel('guest_a', beginLevelRead('guest_a'), 4);
    expect(getLevelState('guest_a').failed).toBe(true);
  });

  it('保存失败时已经换了身份：不给旧身份留「没存上」', async () => {
    const { calls, save } = makeSaver();
    void chooseLevel('guest_a', 3, save);
    await tick();
    mockActiveUserId = 'user_b';
    calls[0].reject();
    await levelSaved('guest_a');
    expect(getLevelState('guest_a').failed).toBe(false);
  });
});
