// 设置页的等级：四个都在，下面写词数和出自哪版词表；还不知道是哪一级时都不选中、说明空着
/* global jest, test, expect */
jest.mock('@react-native-async-storage/async-storage', () => ({ __esModule: true, default: { getItem: async () => null, setItem: async () => undefined } }));
jest.mock('expo-secure-store', () => ({}));
jest.mock('expo-crypto', () => ({}));
jest.mock('expo-router', () => ({ router: {}, useSegments: () => ['(tabs)', 'settings'], useFocusEffect: () => undefined }));
jest.mock('@/lib/authClient', () => ({}));
jest.mock('@/lib/apiClient', () => ({}));
jest.mock('@/lib/authHeaders', () => ({}));
const mockHsk = {};
jest.mock('@/hooks/useHskLevel', () => ({ ...jest.requireActual('@/hooks/useHskLevel'), useHskLevel: () => mockHsk }));
jest.mock('@/context/LearningContext', () => ({ useLearningContext: () => ({ userId: 'u1' }) }));
jest.mock('@/context/LearningSessionContext', () => ({ useNotStudyingPage: () => undefined, useNoteUserActivity: () => () => undefined }));
const mockElement = name => function Mock({ children, ref, ...props }) { return require('react').createElement(name, props, children); };
jest.mock('@/components/Screen', () => ({ __esModule: true, default: mockElement('Screen') }));
jest.mock('@/components/Segmented', () => ({ __esModule: true, default: mockElement('Levels') }));
jest.mock('@/components/HowItWorks', () => ({ __esModule: true, default: mockElement('Intro') }));
jest.mock('@/components/Form', () => ({ FormSwitch: () => null }));
jest.mock('@/components/ListRow', () => ({ __esModule: true, default: mockElement('Row'), ListCard: mockElement('Card') }));
jest.mock('@/components/Icon', () => ({ __esModule: true, default: () => null }));

const React = require('react');
const { createRoot } = require('test-renderer');
const Settings = require('../../app/(tabs)/settings').default;

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const LEVELS = { 1: { words: 300 }, 2: { words: 197 }, 3: { words: 300 }, 4: { words: 600 } };
const open = hsk => {
  Object.assign(mockHsk, { level: 4, levelKnown: true, levelState: { failed: false }, pickLevel: () => undefined, overview: { overallProgress: { levels: LEVELS } }, overviewFailed: false }, hsk);
  const root = createRoot();
  React.act(() => root.render(<Settings />));
  const read = node => (typeof node === 'string' ? node : (node.children ?? []).map(read).join(''));
  const [levels] = root.container.queryAll(node => node.type === 'Levels');
  const [intro] = root.container.queryAll(node => node.type === 'Intro');
  return { levels: levels.props, intro: intro.props, text: read(root.container).replace(/\u00a0/g, ' ') };
};

test.each([[1, '300 words · new HSK (2025)'], [2, '197 words · new HSK (2025)'], [3, '300 words · old HSK (2012)'], [4, '600 words · old HSK (2012)']])('学 %i 级', (level, note) => {
  const page = open({ level });
  expect([page.levels.value, page.levels.options.map(({ value }) => value)]).toEqual([level, [1, 2, 3, 4]]);
  expect(page.text).toContain(note);
});

test('还没取到：都不选中，不说是哪一级；取不到说一声；没存上说一声', () => {
  const waiting = open({ levelKnown: false, overview: null });
  expect([waiting.levels.value, /HSK \(/.test(waiting.text)]).toEqual([null, false]);
  const failed = open({ levelKnown: false, overview: null, overviewFailed: true });
  expect([failed.levels.value, failed.text.includes('Couldn’t load your level.')]).toEqual([null, true]);
  expect(open({ levelState: { failed: true } }).text).toContain('Couldn’t save your level.');
});

test('旧后端只放三、四级；从这里打开的说明不问会多少中文', () => {
  const page = open({ level: 3, overview: { overallProgress: { levels: { 3: { words: 300 }, 4: { words: 600 } } } } });
  expect([page.levels.options.map(({ value }) => value), page.intro.ask]).toEqual([[3, 4], undefined]);
});
