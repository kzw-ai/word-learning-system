// 一、二级的汉字页、词页（同网页）：哪些字放、收、怎么写，照片没有时整块不显示。画法、宽度见 partsLayout.test.ts。
// 打包时走 React Compiler，会把渲染时算的结果缓存住：汉字页的几条用编译前、编译后的组件各跑一遍
/* global jest, describe, test, expect, beforeEach, __dirname */
const mockElement = name => function Mock({ children, ref, ...props }) { return require('react').createElement(name, props, children); };
const mockStroke = {};
// 放不下时怎么收短另有测试：这里只看给了几行
jest.mock('@/components/exercise/Gloss', () => ({ Gloss: ({ before, text, lines }) => require('react').createElement('Text', { lines }, before, text) }));
jest.mock('@/components/StrokeOrderAnimation', () => ({ __esModule: true, default: props => { mockStroke[props.character] = props; return require('react').createElement('Stroke', { character: props.character }); } }));
jest.mock('@/components/AudioPlayer', () => ({ __esModule: true, default: mockElement('Audio') }));
jest.mock('@/components/Icon', () => ({ __esModule: true, default: mockElement('Icon') }));
jest.mock('@/components/RubySentence', () => ({ __esModule: true, default: () => null }));
jest.mock('react-native-svg', () => ({ __esModule: true, default: mockElement('Svg'), G: mockElement('G'), Path: mockElement('Path'), Line: () => null }));
jest.mock('expo-image', () => ({ Image: mockElement('Photo') }));
jest.mock('expo-router', () => ({}));
jest.mock('@react-native-async-storage/async-storage', () => ({ __esModule: true, default: { getItem: async () => null } }));
const mockStrokes = { fail: false };
jest.mock('@/lib/strokeData', () => ({ loadCharacterData: async () => { if (mockStrokes.fail) throw new Error('offline'); return { strokes: ['p0', 'p1', 'p2'], medians: [] }; } }));
const mockActivity = jest.fn();
jest.mock('@/context/LearningSessionContext', () => ({ useNoteUserActivity: () => mockActivity }));
const mockFocus = jest.fn();
jest.mock('@/hooks/useReaderFocus', () => ({ focusReader: find => { mockFocus(find); return () => undefined; } }));
const mockWindow = { width: 390, height: 844, scale: 3, fontScale: 1 };
jest.mock('react-native/Libraries/Utilities/useWindowDimensions', () => ({ __esModule: true, default: () => mockWindow }));

const fs = require('node:fs');
const path = require('node:path');
const babel = require('@babel/core');
const React = require('react');
const { createRoot } = require('test-renderer');
const { StyleSheet } = require('react-native');
const Blocks = require('../WordBlocks');
const CharacterParts = require('../CharacterParts').default;
const WordNote = require('../WordNote').default;
const WordReminder = require('../WordReminder').default;
const { withZh } = require('../Zh');
const Text = require('../Text').default;

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
beforeEach(() => {
  Object.keys(mockStroke).forEach(key => delete mockStroke[key]);
  mockStrokes.fail = false;
  Object.assign(mockWindow, { width: 390, height: 844, fontScale: 1 });
  mockActivity.mockClear();
  mockFocus.mockClear();
});

const compiled = () => {
  const filename = path.resolve(__dirname, '../WordBlocks.tsx');
  const { code } = babel.transformSync(fs.readFileSync(filename, 'utf8'), {
    filename, babelrc: false, configFile: false, presets: ['babel-preset-expo'],
    plugins: [['babel-plugin-react-compiler', { target: '19' }]],
  });
  expect(code).toMatch(/compiler-runtime/);
  const lib = { exports: {} };
  new Function('module', 'exports', 'require', code)(lib, lib.exports, require);
  return lib.exports;
};

const textOf = node => (typeof node === 'string' ? node : typeof node?.text === 'string' ? node.text : (node?.children ?? []).map(textOf).join(''));
const plain = text => text.replace(/\u00a0/g, ' ');
const draw = async element => {
  const root = createRoot();
  await React.act(async () => { root.render(element); });
  const box = root.container;
  return {
    box,
    text: () => plain(textOf(box)),
    all: type => box.queryAll(node => node.type === type),
    labelled: label => box.queryAll(node => plain(node.props.accessibilityLabel ?? '') === label)[0],
    act: async run => { await React.act(async () => { run(); }); },
  };
};
const style = node => StyleSheet.flatten(node.props.style);

const char = (character, pinyin, definition, more = {}) => ({ character, pinyin, definition, audio: '', ...more });
const NI = char('你', 'nǐ', 'pron. you', { note: '亻 means person.', parts: [{ part: '亻', role: 'meaning', meaning: 'person', strokes: [0, 1] }, { part: '尔', role: 'old sound', pinyin: 'ěr', strokes: [2] }] });
const HAO = char('好', 'hǎo', 'adj. good | adj. fine', { note: 'A woman 女 and a child 子.' });
const MA = char('妈', 'mā', 'n. mom', { note: '马 mǎ gives the sound.' });

describe.each([['编译前', false], ['编译后', true]])('汉字页 %s', (_name, compile) => {
  const cards = (characters, props) => draw(React.createElement((compile ? compiled() : Blocks).CharacterCards, { characters, ...props }));

  test('两个字依次写；点「Watch again」从头来', async () => {
    const page = await cards([NI, HAO]);
    expect([mockStroke['你'].autoPlay, mockStroke['好'].autoPlay, mockStroke['好'].size]).toEqual([true, false, 92]);
    await page.act(() => mockStroke['你'].onComplete());
    expect(mockStroke['好'].autoPlay).toBe(true);
    await page.act(() => page.labelled('Watch again').props.onClick());
    expect([mockStroke['你'].round, mockStroke['好'].round, mockStroke['好'].autoPlay]).toEqual([1, 1, false]);
  });

  test('学过的字收成一行，不排进写的次序；点开换成整块，马上写，读屏焦点交给它', async () => {
    const page = await cards([{ ...NI, known: true }, HAO], { foldKnown: true });
    expect([mockStroke['你'], mockStroke['好'].autoPlay]).toEqual([undefined, true]);
    const row = page.labelled('你, nǐ, pronoun: you');
    expect(row.props.accessibilityState).toEqual({ expanded: false });
    expect(mockFocus).not.toHaveBeenCalled();
    await page.act(() => row.props.onClick());
    expect(mockActivity).toHaveBeenCalledTimes(1);
    expect(mockStroke['你'].autoPlay).toBe(true);
    expect(page.labelled('你, nǐ, pronoun: you')).toBeUndefined();
    expect(mockFocus).toHaveBeenCalledTimes(1);
  });

  test('复习里看讲解（不给 foldKnown）：学过的字也整块给他看', async () => {
    await cards([{ ...NI, known: true }, HAO]);
    expect(Object.keys(mockStroke)).toEqual(['你', '好']);
  });

  test('叠字词只放一块，第二个字读轻声的说一句；读本来的声调的不说', async () => {
    const page = await cards([MA, MA], { pinyin: 'māma' });
    expect(page.all('Stroke').length).toBe(1);
    expect(page.text()).toContain('The second 妈 is said lightly: ma.');
    expect((await cards([MA, MA], { pinyin: 'māmā' })).text()).not.toContain('is said lightly');
    expect((await cards([MA, MA])).text()).not.toContain('is said lightly');
  });

  test('三、四级没有讲解的：叠字两块都放，学过没学过都不收，也没有部件', async () => {
    const GANG = char('刚', 'gāng', 'adv. just', { known: true });
    const page = await cards([GANG, GANG], { pinyin: 'gānggang', foldKnown: false });
    expect([page.all('Stroke').length, page.text().includes('said lightly')]).toEqual([2, false]);
  });
});

test('单字词：田字格大，词性一样的不再写一遍，换词性时空开；系统字号调到最大时意思挪到田字格下面', async () => {
  const GUO = char('过', 'guò', 'v. to pass | v. to spend | part. (guo) have done before', { note: '辶 is for walking.' });
  const page = await draw(React.createElement(Blocks.CharacterCards, { characters: [GUO] }));
  expect(mockStroke['过'].size).toBe(140);
  expect(page.text().match(/verb/g).length).toBe(1);
  const particle = page.all('Text').find(node => textOf(node) === 'particle');
  expect(style(particle).marginTop).toBe(8);
  Object.assign(mockWindow, { width: 320, height: 568, fontScale: 2.5 });
  await draw(React.createElement(Blocks.CharacterCards, { characters: [GUO] }));
  expect(mockStroke['过'].size).toBe(96);
});

describe('部件', () => {
  const parts = more => draw(React.createElement(CharacterParts, { item: { ...NI, ...more }, inner: 318 }));

  test('每个部件画一遍整个字，它的几笔是黑的；读屏器一个部件念一句', async () => {
    const page = await parts();
    const fills = page.all('Svg').map(svg => svg.queryAll(node => node.type === 'Path').map(node => (node.props.fill === '#0e1433' ? 1 : 0)));
    expect(fills).toEqual([[1, 1, 0], [0, 0, 1]]);
    expect(page.labelled('亻 means person')).toBeTruthy();
    expect(page.labelled('尔 old sound ěr')).toBeTruthy();
  });

  test('几种说法（同网页）', async () => {
    const say = async part => (await parts({ parts: [{ strokes: [0], ...part }, NI.parts[0]] })).text();
    expect(await say({ part: '青', role: 'sound', pinyin: 'qīng' })).toContain('Sounds likeqīng');
    expect(await say({ part: '曷', role: 'sound' })).toContain('Givesthe sound');
    expect(await say({ part: '王', role: 'meaning', meaning: 'a person standing, in the old form' })).toContain('Once showeda person standing');
    expect(await say({ part: '另', role: 'shape' })).toContain('Only a shape');
  });

  test('几个部件都只剩字形的不画，只写讲解', async () => {
    const page = await parts({ parts: [{ part: '文', role: 'shape', strokes: [0] }, { part: '辶', role: 'shape', strokes: [1] }] });
    expect([page.all('Svg').length, page.text()]).toEqual([0, '亻 means person.']);
  });

  test('笔画取不到：单独写这个部件；字体里没有的不写，不出方框', async () => {
    mockStrokes.fail = true;
    const page = await parts({ note: undefined, parts: [NI.parts[0], { part: '⺍', role: 'meaning', meaning: 'hand', strokes: [2] }] });
    expect(page.text()).toBe('亻MeanspersonMeanshand');
  });

  test('讲解：汉字粗一档、几个字的不拆开，最后两个词连着；读屏器念原文', async () => {
    const note = 'Two people 人 and 为什么 sit on the ground 土.';
    const page = await parts({ parts: [], note });
    const line = page.labelled(note);
    expect(textOf(line)).toBe('Two people 人 and 为\u2060什\u2060么 sit on the ground\u00a0土.');
    expect(style(page.all('Text').find(node => textOf(node) === '人')).fontWeight).toBe('500');
  });

  test('偏旁只画在左半格：夹在英文里的收回空着的那半，收多少跟着系统字号；整个的字不收', async () => {
    const spacing = async () => {
      const page = await parts({ parts: [], note: '讠 means speech, 彳 and 言 too.' });
      return ['讠', '彳', '言'].map(han => style(page.all('Text').find(node => textOf(node) === han)).letterSpacing);
    };
    expect(await spacing()).toEqual([-6, -3, 0]);
    Object.assign(mockWindow, { fontScale: 1.3 });
    expect((await spacing())[0]).toBeCloseTo(-7.8);
  });

  test('同部件的字：读音、意思一个字念一句，不能点', async () => {
    const page = await parts({ family: { part: '讠', chars: [{ character: '说', pinyin: 'shuō', definition: 'say' }, { character: '请', pinyin: 'qǐng', definition: 'to ask politely' }] } });
    expect(page.text()).toContain('More\nwith 讠说 shuōsay请 qǐngto ask politely');
    expect(page.labelled('说 shuō, say')).toBeTruthy();
    expect(page.all('Audio').length).toBe(0);
  });
});

describe('词页', () => {
  const definition = props => draw(React.createElement(Blocks.DefinitionBlock, props));

  test('照片放在意思右边，几条意思先在分号后面换行；取不到时整块不显示，意思恢复原样', async () => {
    const page = await definition({ definition: 'v. to rest; to take a break', characters: [NI], photo: '/word-photos/a.webp' });
    const [photo] = page.all('Photo');
    expect([photo.props.source.uri.endsWith('/word-photos/a.webp'), photo.props.accessible, style(photo).width]).toEqual([true, false, 128]);
    const texts = () => page.all('Text').map(node => plain(textOf(node)));
    expect(texts()).toEqual(['verb', 'to rest;', 'to take a break']);
    await page.act(() => photo.props.onError());
    expect(page.all('Photo').length).toBe(0);
    expect(texts()).toEqual(['verb', 'to rest; to take a break']);
  });

  test('照片里面有一圈很淡的边，不挡点按，照片没了它也没了', async () => {
    const page = await definition({ definition: 'n. rice', characters: [NI], photo: '/word-photos/a.webp' });
    const edges = () => page.box.queryAll(node => style(node)?.borderColor === 'rgba(0, 0, 0, 0.06)');
    expect(edges().map(node => [style(node).position, style(node).borderWidth, node.props.pointerEvents])).toEqual([['absolute', 1, 'none']]);
    expect(style(edges()[0]).borderRadius).toBe(style(page.all('Photo')[0]).borderRadius);
    await page.act(() => page.all('Photo')[0].props.onError());
    expect(edges()).toEqual([]);
  });

  test('旁边有照片时，断不开的长词（good-looking）小一号，宽屏上也是；没有照片照旧最大', async () => {
    const size = async photo => {
      const page = await definition({ definition: 'adj. good-looking; nice to look at', characters: [NI], photo });
      return style(page.all('Text').find(node => textOf(node).startsWith('good'))).fontSize;
    };
    for (const width of [360, 390, 430]) {
      Object.assign(mockWindow, { width });
      expect([await size('/word-photos/a.webp'), await size(undefined)]).toEqual([22, 30]);
    }
  });

  test('系统字号调到最大：照片在意思下面', async () => {
    Object.assign(mockWindow, { fontScale: 2.5 });
    const page = await definition({ definition: 'n. restaurant', characters: [NI], photo: '/word-photos/a.webp' });
    expect(page.all('Photo').length).toBe(1);
    expect(page.box.queryAll(node => style(node)?.flexDirection === 'row').length).toBe(0);
    // 照片外面那层不跟着拉满一行：那圈边是照它画的
    const [photo] = page.all('Photo');
    const frame = page.box.queryAll(node => node.children?.includes(photo)).at(-1);
    expect([style(frame)?.width, style(frame)?.height]).toEqual([style(photo).width, style(photo).height]);
  });

  test('一、二级最后那句补充另起一行；三、四级（没有讲解、或没给 characters）照旧一整段', async () => {
    const last = 'please (to ask politely)';
    const texts = async props => (await definition({ definition: last, ...props })).all('Text').map(node => plain(textOf(node)));
    expect(await texts({ characters: [NI] })).toEqual(['please', '(to ask politely)']);
    expect(await texts({ characters: [char('请', 'qǐng', '')] })).toEqual([last]);
    expect(await texts({})).toEqual([last]);
  });

  test('逐字小块：一、二级词性单独一行、叠字只放一块；三、四级写在意思前面', async () => {
    const doubled = await draw(React.createElement(Blocks.CharacterBreakdown, { characters: [MA, MA], pinyin: 'māma' }));
    expect(doubled.text()).toBe('妈mānounmomThe second 妈 is said lightly: ma.');
    const old = await draw(React.createElement(Blocks.CharacterBreakdown, { characters: [char('顺', 'shùn', 'v. to obey'), char('利', 'lì', 'n. sharp')] }));
    expect(old.text()).toBe('顺shùnverb to obey利lìnoun sharp');
  });

  test('一、二级的字，意思里夹的词不拆到两行；三、四级照旧', async () => {
    const meaning = async more => (await draw(React.createElement(Blocks.CharacterCards, { characters: [char('什', 'shén', 'pron. used in 什么 (what)', more), HAO] }))).text();
    expect(await meaning({ note: '…' })).toContain('used in 什\u2060么 (what)');
    expect((await draw(React.createElement(Blocks.CharacterCards, { characters: [char('什', 'shén', 'pron. used in 什么 (what)')] }))).text()).toContain('used in 什么 (what)');
  });

  test('带出的词：拼音那一列按最长的词对齐；没有的不显示；字号调大时排在词下面', async () => {
    const word = { hanzi: '水', builds: [{ hanzi: '水果', pinyin: 'shuǐguǒ', definition: 'fruit' }, { hanzi: '喝水杯', pinyin: 'hēshuǐbēi', definition: 'cup' }] };
    const page = await draw(React.createElement(Blocks.WordBuilds, { word }));
    const widths = () => ['水果', '喝水杯'].map(hanzi => style(page.all('Text').find(node => textOf(node) === hanzi)).width);
    expect([page.text().startsWith('Words with 水'), ...widths()]).toEqual([true, 79, 79]);
    expect((await draw(React.createElement(Blocks.WordBuilds, { word: { hanzi: '水' } }))).text()).toBe('');
    Object.assign(mockWindow, { width: 320, fontScale: 3 });
    const big = await draw(React.createElement(Blocks.WordBuilds, { word }));
    expect(style(big.all('Text').find(node => textOf(node) === '水果')).width).toBeUndefined();
  });

  test('小字说明：一、不、量词、两个三声；只给一、二级', async () => {
    const note = async (hanzi, pinyin, meaning, characters = [NI]) => plain((await draw(React.createElement(WordNote, { word: { hanzi, pinyin, definition: meaning, characters } }))).text());
    expect(await note('一', 'yī', 'num. one')).toBe('On its own and in dates it’s yī. When the next word has a falling tone (à), it’s said yí: yí gè. With any other tone, yì: yì tiān. The meaning stays the same.');
    expect(await note('不', 'bù', 'adv. not')).toContain('it’s said bú: bú qù, not bù qù.');
    expect(await note('你好', 'nǐ hǎo', 'hello')).toContain('It’s written nǐ hǎo but said ní hǎo.');
    expect(await note('本', 'běn', 'measure word for books')).toContain('A measure word goes between a number and a noun');
    expect(await note('你', 'nǐ', 'pron. you')).toBe('');
    expect(await note('本', 'běn', 'measure word for books', [char('本', 'běn', '')])).toBe('');
  });
});

test('搭配页、例句页下面的词义：几个词性的不写（三、四级也一样）；窄屏上一、二级可以三行', async () => {
  const line = async (definition, characters = []) => draw(React.createElement(WordReminder, { word: { hanzi: '花', definition, characters } }));
  expect((await line('n. flower')).text()).toBe('花\u2002flower');
  expect((await line('n. flower | v. to spend')).text()).toBe('');
  Object.assign(mockWindow, { width: 320 });
  const lines = async characters => (await line('n. flower', characters)).all('Text')[0].props.lines;
  expect([await lines([]), await lines([NI])]).toEqual([2, 3]);
});

test('单独一个「一」垫一小块底；词里的「一」、没有「一」的原样返回', async () => {
  expect(withZh('Characters in 一下')).toBe('Characters in 一下');
  expect(withZh('The character 请')).toBe('The character 请');
  const page = await draw(React.createElement(Text, null, withZh('You already know 你 and 一. Tap it.')));
  const [one] = page.box.queryAll(node => style(node)?.backgroundColor !== undefined);
  expect([textOf(one).trim(), page.text().replace(/\u2009/g, '')]).toEqual(['一', 'You already know 你 and 一. Tap it.']);
});
