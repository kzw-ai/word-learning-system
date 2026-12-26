// 辨析页（同网页 pages/confusable-words.tsx）：一、二级标拼音、答完给整句英文、小屏上不重复写那个词；三、四级没有拼音，照旧。
// 打包时走 React Compiler，会把渲染时算的结果缓存住：编译前、编译后各跑一遍。句子是测试里编的
/* global jest, describe, test, expect, beforeEach, __dirname */
// 量位置：一道题 100 到 500，它的选项 420 到 492，别的都在 0
const mockRect = ({ style, children }) => {
  const at = { question: [100, 400], options: [420, 72] }[style?.gap === 12 && !style.flexDirection ? 'question' : children?.props?.accessibilityRole === 'radiogroup' ? 'options' : ''] ?? [0, 0];
  return { top: at[0], height: at[1], width: 0 };
};
jest.mock('react-native/Libraries/Components/View/View', () => ({ __esModule: true, default: function View({ ref, ...props }) {
  const React = require('react');
  React.useImperativeHandle(ref, () => ({ getBoundingClientRect: () => mockRect(props) }));
  return React.createElement('View', props);
} }));
const mockElement = name => function Mock({ children, ref, ...props }) { return require('react').createElement(name, props, children); };
jest.mock('@/components/AudioPlayer', () => ({ __esModule: true, default: mockElement('Audio') }));
jest.mock('@/components/Icon', () => ({ __esModule: true, default: mockElement('Icon') }));
jest.mock('@/components/RubySentence', () => ({ __esModule: true, default: ({ target, ...props }) => {
  const { createElement: h, Fragment } = require('react');
  return h('Ruby', props, props.words.map((word, i) => (word.target ? h(Fragment, { key: i }, target(word.zh, 20)) : null)));
} }));
jest.mock('@/components/ZhFlow', () => ({ __esModule: true, ...jest.requireActual('@/components/ZhFlow'), default: mockElement('Flow') }));
jest.mock('@/components/OptionTile', () => ({ __esModule: true, default: mockElement('Option') }));
jest.mock('@/components/ResultSheet', () => ({ __esModule: true, default: ({ badge, action, children, ...props }) => {
  const h = require('react').createElement;
  return h('Sheet', props, h('Badge', null, badge), children, action);
} }));
const mockScroll = { props: null, to: [] };
jest.mock('@/components/Screen', () => ({ __esModule: true, default: function Screen({ children, sheet, scroll, scrollRef }) {
  const { createElement: h, Fragment, useImperativeHandle } = require('react');
  mockScroll.props = scroll;
  useImperativeHandle(scrollRef, () => ({ scrollTo: at => { mockScroll.to.push(at.y); } }));
  return h(Fragment, null, h('Page', null, children), sheet);
} }));
jest.mock('react-native-reanimated', () => ({ __esModule: true, default: { View: 'View' }, useSharedValue: value => ({ value }), useAnimatedStyle: run => run(), withTiming: value => value }));
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ bottom: 0 }), SafeAreaView: 'View', initialWindowMetrics: null }));
const mockParams = { pair: '1', from: 'exercise' };
jest.mock('expo-router', () => ({ router: { replace: jest.fn() }, useFocusEffect: () => undefined, useLocalSearchParams: () => mockParams }));
jest.mock('expo-crypto', () => ({ randomUUID: () => 'id' }));
jest.mock('@/hooks/useTimeTracking', () => ({ useTimeTracking: () => ({ trackEvent: () => undefined }) }));
jest.mock('@/hooks/useTapSettle', () => ({ useTapSettle: () => run => run, useCarriedTapGuard: () => run => run }));
jest.mock('@/hooks/useReaderFocus', () => ({ focusReader: () => () => undefined }));
jest.mock('@/lib/haptics', () => ({ hapticSuccess: () => undefined, hapticError: () => undefined }));
jest.mock('@/lib/authHeaders', () => ({ getActiveAuthUserId: () => 'g', getAuthEpoch: () => 1, isAuthTransitioning: () => false }));
jest.mock('@/context/LearningContext', () => ({ useLearningContext: () => ({ userId: 'g' }) }));
jest.mock('@/context/LearningSessionContext', () => ({ useNoteUserActivity: () => () => undefined, useLearningSession: () => ({ session: { wordId: 11 }, updateSession: () => undefined }) }));
const mockServer = { pair: null };
jest.mock('@/lib/authClient', () => ({ authenticatedFetch: async url => ({
  ok: true, status: 200,
  json: async () => (url.includes('/pairs') ? { success: true, pairs: [mockServer.pair] } : { success: true, is_correct: true, correct_answer: '在' }),
}) }));
const mockWindow = { width: 390, height: 844, scale: 3, fontScale: 1 };
jest.mock('react-native/Libraries/Utilities/useWindowDimensions', () => ({ __esModule: true, default: () => mockWindow }));

const fs = require('node:fs');
const path = require('node:path');
const babel = require('@babel/core');
const React = require('react');
const { createRoot } = require('test-renderer');

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
beforeEach(() => {
  Object.assign(mockWindow, { width: 390, height: 844, fontScale: 1 });
  mockParams.from = 'exercise';
});

const compile = (file, load = require) => {
  const filename = path.resolve(__dirname, file);
  const { code } = babel.transformSync(fs.readFileSync(filename, 'utf8'), {
    filename, babelrc: false, configFile: false, presets: ['babel-preset-expo'], plugins: [['babel-plugin-react-compiler', { target: '19' }]],
  });
  expect(code).toMatch(/compiler-runtime/);
  const lib = { exports: {} };
  new Function('module', 'exports', 'require', code)(lib, lib.exports, load);
  return lib.exports;
};
const PAGE = '../../app/confusable-words';
const Page = require('../../app/confusable-words').default;
const Compiled = () => {
  const Contrast = compile('../Contrast.tsx', name => require(name.replace(/^\.\//, '@/components/')));
  return compile(`${PAGE}.tsx`, name => (name === '@/components/Contrast' ? Contrast : require(name))).default;
};

const word = (id, hanzi, pinyin, definition) => ({ id, hanzi, pinyin, definition, audio: null });
/** 三、四级：没有 readings、reading、translation */
const OLD = {
  id: 1, word1: word(10, '从', 'cóng', 'prep. from'), word2: word(11, '在', 'zài', 'prep. at; in'), difficulty_level: 1, reason_source: null,
  tips: '从 = from. 在 = at, in.',
  reason: 'Both come before a place.\nCommon mistakes:\n· For “at home”, don’t say 从家喝茶 ✗. Say 在家喝茶 ✓ (have tea at home).',
  difference: '从 cóng = from; 在 zài = at\n从 is where it starts.',
  examples: '✓ 我从学校来。 (I come from school.)\n✓ 他在家吃饭。 (He eats at home.)',
  questions: [{ stem: '我 ( ) 公园跑步。', options: ['从', '在'], correct_answer: '在', explanation: 'It happens there.', version: 'v' }, { stem: '他 ( ) 北京来。', options: ['从', '在'], correct_answer: '从', version: 'w' }],
};
const NEW = {
  ...OLD,
  readings: { '我从学校来。': '我/wǒ 从/cóng 学校/xuéxiào 来/lái 。', '他在家吃饭。': '他/tā 在/zài 家/jiā 吃饭/chīfàn 。', 从家喝茶: '从/cóng 家/jiā 喝/hē 茶/chá', 在家喝茶: '在/zài 家/jiā 喝/hē 茶/chá' },
  questions: [{ ...OLD.questions[0], reading: '我/wǒ 在/zài 公园/gōngyuán 跑步/pǎobù 。', translation: 'I run in the park. It\'s nice.' }, { ...OLD.questions[1], reading: '他/tā 从/cóng 北京/Běijīng 来/lái 。', translation: 'He is from Beijing.' }],
};

const textOf = node => (typeof node === 'string' ? node : typeof node?.text === 'string' ? node.text : (node?.children ?? []).map(textOf).join(''));
const plain = text => text.replace(/\u00a0/g, ' ').replace(/\u2060/g, '');
const styleOf = node => Object.assign({}, ...[node.props.style].flat(Infinity).filter(Boolean));
const show = words => words.map(({ zh, pinyin, target }) => `${target ? '*' : ''}${zh} ${pinyin}`.trim()).join(' | ');

describe.each([['编译前', () => Page], ['编译后', Compiled]])('%s', (_name, load) => {
  const open = async pair => {
    mockServer.pair = pair;
    const root = createRoot();
    await React.act(async () => { root.render(React.createElement(load())); });
    const box = root.container;
    const all = type => box.queryAll(node => node.type === type);
    const press = async label => React.act(async () => { box.queryAll(node => node.props.accessibilityLabel === label && node.props.onClick)[0].props.onClick({ stopPropagation: () => undefined, nativeEvent: {} }); });
    await press('See the difference');
    const choose = async (question, option) => React.act(async () => { all('Option').filter(node => node.props.accessibilityLabel === option)[question].props.onPress(); });
    return { box, all, press, choose, sheet: () => all('Sheet')[0], ruby: () => all('Ruby').map(node => show(node.props.words)) };
  };

  test('例句、常见错误、题干都标拼音；空位答完以前不带拼音，读屏器念 blank', async () => {
    const page = await open(NEW);
    expect(page.ruby()).toEqual([
      '我 Wǒ | *从 cóng | 学校 xuéxiào | 来。 lái', '他 Tā | *在 zài | 家 jiā | 吃饭。 chīfàn',
      '*从 cóng | 家 jiā | 喝 hē | 茶 chá', '*在 zài | 家 jiā | 喝 hē | 茶 chá',
      '我 Wǒ | *在 | 公园 gōngyuán | 跑步。 pǎobù', '他 Tā | *从 | 北京 Běijīng | 来。 lái',
    ]);
    const labels = page.all('Ruby').map(node => node.props.sentence);
    expect(labels.slice(4)).toEqual(['我 blank 公园跑步。', '他 blank 北京来。']);
    // 一句规则一块
    expect(page.box.queryAll(node => styleOf(node).maxWidth === '100%').map(node => plain(textOf(node)))).toEqual(['从 = from.', '在 = at, in.']);
    // 例句里正在学的词（从练习进来，刚练的是「在」）才有蓝圈，另一个垫白底；对错对照里都是白底
    const boxes = page.all('Ruby').slice(0, 4).map(node => node.queryAll(inner => styleOf(inner).borderRadius === 8).map(inner => styleOf(inner).borderWidth ?? 0));
    expect(boxes).toEqual([[0], [2], [0], [0]]);
    expect(page.all('Flow').map(node => node.props.label)).toEqual([]);
  });

  test('答完：空位填上字和拼音，藏着的两个词一直在，宽窄不变；面板里有整句英文', async () => {
    const page = await open(NEW);
    const slot = () => page.all('Ruby')[4];
    const hidden = () => slot().queryAll(node => styleOf(node).height === 0 && styleOf(node).opacity === 0).map(textOf);
    expect([hidden(), slot().queryAll(node => styleOf(node).borderStyle === 'dashed').length]).toEqual([['从cóng', '在zài'], 1]);
    const { words, sentence, children: _before, ...size } = slot().props;
    await page.choose(0, '在');
    const { words: filled, sentence: said, children: _after, ...after } = slot().props;
    expect([show(filled), said]).toEqual(['我 Wǒ | *在 zài | 公园 gōngyuán | 跑步。 pǎobù', '我在公园跑步。']);
    expect([after, hidden(), slot().queryAll(node => styleOf(node).borderStyle === 'dashed').length]).toEqual([size, ['从cóng', '在zài'], 0]);
    expect(filled.map(({ zh, joined }) => [zh, joined])).toEqual(words.map(({ zh, joined }) => [zh, joined]));
    expect(plain(textOf(page.sheet()))).toMatch(/在zàiI run in the park. It’s nice.It happens there./);
    expect(page.sheet().queryAll(node => node.type === 'Badge')[0].children).toEqual([]);
  });

  test('矮屏：题干里有拼音的，面板不再写一遍那个词，喇叭放到标题右边', async () => {
    Object.assign(mockWindow, { width: 375, height: 667 });
    const page = await open(NEW);
    await page.choose(0, '在');
    expect(plain(textOf(page.sheet()))).toMatch(/^I run in the park. It’s nice.It happens there./);
    expect(page.sheet().queryAll(node => node.type === 'Badge')[0].queryAll(node => node.type === 'Audio').map(node => node.props.text)).toEqual(['在']);
    const old = await open(OLD);
    await old.choose(0, '在');
    expect(plain(textOf(old.sheet()))).toMatch(/^在zàiIt happens there./);
    expect(old.sheet().queryAll(node => node.type === 'Badge')[0].children).toEqual([]);
  });

  test('答完，内容区变矮、题目放不下：滚到选项，勾叉看得见', async () => {
    const page = await open(NEW);
    await page.choose(0, '从');
    jest.useFakeTimers();
    mockScroll.to = [];
    await React.act(async () => {
      mockScroll.props.onLayout({ nativeEvent: { layout: { height: 200 } } });
      jest.runAllTimers();
    });
    jest.useRealTimers();
    expect(mockScroll.to).toEqual([420 + 72 + 16 - 200]);
  });

  test('上一题的结果还升着就答下一题，面板一样高、内容区没变：照样滚到位', async () => {
    const page = await open(NEW);
    jest.useFakeTimers();
    await page.choose(0, '从');
    await React.act(async () => {
      mockScroll.props.onLayout({ nativeEvent: { layout: { height: 200 } } });
      jest.runAllTimers();
    });
    mockScroll.to = [];
    await page.choose(1, '从');
    await React.act(async () => { jest.runAllTimers(); });
    jest.useRealTimers();
    expect(mockScroll.to).toEqual([420 + 72 + 16 - 200]);
  });

  test('只有这一对、没有底栏：结果写在题目下面，不升面板，也不滚', async () => {
    mockParams.from = undefined;
    const page = await open(NEW);
    jest.useFakeTimers();
    await React.act(async () => { mockScroll.props.onLayout({ nativeEvent: { layout: { height: 200 } } }); });
    mockScroll.to = [];
    await page.choose(0, '从');
    await React.act(async () => { jest.runAllTimers(); });
    jest.useRealTimers();
    expect([page.sheet(), mockScroll.to]).toEqual([undefined, []]);
    expect(plain(textOf(page.box))).toMatch(/CorrectI run in the park\. It’s nice\.It happens there\./);
  });

  test('三、四级没有拼音：例句、常见错误、题干、规则都是原来的画法', async () => {
    const page = await open(OLD);
    expect(page.ruby()).toEqual([]);
    expect(page.all('Flow').map(node => [node.props.label, node.props.size])).toEqual([['我从学校来。', 20], ['他在家吃饭。', 20], ['从家喝茶', 19], ['在家喝茶', 19], ['我 blank 公园跑步。', 24], ['他 blank 北京来。', 24]]);
    expect(page.box.queryAll(node => styleOf(node).maxWidth === '100%').length).toBe(0);
    expect(page.all('Option').map(node => node.props.tight)).toEqual([false, false, false, false]);
  });

  test('有三个字的词：选项用小一号的排法', async () => {
    const page = await open({ ...OLD, word1: word(10, '有时候', 'yǒu shíhou', 'adv. sometimes'), questions: [{ ...OLD.questions[0], options: ['有时候', '在'] }] });
    expect(page.all('Option').map(node => node.props.tight)).toEqual([true, true]);
  });

  test('系统字号调到最大：选项里的词小一点，不碰勾叉，三、四级也一样；平常的字号不变', async () => {
    const size = async pair => (await open(pair)).all('Option')[0].props.textStyle?.fontSize;
    const three = pair => ({ ...pair, questions: [{ ...pair.questions[0], options: ['有时候', '在'] }] });
    expect([await size(three(NEW)), await size(three(OLD))]).toEqual([undefined, undefined]);
    mockWindow.fontScale = 2;
    expect([(await size(three(NEW))) < 26, (await size(three(OLD))) < 26, await size(NEW)]).toEqual([true, true, undefined]);
  });
});
