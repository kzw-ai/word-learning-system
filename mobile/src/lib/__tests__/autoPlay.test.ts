// 自动发音的开关：默认开；关掉以后记得住；读屏器开着时不自动读

type AutoPlay = typeof import('../autoPlay');

const load = (saved: string | null, screenReader = false) => {
  jest.resetModules();
  let changed: (value: boolean) => void = () => undefined;
  const setItem = jest.fn(async () => undefined);
  jest.doMock('@react-native-async-storage/async-storage', () => ({ __esModule: true, default: { getItem: async () => saved, setItem } }));
  jest.doMock('react-native', () => ({
    AccessibilityInfo: {
      isScreenReaderEnabled: async () => screenReader,
      addEventListener: (_: string, listener: typeof changed) => { changed = listener; },
    },
  }));
  const autoPlay: AutoPlay = require('../autoPlay');
  return { autoPlay, setItem, screenReaderChanged: (value: boolean) => changed(value) };
};

const settle = () => new Promise<void>(resolve => { setImmediate(() => resolve()); });

describe('自动发音的开关', () => {
  it('没设过时开着；上次关了，启动后还是关着，并通知界面', async () => {
    const fresh = load(null);
    await settle();
    expect(fresh.autoPlay.autoPlayOn()).toBe(true);

    const off = load('0');
    const notify = jest.fn();
    off.autoPlay.subscribeAutoPlay(notify);
    await settle();
    expect(off.autoPlay.autoPlaySetting()).toBe(false);
    expect(notify).toHaveBeenCalledTimes(1);
  });

  it('还没读回上次的设置就拨了开关：以这次拨的为准', async () => {
    const { autoPlay, setItem } = load('0');
    autoPlay.setAutoPlay(true);
    await settle();
    expect(autoPlay.autoPlayOn()).toBe(true);
    expect(setItem).toHaveBeenCalledWith('learningSystem.autoPlay', '1');
  });

  it('读屏器开着时不自动读，设置本身不变', async () => {
    const { autoPlay, screenReaderChanged } = load(null, true);
    await settle();
    expect(autoPlay.autoPlayOn()).toBe(false);
    expect(autoPlay.autoPlaySetting()).toBe(true);
    screenReaderChanged(false);
    expect(autoPlay.autoPlayOn()).toBe(true);
  });
});
