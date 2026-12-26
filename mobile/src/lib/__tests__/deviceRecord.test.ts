/* eslint-disable import/first -- jest.mock 必须在 import 之前 */
const mockDisk = new Map<string, string>();
jest.mock('../storage', () => ({
  getLocalWithRetry: async (key: string) => mockDisk.get(key) ?? null,
  setLocalWithRetry: async (key: string, value: string) => { mockDisk.set(key, value); return true; },
}));

import { deviceRecord } from '../deviceRecord';

const tick = () => new Promise(resolve => setTimeout(resolve, 0));
/** 重新打开一次 App：模块重来，本机存着的还在 */
const reopen = () => {
  let chosen!: typeof import('../chosenLevel');
  let onboarding!: typeof import('../onboarding');
  jest.isolateModules(() => {
    chosen = require('../chosenLevel');
    onboarding = require('../onboarding');
  });
  return { ...chosen, ...onboarding };
};

beforeEach(() => mockDisk.clear());

describe('这台设备上记着的', () => {
  it('打开时读进内存；读回来以前分得清「没存过」和「还不知道」', async () => {
    mockDisk.set('k', '5');
    const record = deviceRecord('k', Number);
    let told = 0;
    const stop = record.subscribe(() => { told += 1; });
    expect([record.get(), record.loaded()]).toEqual([null, false]);
    await tick();
    expect([record.get(), record.loaded(), told]).toEqual([5, true, 1]);
    stop();
    record.set(6);
    expect([record.get(), told]).toEqual([6, 1]);
    await tick();
    expect(mockDisk.get('k')).toBe('6');
  });

  it('读回来以前就改了：以改的为准，不被旧的盖掉', async () => {
    mockDisk.set('k', '5');
    const record = deviceRecord('k', Number);
    record.set(7);
    await tick();
    expect([record.get(), record.loaded(), mockDisk.get('k')]).toEqual([7, true, '7']);
  });

  it('选过的等级、看过的说明：下次打开还在；坏了的当没有', async () => {
    const first = reopen();
    await tick();
    expect([first.chosenLevel(), first.onboardingSeen()]).toEqual([null, false]);
    first.rememberChosen({ userId: 'guest_a', level: 1, saved: false });
    first.markOnboardingSeen();
    await tick();
    const again = reopen();
    await tick();
    expect(again.chosenLevel()).toEqual({ userId: 'guest_a', level: 1, saved: false });
    expect(again.onboardingSeen()).toBe(true);
    for (const broken of ['not json', 'null', '{"userId":"a","level":5}', '{"level":1}']) {
      mockDisk.set('learningSystem.chosenLevel', broken);
      const bad = reopen();
      await tick();
      expect([broken, bad.chosenLevel(), bad.chosenLevelLoaded()]).toEqual([broken, null, true]);
    }
  });
});
