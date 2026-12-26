// 学习四页有没有字页（skipsCharacterPage）：没有讲解的单字词、字全学过的词转去词页，步骤条少一格；一、二级的单字词留在字页（同网页）
/* global jest, test, expect, beforeEach */
const mockElement = name => function Mock({ children, ref, ...props }) { return require('react').createElement(name, props, children); };
jest.mock('@/components/LearningScreen', () => ({ __esModule: true, default: mockElement('Learning') }));
jest.mock('@/components/WordBlocks', () => ({ CharacterCards: mockElement('Cards'), WordHero: mockElement('Hero'), DefinitionBlock: mockElement('Definition'), WordBuilds: mockElement('Builds'), CharacterBreakdown: mockElement('Breakdown'), CollocationList: mockElement('Phrases'), ExampleList: mockElement('Examples') }));
jest.mock('@/components/HowToWrite', () => ({ __esModule: true, default: mockElement('HowToWrite') }));
jest.mock('@/components/WordNote', () => ({ __esModule: true, default: () => null }));
const mockReplace = jest.fn();
jest.mock('expo-router', () => ({ router: { replace: (...args) => mockReplace(...args) }, useRouter: () => ({}), usePathname: () => '/' }));
jest.mock('@/hooks/useTimeTracking', () => ({ useComprehensiveTracking: () => ({ trackEvent: () => undefined }) }));
jest.mock('@/context/LearningContext', () => ({ useLearningContext: () => ({ userId: 'g' }) }));
const mockState = { word: null, updates: [], studying: [] };
jest.mock('@/context/LearningSessionContext', () => ({
  useFollowingAway: () => false, useStudyingMark: id => { mockState.studying.push(id); },
  useLearningSession: () => ({ session: { wordId: 1, entryModule: 'character' }, hydrated: true, restored: true, serverStateLoaded: true, updateSession: update => { mockState.updates.push(update); }, noteUserActivity: () => undefined }),
}));
jest.mock('@/hooks/useWordData', () => ({ useWordData: () => ({ word: mockState.word, loading: false, error: null, refresh: () => undefined }) }));

const React = require('react');
const { createRoot } = require('test-renderer');
const Character = require('../../app/character-learning').default;
const Word = require('../../app/word-learning').default;
const Collocation = require('../../app/collocation-learning').default;
const Sentence = require('../../app/sentence-learning').default;

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
beforeEach(() => {
  mockReplace.mockClear();
  Object.assign(mockState, { updates: [], studying: [] });
});
const NOTES = { note: '…' };
const word = (hanzi, more = {}, known = '') => ({
  id: 1, hanzi, pinyin: '', definition: '', collocations: [{}], examples: [{}],
  characters: Array.from(hanzi, character => ({ character, pinyin: '', definition: '', audio: '', ...more, ...(known.includes(character) ? { known: true } : {}) })),
});
const open = async (Page, current) => {
  mockState.word = current;
  const root = createRoot();
  await React.act(async () => { root.render(React.createElement(Page)); });
  const [screen] = root.container.children;
  return { screen: screen.props, has: name => root.container.queryAll(node => node.type === name).length > 0 };
};

test.each([
  ['三、四级的单字词', word('得')],
  ['字全学过的词', word('你好', NOTES, '你好')],
])('%s：字页转去词页，不登记、不记字页；词页把这一轮的入口改成词页', async (_name, current) => {
  const page = await open(Character, current);
  expect([page.screen.status, mockReplace.mock.calls, mockState.updates, mockState.studying]).toEqual(['loading', [['/word-learning']], [], [null]]);
  expect((await open(Word, current)).screen.skipCharacter).toBe(true);
  expect(mockState.updates[0]).toEqual({ module: 'word', entryModule: 'word' });
});

test.each([
  ['一、二级的单字词', word('请', NOTES), 'The character 请'],
  ['还有没学过的字', word('你好', NOTES, '你'), 'Characters in 你好'],
  ['三、四级的多字词', word('顺利'), 'Characters in 顺利'],
])('%s：留在字页', async (_name, current, title) => {
  const page = await open(Character, current);
  expect([page.screen.status, page.screen.title, page.has('Cards'), mockReplace.mock.calls]).toEqual(['ready', title, true, []]);
  for (const Page of [Word, Collocation, Sentence]) expect((await open(Page, current)).screen.skipCharacter).toBe(false);
});

test('怎么写：只给没有字页的单字词；单字词下面是带出的词，多字词是逐字小块', async () => {
  const shown = async current => {
    const page = await open(Word, current);
    return ['HowToWrite', 'Builds', 'Breakdown'].filter(page.has);
  };
  expect(await shown(word('得'))).toEqual(['HowToWrite', 'Builds']);
  expect(await shown(word('请', NOTES))).toEqual(['Builds']);
  // 「水」在「水果」里学过：没有字页，在词页看怎么写（同网页）
  expect(await shown(word('水', NOTES, '水'))).toEqual(['HowToWrite', 'Builds']);
  expect(await shown(word('你好', NOTES))).toEqual(['Breakdown']);
});
