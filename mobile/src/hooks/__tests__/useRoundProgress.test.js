// useRoundProgress 读的是模块里的存储和现在的日期，React Compiler 看不出来，会把结果缓存住（打包后才这样，jest 平时不走编译器）。
// 这里用打包时一样的编译器编一遍再跑：做完一轮、过了一夜，都要跟着变
/* global jest, test, expect, beforeEach, afterEach, __dirname */
const mockDisk = new Map();
jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule: true,
  default: {
    getAllKeys: async () => [...mockDisk.keys()],
    multiGet: async keys => keys.map(key => [key, mockDisk.get(key) ?? null]),
    setItem: async (key, value) => { mockDisk.set(key, value); },
    removeItem: async key => { mockDisk.delete(key); }
  }
}));
jest.mock('@/lib/authHeaders', () => ({
  getActiveAuthUserId: () => 'guest_a', isAuthTransitioning: () => false, getAuthEpoch: () => 0, getAuthHeaders: async () => ({}), notifyIfUnauthorized: () => undefined
}));
jest.mock('@/lib/fetchWithTimeout', () => ({ fetchWithTimeout: async () => { throw new Error('offline'); } }));
jest.mock('@/lib/exercise/questions', () => ({ shuffled: items => [...items] }));
jest.mock('expo-crypto', () => ({ randomUUID: () => 'id' }));
jest.mock('@/context/LearningSessionContext', () => {
  const { todayReviewKey } = jest.requireActual('@/lib/reviewDay');
  return { reviewedToday: session => (session.reviewedOn === todayReviewKey() ? session.reviewedWordIds : []) };
});

const fs = require('node:fs');
const path = require('node:path');
const babel = require('@babel/core');
const React = require('react');
const { createRoot } = require('test-renderer');
const { todayReviewKey } = require('@/lib/reviewDay');
const { writeDay } = require('@/lib/reviewRound/storage');
const reviewRound = require('@/lib/reviewRound');

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const FILE = path.resolve(__dirname, '../useRoundProgress.ts');

const compile = source => {
  const { code } = babel.transformSync(source, {
    filename: FILE, babelrc: false, configFile: false, presets: ['babel-preset-expo'], plugins: [['babel-plugin-react-compiler', { target: '19' }]]
  });
  const lib = { exports: {} };
  new Function('module', 'exports', 'require', code)(lib, lib.exports, require);
  return lib.exports.useRoundProgress;
};

/** 挂一个一直不卸载的页面，again 是它自己重新渲染一次 */
const mount = async (useRoundProgress, session) => {
  const seen = {};
  let force;
  const Page = () => {
    const [, set] = React.useState(0);
    force = () => set(n => n + 1);
    Object.assign(seen, useRoundProgress('guest_a', session));
    return null;
  };
  const root = createRoot();
  await React.act(async () => { root.render(React.createElement(Page)); });
  return { seen, again: () => React.act(async () => force()) };
};

const EVENING = new Date(2026, 11, 25, 20);
beforeEach(() => {
  jest.useFakeTimers({ now: EVENING, doNotFake: ['queueMicrotask', 'nextTick', 'setImmediate'] });
});
afterEach(() => {
  jest.useRealTimers();
});

const source = fs.readFileSync(FILE, 'utf8');

test('打包后也一样：做完一轮马上算进今天复习过的', async () => {
  const { seen, again } = await mount(compile(source), { reviewedOn: '', reviewedWordIds: [] });
  expect(seen.reviewed).toEqual([]);
  const { store } = reviewRound.createReviewRound({ userId: 'guest_a' }).deps;
  await React.act(async () => { writeDay(store, 'guest_a', { day: '2026-12-25', extras: true, done: [1, 2] }); });
  await again();
  expect(seen.reviewed).toEqual([1, 2]);
  writeDay(store, 'guest_a', { day: '2026-12-25', extras: true, done: [] });
});

test('打包后也一样：页面过了一夜，昨天复习过的词又算到期', async () => {
  const session = { reviewedOn: todayReviewKey(), reviewedWordIds: [7] };
  const { seen, again } = await mount(compile(source), session);
  expect(seen.stillDue([7])).toEqual([]);
  jest.setSystemTime(new Date(2026, 11, 26, 9));
  await again();
  expect(seen.stillDue([7])).toEqual([7]);
});

test('去掉「use no memo」就会缓存住：上面两条真的在测编译后的样子', async () => {
  const session = { reviewedOn: todayReviewKey(), reviewedWordIds: [7] };
  const { seen, again } = await mount(compile(source.replace("'use no memo';", '')), session);
  jest.setSystemTime(new Date(2026, 11, 26, 9));
  await again();
  expect(seen.stillDue([7])).toEqual([]);
});
