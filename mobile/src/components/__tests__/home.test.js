// 首页：第一次来的人先问会多少中文、从几级学起，学完一级去下一级。假后端，本机存储、等级、开头说明的判断都是真的。
// 打包时走 React Compiler，会把渲染时算的结果缓存住：每一条都用编译前、编译后的 hook 各跑一遍
/* global jest, describe, test, expect, beforeEach, __dirname */
const mockDisk = new Map();
jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule: true,
  default: { getItem: async key => mockDisk.get(key) ?? null, setItem: async (key, value) => { mockDisk.set(key, value); }, removeItem: async key => { mockDisk.delete(key); } },
}));
jest.mock('expo-secure-store', () => ({}));
const mockWho = { id: '', saved: true, focused: true };
jest.mock('@/lib/guestIdentity', () => ({ isGuestId: id => /^guest_/.test(id ?? ''), isGuestIdSaved: () => mockWho.saved }));
jest.mock('@/lib/authHeaders', () => ({ getActiveAuthUserId: () => mockWho.id, isAuthTransitioning: () => false }));
const mockGo = jest.fn();
jest.mock('expo-router', () => ({
  router: { replace: path => mockGo(path) },
  useSegments: () => ['(tabs)'],
  // 换到别的标签时首页还在：没轮到它时不跑
  useFocusEffect: run => { const { focused } = mockWho; require('react').useEffect(() => (focused ? run() : undefined), [run, focused]); },
}));

/** 后端：每个人一份 */
const mockServer = { people: {}, online: true, canSave: true, words: null, saves: [], gate: null, saveGate: null };
const NEXT = { 1: '一', 2: '一起', 3: '礼物', 4: '得' };
const mockPerson = id => (mockServer.people[id] ??= { level: null, studied: {}, due: [] });
const mockReply = async url => {
  const id = url.split('/user/')[1].split('/')[0];
  await mockServer.gate;
  if (!mockServer.online) throw new Error('offline');
  const { level, studied, due, finished } = mockPerson(id);
  const count = Object.values(studied).reduce((sum, n) => sum + n, 0);
  if (url.includes('/due')) return { success: true, data: due.map((word, i) => ({ word_id: 900 + i, word })), nextWord: finished ? null : { wordId: 1, word: NEXT[level ?? 4] }, nextReviewAt: null };
  return { success: true, data: { overallProgress: {
    studiedWords: count, hskLevel: level ?? 4, levelChosen: level !== null, finishedLevel: finished,
    levels: Object.fromEntries(Object.entries(mockServer.words).map(([key, words]) => [key, { words, studied: studied[key] ?? 0 }])),
  } } };
};
jest.mock('@/lib/authClient', () => ({ authenticatedFetch: async url => { const body = await mockReply(url); return { json: async () => body }; } }));
jest.mock('@/lib/apiClient', () => ({
  fetchWord: async () => ({ pinyin: '', definition: '' }),
  saveHskLevel: async (id, level) => {
    mockServer.saves.push(level);
    await mockServer.saveGate;
    if (!mockServer.online || !mockServer.canSave) throw new Error('offline');
    mockPerson(id).level = level;
  },
}));
const mockSession = { session: {}, restored: true, serverStateLoaded: true };
jest.mock('@/context/LearningContext', () => ({ useLearningContext: () => ({ userId: mockWho.id }) }));
jest.mock('@/context/LearningSessionContext', () => ({
  todayReviewKey: () => '2026-12-26', useNotStudyingPage: () => undefined,
  useLearningSession: () => ({ hydrated: true, ...mockSession, updateSession: () => undefined }),
}));
const mockNotice = { shown: false };
jest.mock('@/lib/signInNotice', () => ({ useSignInNoticeVisible: () => mockNotice.shown }));
jest.mock('@/components/ExpiredSignInAlert', () => ({ useExpiredPromptVisible: () => false }));
jest.mock('@/hooks/useRoundProgress', () => ({ useRoundProgress: () => ({ openRound: null, reviewed: [], stillDue: due => due }) }));
const mockElement = name => function Mock({ children, ref, ...props }) { return require('react').createElement(name, props, children); };
jest.mock('expo-image', () => ({ Image: () => null }));
jest.mock('@/components/HowItWorks', () => ({ __esModule: true, default: mockElement('Intro') }));
jest.mock('@/components/Screen', () => ({ __esModule: true, default: ({ nav, footer, children }) => [nav, children, footer].map((part, i) => require('react').createElement('Part', { key: i }, part)) }));
jest.mock('@/components/NavBar', () => ({ __esModule: true, default: ({ right }) => right, NavButton: mockElement('NavButton') }));
jest.mock('@/components/PrimaryButton', () => ({ __esModule: true, default: mockElement('Start') }));
jest.mock('@/components/Segmented', () => ({ __esModule: true, default: mockElement('Levels') }));
jest.mock('@/components/WordTiles', () => ({ __esModule: true, default: mockElement('Tiles') }));
jest.mock('@/components/Meter', () => ({ __esModule: true, default: () => null }));
jest.mock('@/components/Calendar', () => ({ __esModule: true, default: () => null }));
jest.mock('@/components/Icon', () => ({ __esModule: true, default: mockElement('Icon') }));

const fs = require('node:fs');
const path = require('node:path');
const babel = require('@babel/core');
const React = require('react');
const { createRoot } = require('test-renderer');

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const GUEST = 'guest_a';
const ALL = { 1: 300, 2: 197, 3: 300, 4: 600 };
beforeEach(() => {
  mockDisk.clear();
  mockGo.mockClear();
  Object.assign(mockWho, { id: GUEST, saved: true, focused: true });
  Object.assign(mockServer, { people: {}, online: true, canSave: true, words: ALL, saves: [], gate: null, saveGate: null });
  Object.assign(mockSession, { session: {}, restored: true, serverStateLoaded: true });
  mockNotice.shown = false;
});

const flush = () => React.act(async () => { for (let i = 0; i < 20; i += 1) await new Promise(resolve => setImmediate(resolve)); });
/** 等上一个弹层收完（useIntro 的 CLOSING_MS） */
const closed = () => React.act(async () => { await new Promise(resolve => setTimeout(resolve, 800)); });
const plain = text => text.replace(/\u00a0/g, ' ');
/** 用打包时一样的编译器编一遍（同 useStartLevel.test.js） */
const compile = (name, load) => {
  const filename = path.resolve(__dirname, `../../hooks/${name}.ts`);
  const source = fs.readFileSync(filename, 'utf8').replace(/.*eslint-disable.*\n/g, '');
  const { code } = babel.transformSync(source, {
    filename, babelrc: false, configFile: false, presets: ['babel-preset-expo'], plugins: [['babel-plugin-react-compiler', { target: '19' }]],
  });
  expect(code).toMatch(/compiler-runtime/);
  const lib = { exports: {} };
  new Function('module', 'exports', 'require', code)(lib, lib.exports, load);
  return lib.exports;
};
let mode = '编译前';
/** 打开一次 App：模块重来，本机存着的还在 */
const open = async () => {
  let Page;
  jest.isolateModules(() => {
    jest.doMock('react', () => React);
    for (const name of ['useHskLevel', 'useStartLevel', 'useIntro']) {
      if (mode === '编译后') jest.doMock(`@/hooks/${name}`, () => compile(name, require));
      else jest.dontMock(`@/hooks/${name}`);
    }
    Page = require('../../app/(tabs)/index').default;
  });
  const root = createRoot();
  const draw = async () => { await React.act(async () => { root.render(React.createElement(Page)); }); await flush(); };
  const all = type => root.container.queryAll(node => node.type === type);
  const read = node => (typeof node === 'string' ? node : (node.children ?? []).map(read).join(''));
  const act = async run => { await React.act(async () => { run(); }); await flush(); };
  const page = {
    draw,
    act,
    text: () => plain(all('Part').map(read).join('|')),
    /** 画板里的词；空着是 null */
    tiles: () => all('Tiles')[0]?.props.word ?? null,
    level: () => all('Levels')[0]?.props.value,
    options: () => all('Levels')[0]?.props.options.map(({ value }) => value),
    start: () => plain(all('Start')[0].props.title),
    waiting: () => all('Start')[0].props.loading,
    badge: () => all('Icon').some(({ props }) => props.name === 'done'),
    /** 开头说明：没开是 null；开着时问不问 */
    intro: () => { const { open: up, ask } = all('Intro')[0].props; return up ? (ask ? 'asks' : 'shows') : null; },
    how: () => act(() => all('NavButton')[0].props.onPress()),
    answer: level => act(() => all('Intro')[0].props.ask.onAnswer(level)),
    closeIntro: () => act(() => all('Intro')[0].props.onClose()),
    pick: level => act(() => all('Levels')[0].props.onChange(level)),
    press: () => act(() => all('Start')[0].props.onPress()),
    link: label => act(() => root.container.queryAll(node => node.props?.accessibilityLabel === label)[0].props.onClick()),
    quit: () => React.act(async () => root.unmount()),
  };
  await draw();
  return page;
};
const asked = () => mockDisk.get('learningSystem.onboardingSeen') === '1';

describe.each(['编译前', '编译后'])('%s', which => {
beforeEach(() => { mode = which; });

describe('第一次打开', () => {
  test('自动问会多少中文，先按一级存；没答就关掉的还是一级，画板摆「一二三」；下次打开不再问', async () => {
    const page = await open();
    expect([page.intro(), page.level(), mockServer.saves]).toEqual(['asks', 1, [1]]);
    await page.closeIntro();
    expect([page.intro(), asked(), page.level(), page.tiles()]).toEqual([null, true, 1, '一二三']);
    expect(page.text()).toMatch(/Learn HSK 1 words.*300 words · new HSK \(2025\).*Your first words/);
    await page.press();
    expect([mockGo.mock.calls, mockServer.saves]).toEqual([[['/word-learning-entrance']], [1]]);
    await page.quit();
    expect((await open()).intro()).toBe(null);
  });

  test.each([[1, '一二三'], [2, '一起'], [3, '礼物'], [4, '得']])('答第 %i 个：马上存，首页是这一级的第一个词', async (level, word) => {
    const page = await open();
    await page.answer(level);
    // 面板还开着，等他看完说明
    expect([page.intro(), mockServer.people[GUEST].level]).toEqual(['asks', level]);
    await page.closeIntro();
    expect([page.level(), page.tiles()]).toEqual([level, word]);
  });

  test('答到一半断网：面板不消失，照他答的显示；没存上的说一声，点开始时、下次打开时再存', async () => {
    const page = await open();
    mockServer.online = false;
    await page.answer(2);
    expect([page.intro(), mockServer.people[GUEST].level]).toEqual(['asks', 1]);
    await page.closeIntro();
    expect([page.level(), page.tiles()]).toEqual([2, '一起']);
    expect(page.text()).toMatch(/Couldn’t save your level/);
    await page.press();
    expect(mockGo).not.toHaveBeenCalled();
    await page.quit();
    mockServer.online = true;
    const again = await open();
    expect([again.intro(), again.level(), mockServer.people[GUEST].level]).toEqual([null, 2, 2]);
  });

  test('慢网：结果没回来时不弹、按一级显示、按钮转圈；回来了再弹', async () => {
    let arrive;
    mockServer.gate = new Promise(resolve => { arrive = resolve; });
    const page = await open();
    expect([page.intro(), page.level(), page.tiles(), page.waiting(), mockServer.saves]).toEqual([null, 1, null, true, []]);
    await page.act(arrive);
    expect([page.intro(), page.waiting(), mockServer.saves]).toEqual(['asks', false, [1]]);
  });

  test('慢网时自己点开说明、看完关掉：不算问过，认出是新来的再问', async () => {
    let arrive;
    mockServer.gate = new Promise(resolve => { arrive = resolve; });
    const page = await open();
    await page.how();
    expect(page.intro()).toBe('shows');
    await page.closeIntro();
    expect([page.intro(), asked()]).toEqual([null, false]);
    // 刚收起：等上一个收完再弹
    await page.act(arrive);
    expect([page.intro(), page.level()]).toEqual([null, 1]);
    await closed();
    expect(page.intro()).toBe('asks');
  });

  test('正看着自己点开的说明时才认出是新来的：不打断，关掉时接着问', async () => {
    let arrive;
    mockServer.gate = new Promise(resolve => { arrive = resolve; });
    const page = await open();
    await page.how();
    await page.act(arrive);
    expect(page.intro()).toBe('shows');
    await page.closeIntro();
    expect(page.intro()).toBe('asks');
    await page.closeIntro();
    expect([page.intro(), asked()]).toEqual([null, true]);
  });

  test('断网打开：按一级显示；点开始先重取，连不上停在首页说一声，连上了接着问', async () => {
    mockServer.online = false;
    Object.assign(mockSession, { serverStateLoaded: false });
    const page = await open();
    expect([page.intro(), page.level(), page.tiles(), page.start()]).toEqual([null, 1, '学生', 'Start']);
    expect(page.text()).not.toMatch(/Couldn’t connect/);
    await page.press();
    expect(page.text()).toMatch(/Couldn’t connect. Check your connection/);
    expect([mockGo.mock.calls, mockServer.saves, page.waiting()]).toEqual([[], [], false]);
    mockServer.online = true;
    Object.assign(mockSession, { serverStateLoaded: true });
    await page.press();
    expect([page.intro(), mockServer.people[GUEST].level]).toEqual(['asks', 1]);
    expect(page.text()).not.toMatch(/Couldn’t connect/);
  });

  test('学习位置没取到、统计取到了：不弹，点开始时存成一级再走', async () => {
    Object.assign(mockSession, { serverStateLoaded: false });
    const page = await open();
    expect([page.intro(), page.level(), mockServer.saves]).toEqual([null, 1, []]);
    await page.press();
    expect([mockServer.people[GUEST].level, mockGo.mock.calls]).toEqual([1, [['/word-learning-entrance']]]);
  });

  test('点了开始、等级还在存的时候才认出是新来的：正要走，不弹', async () => {
    Object.assign(mockSession, { serverStateLoaded: false });
    let saved;
    mockServer.saveGate = new Promise(resolve => { saved = resolve; });
    const page = await open();
    await page.press();
    Object.assign(mockSession, { serverStateLoaded: true });
    await page.draw();
    expect([page.waiting(), page.intro()]).toEqual([true, null]);
    await page.act(saved);
    expect(mockGo.mock.calls).toEqual([['/word-learning-entrance']]);
  });

  test('「登录没读出来」的提示层开着：先不弹，点了 OK 再弹', async () => {
    mockNotice.shown = true;
    const page = await open();
    expect(page.intro()).toBe(null);
    mockNotice.shown = false;
    await page.draw();
    expect(page.intro()).toBe('asks');
  });

  test('访客编号没存上本机：不弹，照样按一级', async () => {
    mockWho.saved = false;
    const page = await open();
    expect([page.intro(), page.level(), page.tiles(), mockServer.people[GUEST].level]).toEqual([null, 1, '一二三', 1]);
  });

  test('没有一、二级的旧后端：不问，只有三、四级，什么都不存', async () => {
    mockServer.words = { 3: 300, 4: 600 };
    const page = await open();
    expect([page.intro(), page.level(), page.options(), mockServer.saves]).toEqual([null, 4, [3, 4], []]);
  });

  test('在别的标签时才认出是新来的：不弹在别的页面上，回到首页再弹', async () => {
    Object.assign(mockSession, { serverStateLoaded: false });
    const page = await open();
    mockWho.focused = false;
    Object.assign(mockSession, { serverStateLoaded: true });
    await page.draw();
    expect(page.intro()).toBe(null);
    mockWho.focused = true;
    await page.draw();
    expect(page.intro()).toBe('asks');
  });

  test('换了等级、列表还没重取回来：画板空着，不放上一级的词', async () => {
    const page = await open();
    await page.closeIntro();
    let arrive;
    mockServer.gate = new Promise(resolve => { arrive = resolve; });
    await page.pick(3);
    expect([page.level(), page.tiles()]).toEqual([3, null]);
    await page.act(arrive);
    expect(page.tiles()).toBe('礼物');
  });
});

describe('学过词的人', () => {
  test('升级上来：不问，等级不动，什么都不存', async () => {
    mockServer.people[GUEST] = { level: null, studied: { 4: 12 }, due: [] };
    const page = await open();
    expect([page.intro(), mockServer.saves, page.start()]).toEqual([null, [], 'Learn a new word']);
    expect(page.text()).toMatch(/HSK 412 of 600 words/);
    await page.press();
    expect([mockServer.saves, mockGo.mock.calls]).toEqual([[], [['/word-learning-entrance']]]);
  });

  test('断网打开、只有本机的学习位置：也认得出来，不问', async () => {
    mockServer.online = false;
    Object.assign(mockSession, { session: { wordId: 5, word: '顺利', module: 'word' }, serverStateLoaded: false });
    const page = await open();
    expect([page.intro(), page.level(), mockServer.saves]).toEqual([null, undefined, []]);
    expect(page.text()).not.toMatch(/Learn HSK/);
  });

  test('弹出以后才发现学过词（别的设备上的位置晚到）：收起，不算问过', async () => {
    const page = await open();
    expect(page.intro()).toBe('asks');
    mockSession.session = { wordId: 5, word: '顺利', module: 'word' };
    await page.draw();
    expect([page.intro(), asked()]).toEqual([null, false]);
  });

  test('只有到期列表认得出来的人：重取失败也不变回新人页', async () => {
    mockServer.people[GUEST] = { level: 3, studied: {}, due: ['顺利'] };
    const page = await open();
    expect(page.start()).toBe('Review 1 word');
    mockServer.online = false;
    await page.act(() => undefined);
    mockWho.focused = false;
    await page.draw();
    mockWho.focused = true;
    await page.draw();
    expect(page.text()).toMatch(/Welcome back/);
    expect(page.intro()).toBe(null);
  });
});

describe('登录、换账号', () => {
  const become = async (page, id) => { mockWho.id = id; await page.draw(); };

  test('没选过等级、没学过的账号：先不存，关掉说明才存成一级；答了照答的', async () => {
    mockWho.id = 'u1';
    const page = await open();
    expect([page.intro(), page.level(), mockServer.saves]).toEqual(['asks', 1, []]);
    await page.closeIntro();
    expect(mockServer.people.u1.level).toBe(1);
  });

  test('访客答了二级再登录没选过等级的账号：不再问，照二级；登录学过词的账号：什么都不改', async () => {
    const page = await open();
    await page.answer(2);
    await page.closeIntro();
    mockServer.people.old = { level: null, studied: { 4: 30 }, due: [] };
    await become(page, 'old');
    expect([page.intro(), mockServer.people.old.level]).toEqual([null, null]);
    expect(page.text()).toMatch(/HSK 430 of 600 words/);
    await become(page, 'u1');
    expect([page.intro(), page.level(), page.tiles(), mockServer.people.u1.level]).toEqual([null, 2, '一起', 2]);
  });

  test('弹着的时候登录失效、退回访客：收起来不算问过，再问访客', async () => {
    mockWho.id = 'u1';
    const page = await open();
    expect(page.intro()).toBe('asks');
    let arrive;
    mockServer.gate = new Promise(resolve => { arrive = resolve; });
    await become(page, GUEST);
    expect([page.intro(), asked()]).toEqual([null, false]);
    await page.act(arrive);
    await closed();
    expect([page.intro(), page.level()]).toEqual(['asks', 1]);
  });

  test('有到期词的账号退出登录：新来的访客不因为上一个人的到期词被当成学过的', async () => {
    mockWho.id = 'u1';
    mockServer.people.u1 = { level: 3, studied: {}, due: ['顺利'] };
    const page = await open();
    expect(page.start()).toBe('Review 1 word');
    await become(page, 'guest_b');
    await closed();
    expect([page.intro(), page.start(), mockServer.people.guest_b.level]).toEqual(['asks', 'Start my first word', 1]);
  });

  test('注册后访客编号换新、又退出登录：新的访客照以前选的，不变回四级，也不再问', async () => {
    const page = await open();
    await page.answer(1);
    await page.closeIntro();
    mockServer.people.u1 = { level: 1, studied: { 1: 3 }, due: [] };
    await become(page, 'u1');
    await become(page, 'guest_b');
    expect([page.intro(), page.level(), page.tiles(), mockServer.people.guest_b.level]).toEqual([null, 1, '一二三', 1]);
  });
});

describe('学完一级', () => {
  const FINISHED = { level: 1, words: 300, next: 2 };
  beforeEach(() => { mockServer.people[GUEST] = { level: 1, studied: { 1: 300 }, due: [], finished: FINISHED }; });

  test('徽章、一句话、画板摆二级的第一个词，按钮去二级：存上再走', async () => {
    const page = await open();
    expect([page.badge(), page.start(), page.tiles()]).toEqual([true, 'Start HSK 2', '一起']);
    expect(page.text()).toMatch(/You’ve learned all 300 HSK 1 words.*First word in HSK 2/);
    await page.press();
    expect([mockServer.people[GUEST].level, mockGo.mock.calls]).toEqual([2, [['/word-learning-entrance']]]);
  });

  test('等级还在存的时候：标题、徽章、画板不变，不闪一下别的', async () => {
    const page = await open();
    const before = [page.badge(), page.tiles(), page.start(), page.text().split('|')[1].split('.')[0]];
    let saved;
    mockServer.saveGate = new Promise(resolve => { saved = resolve; });
    await page.press();
    expect([page.waiting(), page.badge(), page.tiles(), page.start(), page.text().split('|')[1].split('.')[0]]).toEqual([true, ...before]);
    await page.act(saved);
    expect(mockGo.mock.calls).toEqual([['/word-learning-entrance']]);
  });

  test('没存上：停在首页说一声，还是学完一级的样子，可以再点', async () => {
    const page = await open();
    mockServer.canSave = false;
    await page.press();
    expect([page.start(), page.badge(), mockGo.mock.calls]).toEqual(['Start HSK 2', true, []]);
    expect(page.text()).toMatch(/Couldn’t save your level/);
    mockServer.canSave = true;
    await page.press();
    expect([mockServer.people[GUEST].level, mockGo.mock.calls]).toEqual([2, [['/word-learning-entrance']]]);
  });

  test('还有到期的：主按钮先复习，句子里可以直接去二级', async () => {
    mockServer.people[GUEST].due = ['一', '二'];
    const page = await open();
    expect([page.badge(), page.start(), page.tiles()]).toEqual([false, 'Review 2 words', '一']);
    expect(page.text()).toMatch(/You’ve learned all 300 HSK 1 words\..*Review these first, or start HSK 2\./);
    await page.link('Start HSK 2');
    expect([mockServer.people[GUEST].level, mockGo.mock.calls]).toEqual([2, [['/word-learning-entrance']]]);
  });
});
});
