// 填字题手写还是打字：选过就记在这台设备上

type FillModeModule = typeof import('../exercise/fillMode');

const load = (saved: string | null) => {
  jest.resetModules();
  const setItem = jest.fn(async () => undefined);
  jest.doMock('@react-native-async-storage/async-storage', () => ({ __esModule: true, default: { getItem: async () => saved, setItem } }));
  const fillMode: FillModeModule = require('../exercise/fillMode');
  return { fillMode, setItem };
};

const settle = () => new Promise<void>(resolve => { setImmediate(() => resolve()); });

describe('填字题手写还是打字', () => {
  it('没选过时手写；上次选了打字，这次启动还是打字', async () => {
    const fresh = load(null);
    await settle();
    expect(fresh.fillMode.preferredFillMode()).toBe('write');
    const typed = load('type');
    await settle();
    expect(typed.fillMode.preferredFillMode()).toBe('type');
  });

  it('还没读回上次的就选了：以这次选的为准，并存下来', async () => {
    const { fillMode, setItem } = load('type');
    fillMode.rememberFillMode('write');
    await settle();
    expect(fillMode.preferredFillMode()).toBe('write');
    expect(setItem).toHaveBeenCalledWith('learningSystem.fillInputMode', 'write');
  });
});
