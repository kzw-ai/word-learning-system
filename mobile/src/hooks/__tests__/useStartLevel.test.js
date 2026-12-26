// 等级从打开首页到存上的整个过程（useHskLevel、useStartLevel 接假后端）：第一次打开存成一级，没存上的下次补存，一次重取只补一次
// 打包时走 React Compiler，会把渲染时算的结果缓存住：每一条都用编译前、编译后的 hook 各跑一遍
/* global jest, describe, test, expect, beforeEach, __dirname */
const mockDisk = new Map();
// 本机存储读得慢：等测试放行才给
const mockSlow = { gate: null };
jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule: true,
  default: { getItem: async key => { await mockSlow.gate; return mockDisk.get(key) ?? null; }, setItem: async (key, value) => { mockDisk.set(key, value); }, removeItem: async key => { mockDisk.delete(key); } },
}));
jest.mock('expo-crypto', () => ({ getRandomValues: values => values }));
jest.mock('expo-secure-store', () => ({}));
jest.mock('expo-router', () => ({ useFocusEffect: run => require('react').useEffect(run, [run]) }));
const mockWho = { id: '' };
jest.mock('@/lib/authHeaders', () => ({ getActiveAuthUserId: () => mockWho.id, isAuthTransitioning: () => false }));
const mockServer = { level: null, saves: [], reads: 0, online: true, canSave: true, words: null, studied: 0 };
jest.mock('@/lib/authClient', () => ({
  authenticatedFetch: async () => {
    mockServer.reads += 1;
    if (!mockServer.online) throw new Error('offline');
    const { level, words, studied } = mockServer;
    return { json: async () => ({ success: true, data: { overallProgress: {
      studiedWords: studied, hskLevel: level ?? 4, levelChosen: level !== null, levels: Object.fromEntries(Object.entries(words).map(([key, count]) => [key, { words: count, studied: 0 }])),
    } } }) };
  },
}));
jest.mock('@/lib/apiClient', () => ({
  saveHskLevel: async (_user, level) => {
    mockServer.saves.push(level);
    if (!mockServer.online || !mockServer.canSave) throw new Error('offline');
    mockServer.level = level;
  },
}));

const fs = require('node:fs');
const path = require('node:path');
const babel = require('@babel/core');
const React = require('react');
const { createRoot } = require('test-renderer');

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const GUEST = 'guest_aaaaaaaaaaaaaaaa';
const ALL = { 1: 300, 2: 197, 3: 300, 4: 600 };
beforeEach(() => {
  mockDisk.clear();
  mockSlow.gate = null;
  mockWho.id = GUEST;
  Object.assign(mockServer, { level: null, saves: [], reads: 0, online: true, canSave: true, words: ALL, studied: 0 });
});

/** 用打包时一样的编译器编一遍（同 useRoundProgress.test.js） */
const compile = (name, load) => {
  const filename = path.resolve(__dirname, `../${name}.ts`);
  // 带 eslint-disable 的函数编译器会跳过：去掉那行，才真的缓存
  const source = fs.readFileSync(filename, 'utf8').replace(/.*eslint-disable.*\n/g, '');
  const { code } = babel.transformSync(source, {
    filename, babelrc: false, configFile: false, presets: ['babel-preset-expo'], plugins: [['babel-plugin-react-compiler', { target: '19' }]],
  });
  expect(code).toMatch(/compiler-runtime/);
  const lib = { exports: {} };
  new Function('module', 'exports', 'require', code)(lib, lib.exports, load);
  return lib.exports;
};

const settle = () => React.act(async () => { for (let i = 0; i < 40; i += 1) await new Promise(resolve => setImmediate(resolve)); });
describe.each([['编译前', false], ['编译后', true]])('%s', (_name, compiled) => {
  /** 打开一次 App（模块重来，本机存着的还在）：首页那样把两个 hook 接起来 */
  const open = async () => {
    let hooks;
    jest.isolateModules(() => {
      // isolateModules 会另给一份 React，和画的这份对不上
      jest.doMock('react', () => React);
      const own = compiled ? name => compile(name, require) : name => require(`../${name}`);
      hooks = { ...own('useHskLevel'), ...own('useStartLevel'), ...require('@/lib/onboarding') };
    });
    const seen = {};
    const shown = [];
    const Home = ({ refresh }) => {
      const hsk = hooks.useHskLevel(mockWho.id, refresh);
      const studied = hsk.overview?.overallProgress.studiedWords;
      const start = hooks.useStartLevel(mockWho.id, hsk, {
        returning: studied > 0, isNewLearner: studied === 0, provenNew: studied === 0, looked: hsk.overview !== null || hsk.overviewFailed,
      });
      Object.assign(seen, { ...hsk, hsk, start });
      if (start.loaded) shown.push(start.level);
      return null;
    };
    const root = createRoot();
    const draw = refresh => React.act(async () => { root.render(React.createElement(Home, { refresh })); });
    await draw(0);
    await settle();
    return { seen, shown, hooks, refresh: async n => { await draw(n); await settle(); }, close: () => React.act(async () => root.unmount()), act: async run => { await React.act(async () => { run(); }); await settle(); } };
  };

  test('第一次打开：存成一级，存一次；下次打开直接是一级', async () => {
    const page = await open();
    expect([mockServer.saves, mockServer.level, page.seen.start.level, page.seen.start.undecided]).toEqual([[1], 1, 1, false]);
    expect(page.seen.level).toBe(1);
    await page.close();
    const again = await open();
    expect([mockServer.saves, again.seen.start.level, again.shown.includes(4)]).toEqual([[1], 1, false]);
  });

  test('第一次打开、服务器不收：按一级显示，一次重取只补一次，不会没完没了；能存了再补上', async () => {
    mockServer.canSave = false;
    const page = await open();
    // 认出是新来的那次，和取回统计后的补存
    expect(mockServer.saves).toEqual([1, 1]);
    expect([page.seen.levelUnsaved, page.seen.start.level]).toEqual([true, 1]);
    const reads = mockServer.reads;
    await settle();
    expect([mockServer.saves.length, mockServer.reads]).toEqual([2, reads]);
    await page.close();
    mockServer.canSave = true;
    const again = await open();
    expect([mockServer.level, again.seen.start.level, again.seen.levelUnsaved]).toEqual([1, 1, false]);
  });

  test('断网打开：照这台设备上选过的显示，不闪四级；连上重取以后补存', async () => {
    const first = await open();
    await first.act(() => first.seen.pickLevel(2));
    expect(mockServer.level).toBe(2);
    mockServer.online = false;
    await first.act(() => first.seen.pickLevel(3));
    await first.close();
    const page = await open();
    expect([page.seen.overviewFailed, page.seen.level]).toEqual([true, 3]);
    mockServer.online = true;
    await page.refresh(1);
    expect([mockServer.level, page.seen.level, page.seen.levelUnsaved]).toEqual([3, 3, false]);
  });

  test('统计先到、本机记着的后读回来：照它显示、补存', async () => {
    const first = await open();
    mockServer.online = false;
    await first.act(() => first.seen.pickLevel(2));
    await first.close();
    let read;
    mockSlow.gate = new Promise(resolve => { read = resolve; });
    Object.assign(mockServer, { online: true, level: null, saves: [] });
    const page = await open();
    expect([mockServer.saves, page.seen.start.loaded, page.seen.start.unsure]).toEqual([[], false, true]);
    await page.act(() => read());
    expect([page.seen.start.loaded, page.seen.level, mockServer.level]).toEqual([true, 2, 2]);
  });

  test('学过的老用户、没选过等级：什么都不存，还是四级', async () => {
    mockServer.studied = 12;
    const page = await open();
    expect([mockServer.saves, page.seen.start.level, page.seen.start.unsure]).toEqual([[], 4, false]);
  });

  test('没有一、二级的旧后端：不存一级，也不放这两个选项', async () => {
    mockServer.words = { 3: 300, 4: 600 };
    const page = await open();
    expect([mockServer.saves, page.seen.start.level]).toEqual([[], 4]);
    expect(page.hooks.levelOptions(page.seen.overview.overallProgress).map(({ value }) => value)).toEqual([3, 4]);
    expect(page.hooks.levelOptions(null).length).toBe(4);
  });

  test('账号第一次打开：先不存，关掉开头说明、点开始时存成一级', async () => {
    mockWho.id = 'u1';
    const page = await open();
    expect([mockServer.saves, page.seen.start.level, page.seen.start.undecided]).toEqual([[], 1, true]);
    await page.act(() => page.seen.start.settle());
    expect([mockServer.level, page.seen.start.undecided]).toEqual([1, false]);
  });

  test('访客时选了二级、看过说明再登录，账号没选过：照访客时的存', async () => {
    const guest = await open();
    await guest.act(() => { guest.seen.pickLevel(2); guest.hooks.markOnboardingSeen(); });
    await guest.close();
    mockWho.id = 'u1';
    Object.assign(mockServer, { level: null, saves: [] });
    const page = await open();
    expect([mockServer.saves, mockServer.level, page.seen.start.level, page.seen.start.pending]).toEqual([[2], 2, 2, false]);
  });

  test('没选过的人点了显示着的四级：照存，以后不再当他没选过', async () => {
    mockServer.studied = 12;
    const page = await open();
    await page.act(() => page.seen.pickLevel(4));
    expect([mockServer.saves, mockServer.level]).toEqual([[4], 4]);
    await page.act(() => page.seen.pickLevel(4));
    expect(mockServer.saves).toEqual([4]);
  });

  test('词数和出自哪版词表；没取到统计时只写词表', async () => {
    const { hooks } = await open();
    const plain = text => text.replace(/\u00a0/g, ' ');
    const stats = { levels: { 1: { words: 300 }, 4: { words: 600 } } };
    expect(plain(hooks.levelNote(1, stats))).toBe('300 words · new HSK (2025)');
    expect(plain(hooks.levelNote(4, stats))).toBe('600 words · old HSK (2012)');
    expect(plain(hooks.levelNote(4, null, true))).toBe('Old HSK (2012)');
    expect(plain(hooks.levelNote(4, null))).toBe(' ');
    expect(plain(hooks.finishedTitle({ level: 1, words: 300, next: 2 }))).toBe('You’ve learned all 300 HSK 1 words');
  });
});
