// 看板、自评、今日复习照一、二级改的地方（同网页）：学完一级接着去下一级、没存上的提示放哪、有字页才说从字开始、今天没有到期的怎么说。
// 打包时走 React Compiler，会把渲染时算的结果缓存住：编译前、编译后各跑一遍
/* global jest, describe, test, expect, beforeEach, afterEach, __dirname */
const mockElement = name => function Mock({ children, ref, ...props }) { return require('react').createElement(name, props, children); };
jest.mock('react-native-reanimated', () => ({ __esModule: true, default: { View: 'View' } }));
jest.mock('@react-native-async-storage/async-storage', () => ({ __esModule: true, default: {} }));
jest.mock('expo-crypto', () => ({}));
jest.mock('@/components/Icon', () => ({ __esModule: true, default: mockElement('Icon') }));
jest.mock('@/components/Calendar', () => ({ __esModule: true, default: mockElement('Calendar'), CalendarLegend: () => null, weeksTo: () => 1 }));
jest.mock('@/components/TabPage', () => ({ __esModule: true, default: ({ children }) => children }));
jest.mock('@/components/WordTiles', () => ({ __esModule: true, default: mockElement('Tiles') }));
jest.mock('@/components/OptionTile', () => ({ __esModule: true, default: mockElement('Option') }));
jest.mock('@/components/Screen', () => ({ __esModule: true, default: ({ children, nav, footer }) => require('react').createElement('Page', null, nav, children, require('react').createElement('Footer', null, footer)) }));
jest.mock('@/hooks/useTimeTracking', () => ({ useComprehensiveTracking: () => ({ trackEvent: () => undefined, updateConfig: () => undefined, endSession: async () => undefined }) }));
jest.mock('@/hooks/useTapSettle', () => ({ useCarriedTapGuard: () => run => run }));
jest.mock('@/hooks/useReaderFocus', () => ({ useReaderFocus: () => ({ current: null }) }));
jest.mock('@/hooks/useForegroundRefresh', () => ({ useForegroundRefresh: () => 0 }));
jest.mock('@/hooks/useRoundProgress', () => ({ useRoundProgress: () => ({ openRound: null, reviewed: mockState.reviewed, stillDue: ids => ids.filter(id => !mockState.reviewed.includes(id)) }), questionsLeftText: () => '' }));
jest.mock('@/lib/storage', () => ({ getLocal: async () => null, getLocalWithRetry: async () => null, setLocal: async () => true, setLocalWithRetry: async () => true }));
jest.mock('@/lib/expiredPrompt', () => ({ addBackListener: () => ({ remove: () => undefined }) }));
jest.mock('@/lib/authHeaders', () => ({ getActiveAuthUserId: () => 'u1', isAuthTransitioning: () => false }));
jest.mock('@/context/LearningContext', () => ({ useLearningContext: () => ({ userId: 'u1' }) }));
jest.mock('@/context/LearningSessionContext', () => ({
  todayReviewKey: () => 'today', useNotStudyingPage: () => undefined, useNoteUserActivity: () => () => undefined,
  useLearningSession: () => ({ session: {}, hydrated: true, updateSession: update => { mockState.updates.push(update); } }),
}));
const mockReplace = jest.fn();
jest.mock('expo-router', () => ({ router: { replace: (...args) => mockReplace(...args) }, useFocusEffect: run => require('react').useEffect(run, [run]), useLocalSearchParams: () => ({}) }));
const mockState = { updates: [], reviewed: [], canSave: true, saves: [], dashboard: null, recommendations: [], asked: 0, due: null, words: {}, hold: null };
jest.mock('@/lib/apiClient', () => ({
  saveHskLevel: async (_user, level) => {
    mockState.saves.push(level);
    await mockState.hold;
    if (!mockState.canSave) throw new Error('offline');
  },
  fetchWord: async id => {
    if (!mockState.words[id]) throw new Error('offline');
    return mockState.words[id];
  },
}));
jest.mock('@/lib/authClient', () => ({
  sendRecommendationFeedback: () => undefined,
  authenticatedFetch: async url => {
    const data = url.includes('/dashboard') ? { data: mockState.dashboard }
      : url.includes('/recommendation/') ? { data: mockState.recommendations[Math.min(mockState.asked++, mockState.recommendations.length - 1)] }
        : url.includes('/due') ? mockState.due : { data: [] };
    return { ok: true, json: async () => ({ success: true, ...data }) };
  },
}));

const fs = require('node:fs');
const path = require('node:path');
const babel = require('@babel/core');
const React = require('react');
const { createRoot } = require('test-renderer');

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
beforeEach(() => {
  mockReplace.mockClear();
  Object.assign(mockState, { updates: [], reviewed: [], canSave: true, saves: [], dashboard: null, recommendations: [], asked: 0, due: { data: [], calendar: { studied: [], upcoming: [] } }, words: {}, hold: null });
});

// 页面里有等着的定时器：测完都卸掉
const roots = [];
afterEach(() => React.act(async () => { roots.splice(0).forEach(root => root.unmount()); }));

const PAGES = { dashboard: '../../app/(tabs)/learning-dashboard', entrance: '../../app/word-learning-entrance', review: '../../app/(tabs)/today-review' };
const compile = name => {
  const filename = path.resolve(__dirname, `${PAGES[name]}.tsx`);
  // 带 eslint-disable 的函数编译器会跳过：去掉那行，才真的缓存
  const source = fs.readFileSync(filename, 'utf8').replace(/.*eslint-disable.*\n/g, '');
  const { code } = babel.transformSync(source, {
    filename, babelrc: false, configFile: false, presets: ['babel-preset-expo'], plugins: [['babel-plugin-react-compiler', { target: '19' }]],
  });
  expect(code).toMatch(/compiler-runtime/);
  const lib = { exports: {} };
  new Function('module', 'exports', 'require', code)(lib, lib.exports, require);
  return lib.exports.default;
};
const textOf = node => (typeof node === 'string' ? node : typeof node?.text === 'string' ? node.text : (node?.children ?? []).map(textOf).join(''));
const plain = text => (text ?? '').replace(/\u00a0/g, ' ').replace(/\u2060/g, '');

const overview = more => ({ overallProgress: { totalWords: 1397, hskLevel: 1, levels: { 1: { words: 300, studied: 300 } }, studiedWords: 300, masteredWords: 0, averageMastery: 0, ...more }, todayStats: {}, dueReviews: 0, dueWordIds: [], accuracyByType: [{ questionType: 'fill_word', accuracy: 0.5, totalAttempts: 2 }] });
const FINISHED = { level: 1, words: 300, next: 2 };
const DONE = { type: 'all_caught_up', word_id: null, reason: '', recommended_module: null, next_review_at: null, finishedLevel: FINISHED };
const REVIEW = { type: 'scheduled_review', word_id: 5, word: '茶', reason: '', recommended_module: 'word' };
const chars = (hanzi, more = () => ({})) => Array.from(hanzi, character => ({ character, pinyin: '', definition: '', audio: '', ...more(character) }));

describe.each([['编译前', name => require(PAGES[name]).default], ['编译后', compile]])('%s', (_name, load) => {
  const open = async name => {
    const root = createRoot();
    roots.push(root);
    const settle = run => React.act(async () => {
      await run?.();
      for (let i = 0; i < 30; i += 1) await new Promise(resolve => setImmediate(resolve));
    });
    const Page = load(name);
    await settle(() => root.render(React.createElement(Page)));
    const box = root.container;
    const button = label => box.queryAll(node => plain(node.props.accessibilityLabel) === label && node.props.accessibilityRole === 'button')[0];
    return {
      box, button, text: () => plain(textOf(box)), settle, close: () => settle(() => root.unmount()),
      footer: () => box.queryAll(node => node.type === 'Footer')[0].queryAll(node => node.props.accessibilityRole === 'button').map(node => plain(node.props.accessibilityLabel)),
      press: (label, times = 1) => settle(() => { const { onClick } = button(label).props; for (let i = 0; i < times; i += 1) onClick({ stopPropagation: () => undefined, nativeEvent: {} }); }),
    };
  };

  describe('看板', () => {
    test('学完一级：说学完了几个，直接去下一级；连点只存一次、只跳一次', async () => {
      Object.assign(mockState, { dashboard: overview({ finishedLevel: FINISHED }), recommendations: [DONE] });
      const page = await open('dashboard');
      expect(page.text()).toMatch(/You’ve learned all 300 HSK 1 words.*They’ll come back in your reviews\./);
      expect([page.button('Learn a new word'), page.text().includes('all caught up')]).toEqual([undefined, false]);
      await page.press('Start HSK 2', 2);
      expect([mockState.saves, mockReplace.mock.calls]).toEqual([[2], [['/word-learning-entrance']]]);
    });

    test('没存上：不跳，提示紧跟着按下的按钮', async () => {
      Object.assign(mockState, { dashboard: overview({ finishedLevel: FINISHED }), recommendations: [DONE], canSave: false });
      const page = await open('dashboard');
      await page.press('Start HSK 2');
      expect(mockReplace).not.toHaveBeenCalled();
      expect(page.text()).toMatch(/Start HSK 2Couldn’t save your level\. Check your connection and try again\..*Today’s review/);
      // 上面推荐的是复习：按钮在列表里，提示也在列表下面
      Object.assign(mockState, { asked: 0, recommendations: [REVIEW] });
      const other = await open('dashboard');
      expect(other.text()).not.toMatch(/You’ve learned all/);
      await other.press('Start HSK 2');
      expect(other.text()).toMatch(/Today’s review.*Start HSK 2Couldn’t save your level/);
    });

    test('存着的时候离开了这页：不再带过去', async () => {
      let release;
      Object.assign(mockState, { dashboard: overview({ finishedLevel: FINISHED }), recommendations: [DONE], hold: new Promise(resolve => { release = resolve; }) });
      const page = await open('dashboard');
      await page.press('Start HSK 2');
      await page.close();
      await page.settle(release);
      expect([mockState.saves, mockReplace.mock.calls]).toEqual([[2], []]);
    });

    test.each([[1, 'Characters', 'HSK 1 words studied'], [2, 'Characters', 'HSK 2 words studied'], [3, 'Writing', 'HSK 3 words studied'], [4, 'Writing', 'HSK 4 words studied'], [undefined, 'Writing', 'Words studied']])('%s 级：字形题叫 %s，总览写 %s', async (hskLevel, label, title) => {
      Object.assign(mockState, { dashboard: overview({ hskLevel, levels: hskLevel && { [hskLevel]: { words: 300, studied: 12 } }, studiedWords: 12 }), recommendations: [REVIEW] });
      const { box, text } = await open('dashboard');
      expect(text()).toContain(`${label}50%`);
      const [of] = box.queryAll(node => (node.props.accessibilityLabel ?? '').startsWith(title));
      expect(of.props.accessibilityLabel).toBe(`${title}: 12 of ${hskLevel ? 300 : 1397}`);
      expect(text()).not.toMatch(/undefined|outside HSK/);
    });
  });

  describe('自评', () => {
    const NOTES = () => ({ note: '…' });
    test.each([
      ['一、二级的单字词', '请', chars('请', NOTES), 'You’ll start with the character.', '/character-learning'],
      ['三、四级的单字词', '得', chars('得'), 'You’ll start with the word itself.', '/word-learning'],
      ['多字词', '你好', chars('你好', NOTES), 'You’ll start with the characters.', '/character-learning'],
      ['字全学过的词', '你好', chars('你好', () => ({ note: '…', known: true })), 'You’ll start with the word itself.', '/word-learning'],
      ['单字词，词没取到', '请', null, 'You’ll start with the word itself.', '/word-learning'],
      ['多字词，词没取到', '你好', null, 'You’ll start with the characters.', '/character-learning'],
    ])('%s：从哪一步开始，说的和去的一样', async (_case, word, characters, note, path_) => {
      Object.assign(mockState, { recommendations: [{ type: 'new_learning', word_id: 7, word }], words: characters ? { 7: { characters, collocations: [{}] } } : {} });
      const page = await open('entrance');
      expect(page.text()).toContain('This decides where you start.');
      await page.settle(() => page.box.queryAll(node => node.type === 'Option')[0].props.onPress());
      expect(page.text()).toContain(note);
      await page.press('Continue');
      expect(mockReplace.mock.calls).toEqual([[path_]]);
      expect(mockState.updates[0]).toMatchObject({ module: path_ === '/word-learning' ? 'word' : 'character', vksLevel: 'A' });
    });

    test('多字词的数据还没到：先不说从哪开始', async () => {
      let release;
      const words = { get 7() { return new Promise(resolve => { release = () => resolve({ characters: chars('你好', () => ({ known: true })), collocations: [] }); }); } };
      Object.assign(mockState, { recommendations: [{ type: 'new_learning', word_id: 7, word: '你好' }], words });
      const page = await open('entrance');
      await page.settle(() => page.box.queryAll(node => node.type === 'Option')[0].props.onPress());
      expect(page.text()).toContain('This decides where you start.');
      await page.settle(release);
      expect(page.text()).toContain('You’ll start with the word itself.');
    });

    test.each([['会', 'can', 'Not “can”A different word'], ['生活', null, null], ['生活', undefined, null]])('「%s」：写法、读音和学过的另一个词一样的，说清问的不是它', async (word, notMeaning, note) => {
      Object.assign(mockState, { recommendations: [{ type: 'new_learning', word_id: 7, word }], words: { 7: { characters: chars(word), collocations: [], notMeaning } } });
      const page = await open('entrance');
      if (note) expect(plain(page.text())).toContain(note);
      else expect(page.text()).not.toMatch(/Not “|A different word/);
    });

    test('学完一级：存好等级就在这一页问下一级的第一个词；没存上写在按钮上面', async () => {
      Object.assign(mockState, { recommendations: [DONE, { type: 'new_learning', word_id: 7, word: '苹果' }], canSave: false });
      const page = await open('entrance');
      expect(page.text()).toMatch(/You’ve learned all 300 HSK 1 wordsHSK 2 is next\./);
      expect(page.footer()).toEqual(['Start HSK 2', 'See my progress']);
      await page.press('Start HSK 2');
      expect(page.text()).toMatch(/Couldn’t save your level\. Check your connection and try again\.Start HSK 2/);
      mockState.canSave = true;
      await page.press('Start HSK 2', 2);
      expect([mockState.saves, mockState.asked, mockReplace.mock.calls]).toEqual([[2, 2], 2, []]);
      expect(page.box.queryAll(node => node.type === 'Tiles')[0].props.word).toBe('苹果');
    });

    test('学完一级、还有到期的：先复习，下面可以直接去下一级', async () => {
      Object.assign(mockState, { recommendations: [DONE], due: { data: [{ word_id: 5, word: '茶' }], calendar: { studied: [], upcoming: [] } } });
      const page = await open('entrance');
      expect(page.text()).toMatch(/You’ve learned all 300 HSK 1 words1 word is due for review today\./);
      expect(page.footer()).toEqual(['Review 1 word', 'Start HSK 2']);
    });

    test('学完一级、没有下次复习：图标居中，两行的标题也居中；三、四级的照旧', async () => {
      const centered = page => page.box.queryAll(node => node.props.accessibilityRole === 'header').map(node => [node.props.style].flat(Infinity).some(style => style?.textAlign === 'center'));
      Object.assign(mockState, { recommendations: [DONE] });
      expect(centered(await open('entrance'))).toEqual([true]);
      Object.assign(mockState, { asked: 0, recommendations: [{ ...DONE, finishedLevel: undefined }] });
      expect(centered(await open('entrance'))).toEqual([false]);
    });

    test.each([['一', 'You’re partway\nthrough \u2009一\u2009'], ['一下', 'You’re partway through 一下']])('学到一半的「%s」：标题不在垫着底的「一」前面断开', async (word, title) => {
      mockState.recommendations = [{ type: 'new_learning', word_id: 7, word, unfinished: { wordId: 7, word, module: 'word' } }];
      const page = await open('entrance');
      expect(plain(textOf(page.box.queryAll(node => node.props.accessibilityRole === 'header')[0]))).toBe(title);
    });

    test('三、四级学完了照旧', async () => {
      Object.assign(mockState, { recommendations: [{ ...DONE, finishedLevel: undefined }] });
      const page = await open('entrance');
      expect(page.text()).toMatch(/You’re all caught upThere are no new words to learn right now\./);
      expect(page.footer()).toEqual(['See my progress']);
    });
  });

  describe('今日复习', () => {
    const at = minutes => new Date(Date.now() + minutes * 60_000).toISOString().slice(0, 19).replace('T', ' ');
    const day = 24 * 60;
    test.each([
      ['学过词、今天没有到期的', at(3 * day), [], /No reviews due todayWords you learn come back here\.\nYour next review is on /],
      ['还没学过词', null, [], /Nothing to review yetWords you learn come back here for review/],
      ['时间刚到、列表还没重取', at(-1), [], /Nothing to review yetWords you learn come back here for review/],
      ['今天复习过，时间刚到', at(-1), [5], /Reviews done for todayCome back tomorrow, or learn a new word now\./],
    ])('%s', async (_case, nextReviewAt, reviewed, expected) => {
      Object.assign(mockState, { reviewed, due: { data: [], nextReviewAt, calendar: { studied: [], upcoming: [] } } });
      const page = await open('review');
      expect(page.text()).toMatch(expected);
      expect(page.text()).not.toMatch(/is now/);
    });

    test('词表里单独的「一」垫一块底，读屏器念的不变；别的词照旧', async () => {
      mockState.due = { data: [{ word_id: 5, word: '一' }, { word_id: 6, word: '一下' }], calendar: { studied: [], upcoming: [] } };
      const page = await open('review');
      const padded = word => page.button(`Review ${word}`).queryAll(node => [node.props.style].flat(Infinity).some(style => style?.backgroundColor === 'rgba(14, 20, 51, 0.1)')).length > 0;
      expect([padded('一'), padded('一下')]).toEqual([true, false]);
    });
  });
});
