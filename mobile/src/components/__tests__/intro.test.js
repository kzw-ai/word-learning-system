// 开头说明：问会多少中文、零基础的多一页声调、怎么算关掉；声调断网时改用系统朗读；四个等级放不下时排成两行两列；设置页
// 打包时走 React Compiler：说明面板用编译前、编译后各跑一遍
/* global jest, describe, test, expect, beforeEach, __dirname */
const mockWindow = { width: 390, height: 844, fontScale: 1, scale: 3 };
jest.mock('react-native/Libraries/Utilities/useWindowDimensions', () => ({ __esModule: true, default: () => mockWindow }));
jest.mock('react-native-reanimated', () => ({ __esModule: true, default: { View: 'Sheet' }, SlideInDown: { duration: () => undefined }, ZoomIn: { springify: () => undefined } }));
jest.mock('react-native-safe-area-context', () => ({ SafeAreaProvider: ({ children }) => children, useSafeAreaInsets: () => ({ top: 59, bottom: 34 }), initialWindowMetrics: { insets: { top: 59, bottom: 34 } } }));
jest.mock('@/context/LearningSessionContext', () => ({ useNoteUserActivity: () => () => undefined, useNotStudyingPage: () => undefined }));
jest.mock('@/hooks/useTapSettle', () => ({ useCarriedTapGuard: () => run => () => run() }));
const mockFocus = [];
jest.mock('@/hooks/useReaderFocus', () => ({ focusReader: find => { mockFocus.push(find()); } }));
jest.mock('@/components/HowItWorksArt', () => ({ SelfCheckArt: () => null, StepsArt: () => null, ReviewArt: () => null }));
jest.mock('@/components/Icon', () => ({ __esModule: true, default: () => null }));
jest.mock('@/lib/haptics', () => ({ hapticSelection: () => undefined }));
jest.mock('@/lib/apiClient', () => ({ buildApiUrl: path => `https://server${path}`, saveHskLevel: async () => undefined }));
/** 录音：放不放得出来由 online 定 */
const mockSound = { online: true, played: [], spoken: [] };
jest.mock('expo-audio', () => ({
  // 每个喇叭一个播放器
  useAudioPlayer: () => {
    const [player] = require('react').useState(() => ({
      pause: () => undefined, replace: file => { if (file) mockSound.played.push(file); }, play: () => { if (!mockSound.online) player.fail('offline'); },
    }));
    return player;
  },
  useAudioPlayerStatus: player => {
    const [error, setError] = require('react').useState(null);
    player.fail = setError;
    return { playing: false, didJustFinish: false, isBuffering: false, error };
  },
}));
jest.mock('expo-speech', () => ({ stop: async () => undefined, speak: (text, { language }) => { mockSound.spoken.push([text, language]); } }));

const fs = require('node:fs');
const path = require('node:path');
const babel = require('@babel/core');
const React = require('react');
const { createRoot } = require('test-renderer');
const HowItWorks = require('../HowItWorks').default;
const { default: Tones, TONES } = require('../Tones');
const { default: Segmented, segmentColumns } = require('../Segmented');

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
beforeEach(() => {
  Object.assign(mockWindow, { width: 390, height: 844, fontScale: 1 });
  Object.assign(mockSound, { online: true, played: [], spoken: [] });
  mockFocus.length = 0;
});
const plain = text => text.replace(/\u00a0/g, ' ').replace(/\u2011/g, '-');
const read = node => (typeof node === 'string' ? node : (node.children ?? []).map(read).join(''));
const draw = element => {
  const root = createRoot();
  React.act(() => root.render(element));
  const all = test => root.container.queryAll(test);
  return {
    root, all,
    label: name => all(node => node.props.accessibilityLabel === name)[0],
    text: () => plain(read(root.container)),
    tap: async node => { await React.act(async () => { node.props.onClick(); }); },
  };
};

const compiled = () => {
  const filename = path.resolve(__dirname, '../HowItWorks.tsx');
  const { code } = babel.transformSync(fs.readFileSync(filename, 'utf8'), {
    filename, babelrc: false, configFile: false, presets: ['babel-preset-expo'], plugins: [['babel-plugin-react-compiler', { target: '19' }]],
  });
  expect(code).toMatch(/compiler-runtime/);
  const lib = { exports: {} };
  new Function('module', 'exports', 'require', code)(lib, lib.exports, name => require(name.startsWith('./') ? `../${name.slice(2)}` : name));
  return lib.exports.default;
};

const LEVELS = { 1: { words: 300, studied: 0 }, 2: { words: 197, studied: 0 }, 3: { words: 300, studied: 0 }, 4: { words: 600, studied: 0 } };
const NEW = 'I’m new to Chinese, HSK 1, 300 words';
const BASICS = 'I know the basics, HSK 2, 197 words';
describe.each([['编译前', () => HowItWorks], ['编译后', compiled]])('开头说明，%s', (_name, load) => {
  const show = props => {
    const Intro = load();
    const answers = [];
    const closed = jest.fn();
    const page = draw(<Intro open onClose={closed} {...props(level => answers.push(level))} />);
    const titles = () => page.all(node => node.props.accessibilityRole === 'header').map(node => plain(read(node)));
    // 第几页：看不见的几页对读屏器藏起来
    const at = () => titles()[page.all(node => node.type === 'View' && node.props.importantForAccessibility && node.props.style?.[1]?.width === mockWindow.width).findIndex(node => node.props.importantForAccessibility === 'auto')];
    const button = () => page.label('Next') ?? page.label('Get started');
    return { ...page, answers, closed, titles, at, button };
  };
  const asking = onAnswer => ({ ask: { levels: LEVELS, onAnswer } });

  test('没答时 Next 不能点；一答就交出去，可以改；零基础的多一页声调，别的没有', async () => {
    const page = show(asking);
    expect(page.at()).toBe('How much Chinese do you know?');
    expect(page.button().props.accessibilityState.disabled).toBe(true);
    expect([page.titles().length, page.label('1 of 4') !== undefined]).toEqual([4, true]);
    await page.tap(page.label(NEW));
    expect([page.answers, page.titles()[1], page.label('1 of 5') !== undefined]).toEqual([[1], 'The tone changes the word', true]);
    expect(page.label(NEW).props.accessibilityState.selected).toBe(true);
    await page.tap(page.button());
    expect(page.at()).toBe('The tone changes the word');
    // 回去改成会一点：声调那页没有了
    await page.tap(page.label('Back'));
    await page.tap(page.label(BASICS));
    expect([page.answers, page.titles().length]).toEqual([[1, 2], 4]);
    await page.tap(page.button());
    expect(page.at()).toBe('Start with a quick self-check');
    await page.tap(page.button());
    await page.tap(page.button());
    expect([page.at(), page.label('Get started') !== undefined, page.closed.mock.calls.length]).toEqual(['Come back to review', true, 0]);
    await page.tap(page.button());
    expect(page.closed).toHaveBeenCalledTimes(1);
  });

  test('没答就滑过去：接着看，不再拦着；没有交出答案', () => {
    const page = show(asking);
    const pager = page.all(node => node.props.pagingEnabled)[0];
    React.act(() => pager.props.onMomentumScrollEnd({ nativeEvent: { contentOffset: { x: 390 } } }));
    expect([page.at(), page.button().props.accessibilityState.disabled, page.answers]).toEqual(['Start with a quick self-check', false, []]);
  });

  test('Skip、安卓返回键都是关掉', async () => {
    const page = show(asking);
    await page.tap(page.label('Skip'));
    React.act(() => page.all(node => node.props.onRequestClose)[0].props.onRequestClose());
    expect(page.closed).toHaveBeenCalledTimes(2);
  });

  test('读屏焦点：窗口出来以后移到标题；自己点开的关掉时接着问，移到问题上；收起再打开重新算', () => {
    const Intro = load();
    const page = draw(<Intro open onClose={() => undefined} />);
    const put = props => React.act(() => page.root.render(<Intro onClose={() => undefined} {...props} />));
    const shown = () => React.act(() => page.all(node => node.props.onShow)[0].props.onShow());
    const last = () => mockFocus.length && plain([mockFocus.at(-1).props.children].flat(9).join(''));
    expect(last()).toBe(0);
    shown();
    expect(last()).toBe('Start with a quick self-check');
    put({ open: true, ask: { levels: LEVELS, onAnswer: () => undefined } });
    expect(last()).toBe('How much Chinese do you know?');
    put({ open: false, ask: { levels: LEVELS, onAnswer: () => undefined } });
    const count = mockFocus.length;
    put({ open: true });
    expect(mockFocus.length).toBe(count);
  });

  test('自己点开的：不问，声调放在最后', () => {
    const page = show(() => ({}));
    expect(page.titles()).toEqual(['Start with a quick self-check', 'Learn it step by step', 'Come back to review', 'The tone changes the word']);
    expect(page.button().props.accessibilityState.disabled).toBe(false);
  });
});

describe('声调', () => {
  test('每行先念拼音、意思、声音怎么走，再是喇叭', () => {
    const page = draw(<Tones />);
    const labels = page.all(node => node.props.accessible && node.props.accessibilityLabel).map(node => node.props.accessibilityLabel);
    expect(labels.slice(0, 4)).toEqual(['mā, mom. High and flat', 'Play mā', 'má, hemp. Rises, like “Huh?”', 'Play má']);
    expect(page.text()).toMatch(/No mark \(ma\)\? Say it short and light\.$/);
  });

  test('录音放得出来就放录音；断网时改用系统朗读，念的是这个声调的单字', async () => {
    for (const { pinyin, audio } of TONES) {
      const page = draw(<Tones />);
      await page.tap(page.label(`Play ${pinyin}`));
      expect([mockSound.played.at(-1), mockSound.spoken]).toEqual([`https://server${audio}`, []]);
      await React.act(async () => page.root.unmount());
    }
    mockSound.online = false;
    // AudioPlayer 改用朗读时会记一条
    const noted = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    for (const { pinyin, text } of TONES) {
      const page = draw(<Tones />);
      await page.tap(page.label(`Play ${pinyin}`));
      expect(mockSound.spoken.at(-1)).toEqual([text, 'zh-CN']);
      await React.act(async () => page.root.unmount());
    }
    expect(mockSound.spoken.length).toBe(4);
    noted.mockRestore();
  });

  test('系统字号很大：意思换到拼音下面，拼音不限宽', () => {
    const wide = () => draw(<Tones />).all(node => node.type === 'Text' && read(node) === 'mā')[0].props.style.flat(9).filter(Boolean).some(style => style.width);
    expect(wide()).toBe(true);
    mockWindow.fontScale = 2;
    expect(wide()).toBe(false);
  });
});

describe('四个等级', () => {
  const LABELS = ['HSK 1', 'HSK 2', 'HSK 3', 'HSK 4'];
  test('常见的宽度一行放得下；字号调大放不下的排成两行两列，哪一种都不从中间断开', () => {
    for (const width of [320, 360, 375, 390, 402, 440]) expect([width, segmentColumns(LABELS, width - 40, 1)]).toEqual([width, 4]);
    expect([segmentColumns(LABELS, 280, 1.35), segmentColumns(LABELS, 335, 1.8), segmentColumns(LABELS, 280, 1.8)]).toEqual([2, 2, 2]);
    // 旧后端只有两项：最大的字号也排得下一行
    expect(segmentColumns(['HSK 3', 'HSK 4'], 280, 1.8)).toBe(2);
  });

  test('排成两行时每一项都在，点了哪个就是哪个；还不知道是几级时都不选中', async () => {
    Object.assign(mockWindow, { width: 320, fontScale: 1.8 });
    const picked = [];
    const page = draw(<Segmented label="Your level" options={LABELS.map((label, i) => ({ value: i + 1, label }))} value={null} onChange={value => picked.push(value)} />);
    const radios = page.all(node => node.props.accessibilityRole === 'radio');
    expect(radios.map(node => [node.props.accessibilityLabel, node.props.accessibilityState.selected])).toEqual(LABELS.map(label => [label, false]));
    expect(new Set(radios.map(node => node.parent)).size).toBe(2);
    for (const radio of radios) await page.tap(radio);
    expect(picked).toEqual([1, 2, 3, 4]);
  });
});
