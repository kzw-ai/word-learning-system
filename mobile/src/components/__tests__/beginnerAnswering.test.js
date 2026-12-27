// 一、二级的新题在练习页、混合复习的真页面里各走一遍：听音、补部件、连词成句、照着描、Show me。
// 连点、两下排在一起处理、录音放不出来、部件画不出来、没存上、切走，都不能卡住、不能多交、不能丢。
// 写成形近的另一个字（四个等级都有）也在这里走：真的写一遍、真的判
/* global jest, test, expect, describe, beforeEach, afterEach */
const mockPen = {};
jest.mock('react-native-gesture-handler', () => {
  const pan = new Proxy({}, { get: (_, key) => value => { mockPen[key] = value; return pan; } });
  return { Gesture: { Pan: () => pan }, GestureDetector: ({ children }) => children };
});
jest.mock('react-native-svg', () => ({ __esModule: true, default: 'Svg', Circle: 'Circle', ClipPath: 'ClipPath', Defs: 'Defs', G: 'G', Line: 'Line', Path: 'Path', Rect: 'Rect' }));
jest.mock('react-native-reanimated', () => ({ __esModule: true, default: { View: 'View' }, ZoomIn: { springify: () => undefined }, LinearTransition: { duration: () => undefined } }));
jest.mock('@react-native-async-storage/async-storage', () => ({ __esModule: true, default: { getItem: async () => null, setItem: async () => undefined } }));
const mockDisk = new Map();
jest.mock('@/lib/storage', () => ({
  withStorageRetry: run => run(), getLocal: async () => null, setLocal: async () => undefined,
  getLocalWithRetry: async key => mockDisk.get(key) ?? null, setLocalWithRetry: async (key, value) => { mockDisk.set(key, value); return true; },
}));
jest.mock('@/lib/exercise/fillMode', () => ({ preferredFillMode: () => 'write', rememberFillMode: () => undefined }));
jest.mock('@/lib/haptics', () => ({ hapticLight: jest.fn(), hapticSelection: jest.fn(), hapticSuccess: jest.fn(), hapticError: jest.fn(), hapticWarning: jest.fn() }));
const mockSaid = [];
jest.mock('@/lib/announce', () => ({ announce: message => { mockSaid.push(message); return () => undefined; } }));
jest.mock('@/lib/expiredPrompt', () => ({ isExpiredPromptVisible: () => false, addBackListener: () => ({ remove: () => undefined }) }));
jest.mock('@/lib/autoPlay', () => ({ autoPlayOn: () => true }));
jest.mock('@/hooks/useTapSettle', () => ({ TAP_SETTLE_MS: 500, useCarriedTapGuard: () => run => run, useTapSettle: () => run => run }));
// 笔画：ready 取得到（一份假的），fail 取不到；real 用打包的真笔画，missing 里的取不到，late 里的一直没回来。asked：取过哪些
const mockStrokes = { state: 'ready', missing: '', late: '', asked: [] };
const mockCharacter = { strokes: ['M0 0', 'M1 1', 'M2 2', 'M3 3'], medians: [[[0, 0], [9, 9]], [[1, 1], [9, 9]], [[2, 2], [9, 9]], [[3, 3], [9, 9]]] };
jest.mock('@/lib/strokeData', () => ({
  loadCharacterData: async char => {
    mockStrokes.asked.push(char);
    if (mockStrokes.state === 'fail' || mockStrokes.missing.includes(char)) throw new Error('offline');
    if (mockStrokes.state !== 'real') return mockCharacter;
    return mockStrokes.late.includes(char) ? new Promise(() => undefined) : require(`../../../assets/hanzi-data/${char}.json`);
  },
}));
jest.mock('@/lib/exercise/bundledStrokes', () => ({ bundledStrokes: () => null }));
jest.mock('@/lib/exercise/soundAlikes', () => ({ ...jest.requireActual('@/lib/exercise/soundAlikes'), prefetchSoundAlikes: () => undefined, wroteInstead: async () => null }));
const mockGrade = { correct: true, calls: [], real: false, broken: false };
jest.mock('@/lib/handwriting', () => {
  const actual = jest.requireActual('@/lib/handwriting');
  return {
    ...actual,
    gradeMended: (strokes, data) => (mockGrade.real ? actual.gradeMended(strokes, data) : null),
    gradeAsWritten: (strokes, data) => {
      mockGrade.calls.push(strokes.map(stroke => stroke[0][1]));
      if (mockGrade.broken) throw new Error('grading broke');
      return mockGrade.real ? actual.gradeAsWritten(strokes, data) : { correct: mockGrade.correct, matched: 1, expected: 1, extra: 0 };
    },
  };
});
// 发音按钮：记下画了哪些、出来几次，由测试说它响没响
const mockAudio = { live: new Map(), mounts: [] };
jest.mock('@/components/AudioPlayer', () => ({
  __esModule: true,
  default: function Player(props) {
    const React = require('react');
    const id = React.useId();
    React.useEffect(() => {
      mockAudio.mounts.push(`${props.label}${props.autoPlay ? ' auto' : ''}`);
      return () => { mockAudio.live.delete(id); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);
    React.useEffect(() => { mockAudio.live.set(id, props); });
    return null;
  },
}));

const mockSheet = { props: null };
const mockCard = { props: null };
const mockSummary = { props: null };
const mockShell = names => function Shell({ children, ...props }) {
  const React = require('react');
  return React.createElement(React.Fragment, null, ...names.map((name, i) => React.createElement(React.Fragment, { key: i }, props[name])), children);
};
jest.mock('@/components/Screen', () => ({ __esModule: true, default: mockShell(['nav', 'sheet', 'footer']) }));
jest.mock('@/components/exercise/QuestionCard', () => ({
  __esModule: true,
  default: ({ prompt, children, ...props }) => {
    const React = require('react');
    mockCard.props = { ...props, title: prompt?.title };
    return React.createElement(React.Fragment, null, prompt?.stem, children);
  },
}));
jest.mock('@/components/exercise/PracticeNav', () => ({ __esModule: true, default: () => null }));
jest.mock('@/components/exercise/AnswerSheet', () => ({ __esModule: true, default: props => { require('react').useEffect(() => () => { mockSheet.props = null; }, []); mockSheet.props = props; return props.action; } }));
jest.mock('@/components/exercise/PracticeSummary', () => ({ __esModule: true, default: props => { mockSummary.props = props; return null; } }));
jest.mock('@/components/WordTiles', () => ({ __esModule: true, default: () => null }));
jest.mock('@/components/NoticeLine', () => {
  const React = require('react');
  const { Text } = require('react-native');
  const Line = ({ children, detailLabel }) => React.createElement(Text, null, `${children}${detailLabel ? ` ${detailLabel}` : ''}`);
  return { __esModule: true, default: Line, InfoLine: Line };
});
jest.mock('@/components/Icon', () => ({ __esModule: true, default: () => null }));
jest.mock('@/components/NavBar', () => ({ __esModule: true, default: () => null, NavIconButton: () => null }));
jest.mock('@/components/LoadState', () => ({ LoadError: () => null, Loading: () => null }));

const mockSaved = [];
const mockNet = { saves: true, nextReview: null, asked: [] };
const mockQuestions = { list: [] };
jest.mock('expo-router', () => ({ router: { replace: jest.fn() }, useFocusEffect: run => require('react').useEffect(run, [run]) }));
jest.mock('@/context/LearningContext', () => ({ useLearningContext: () => ({ userId: 'guest_a' }) }));
const mockSession = {
  session: { wordId: 1, word: '没有' }, hydrated: true, restored: true, serverStateLoaded: true, updateSession: () => undefined, noteUserActivity: () => undefined,
};
jest.mock('@/context/LearningSessionContext', () => ({
  useNoteUserActivity: () => () => undefined, useLearningSession: () => mockSession, useFollowingAway: () => false, useStudyingMark: () => undefined,
  reviewedToday: () => [], todayReviewKey: () => '2026-12-25',
}));
const mockTracking = {
  exerciseTimer: {
    getHesitationCount: () => 0, recordHesitation: () => undefined, startTimer: () => undefined,
    startTime: new Date(), submitAnswer: () => undefined, getActiveSeconds: () => 3, excludeSince: () => undefined,
  },
  trackEvent: () => undefined, endSession: async () => undefined,
  persistExercise: async record => { mockSaved.push(record); return true; }, trackExercise: async () => (mockNet.saves ? 'saved' : 'retryable'),
};
jest.mock('@/hooks/useTimeTracking', () => ({ useComprehensiveTracking: () => mockTracking }));
jest.mock('@/hooks/useWordData', () => ({ useWordData: () => ({ word: null }) }));
jest.mock('@/lib/answerOutbox', () => ({ flushOutbox: async () => undefined, recordOutcome: () => undefined }));
jest.mock('@/lib/authClient', () => ({
  authenticatedFetch: async () => ({ json: async () => ({ success: true, data: [{ wordId: 1, nextReview: mockNet.nextReview }] }) }),
  authenticatedGet: async () => ({ json: async () => ({ success: true, pair_id: null }) }),
}));
jest.mock('@/lib/apiClient', () => ({
  fetchWordExercises: async (_id, params) => {
    mockNet.asked.push(params);
    return { wordId: 1, word: '没有', pinyin: 'méiyǒu', definition: 'not have', questions: mockQuestions.list };
  },
}));

const React = require('react');
const { createRoot } = require('test-renderer');
const Exercise = require('../../app/exercise').default;
const ReviewQuestion = require('../review/ReviewQuestion').default;
const { fakeDevice, fakeServer, fakeTime, ORDER, PART } = require('../../lib/reviewRound/__fixtures__/env');
const quiet = require('../../lib/exercise/quiet');
const { endFirstPractice } = require('../../lib/exercise/firstPractice');

let roots = [];
beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = false;
  mockSaved.length = 0;
  mockSaid.length = 0;
  mockGrade.calls.length = 0;
  Object.assign(mockGrade, { correct: true, real: false, broken: false });
  mockSheet.props = null;
  mockSummary.props = null;
  mockAudio.live.clear();
  mockAudio.mounts.length = 0;
  Object.assign(mockStrokes, { state: 'ready', missing: '', late: '', asked: [] });
  Object.assign(mockNet, { saves: true, nextReview: null, asked: [] });
  mockSession.session = { wordId: 1, word: '没有' };
  // 上一个用例没练完的那个词不算
  endFirstPractice('guest_a:1');
  mockDisk.clear();
  jest.restoreAllMocks();
});
afterEach(async () => {
  roots.forEach(root => root.unmount());
  roots = [];
  await wait(20);
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
});
const wait = async (ms = 60) => {
  await new Promise(resolve => setTimeout(resolve, ms));
  for (let i = 0; i < 30; i += 1) await new Promise(resolve => setImmediate(resolve));
};

const textOf = node => node.queryAll(() => true).concat(node).flatMap(item => item.children ?? []).filter(child => typeof child === 'string' || child?.text).map(child => child.text ?? child).join('');
const screenOf = root => {
  const all = () => root.container.queryAll(() => true);
  const press = (node, spot = {}) => () => {
    if (!node) throw new Error('not on screen');
    if (node.props.onClick && !(node.props.focusable === false && node.props.accessibilityState?.disabled === undefined)) node.props.onClick({ stopPropagation: () => undefined, nativeEvent: spot });
  };
  const button = title => all().find(node => node.props.accessibilityRole === 'button' && (node.props.accessibilityLabel === title || (!node.props.accessibilityLabel && textOf(node) === title)));
  const tile = text => all().find(({ props }) => props.accessibilityRole === 'button' && String(props.accessibilityLabel).split(', ')[0] === text);
  return {
    has: title => Boolean(button(title)),
    says: text => all().some(node => textOf(node).includes(text)),
    press: (title, spot) => press(button(title), spot),
    off: title => button(title)?.props.accessibilityState?.disabled === true,
    option: text => press(all().find(({ props }) => props.accessibilityRole === 'radio' && String(props.accessibilityLabel).startsWith(text))),
    options: () => all().filter(({ props }) => props.accessibilityRole === 'radio').map(({ props }) => props.accessibilityLabel.split(',')[0]),
    tile: text => press(tile(text)),
    /** 词块现在在哪一边（排好的那几块提示是「拿回来」） */
    placed: () => all().filter(({ props }) => props.accessibilityHint === 'Take back').map(({ props }) => props.accessibilityLabel.split(', ')[0]),
    wrongTiles: () => all().filter(({ props }) => props.accessibilityRole === 'button' && `${props.accessibilityLabel} ${props.accessibilityValue?.text}`.includes('wrong place')).map(({ props }) => props.accessibilityLabel.split(', ')[0]),
    gaps: () => all().filter(({ props }) => props.accessibilityLabel === 'empty place').length,
  };
};
const audio = label => [...mockAudio.live.values()].find(props => props.label === label);
const write = async y => {
  mockPen.onBegin({ x: 10, y, absoluteX: 10, absoluteY: 500 + y });
  mockPen.onFinalize({ x: 60, y }, true);
  await wait();
};

const LISTEN = { id: 'listen-1', type: 'listen', question: '', options: ['没有', '朋友', '老师', '学生'], correctAnswer: '没有', audio: 'listen.mp3', optionMeaning: { 朋友: 'friend' }, optionPinyin: { 朋友: 'péngyou' } };
const MEANING = { id: 'definition-1', type: 'definition', question: 'not have', options: ['没有', '难过', '生气', '着急'], correctAnswer: '没有' };
const FILL = { id: 'sentence-1-1', type: 'fill_word', question: '我 ( méi ) 有钱。', options: [], correctAnswer: '没', reading: '我/wǒ 没有/méiyǒu 钱/qián 。', translation: 'I have no money.' };
const BY_PART = { ...FILL, part: PART };
const SENTENCE = { id: 'order-1', type: 'order', question: '', options: [], correctAnswer: ORDER.tiles.join(' '), order: ORDER };

/** 练习页。questions 是这个词的几道题 */
const practice = async questions => {
  mockQuestions.list = questions;
  const root = createRoot();
  roots.push(root);
  root.render(React.createElement(Exercise));
  await wait(120);
  return { ...screenOf(root), records: () => mockSaved, root };
};

/** 混合复习：真的控制器接假后端，一个词，题照给的来 */
const review = async (questions, extra = null) => {
  const time = fakeTime();
  const server = fakeServer(time, { 1: { remaining: { definition: 0, collocation: 0, fill_word: 1 } } });
  const { round } = server.api;
  server.api.round = async (...args) => {
    const payload = await round(...args);
    return { ...payload, data: payload.data.map(item => ({ ...item, extra, questions })) };
  };
  const page = await fakeDevice({ time, server }).open();
  const Page = () => {
    const [view, setView] = React.useState(page.round.getView());
    const [mode, setMode] = React.useState('write');
    const [notice, setNotice] = React.useState(null);
    React.useEffect(() => page.round.subscribe(() => setView(page.round.getView())), []);
    if (view.phase !== 'question') return null;
    return React.createElement(ReviewQuestion, {
      view, actions: page.round, word: null, fillMode: mode, onFillMode: setMode, exitLabel: 'Back', onExit: () => undefined, notice, onNotice: setNotice,
    });
  };
  const root = createRoot();
  roots.push(root);
  root.render(React.createElement(Page));
  await wait(120);
  return { ...screenOf(root), records: () => server.records, view: () => page.view(), root };
};

// 混合复习里填字题排在释义题后面：只给第一道
const both = describe.each([['练习页', practice], ['混合复习', questions => review(questions.slice(0, 1))]]);

both('%s：补部件', (_name, open) => {
  test('选部件、第一次选错划掉再选、选对：记的是整个字，选错记选了哪个部件', async () => {
    const page = await open([BY_PART, MEANING]);
    expect(page.options()).toEqual(['讠', '氵', '亻', '口']);
    expect(page.off('Check')).toBe(true);
    page.option('讠')();
    await wait();
    page.press('Check')();
    await wait();
    expect(page.says('Not quite. Try another one.')).toBe(true);
    page.option('讠')();
    await wait();
    expect(page.off('Check')).toBe(true);
    page.option('氵')();
    await wait();
    page.press('Check')();
    await wait();
    expect(page.records().map(({ userAnswer, questionType, isCorrect }) => [userAnswer, questionType, isCorrect])).toEqual([['[part 讠]', 'fill_word', false], ['没', 'fill_word', true]]);
    // 部件管什么写在面板里，答对了念出来
    expect(mockSheet.props).toMatchObject({ correct: true, about: PART.note, speak: true, wrongPick: '讠' });
    expect(mockSheet.props.fill).toBeUndefined();
  });

  test('改成手写：出手写格，判的是写的字；只管这一道', async () => {
    const page = await open([BY_PART, MEANING]);
    page.option('讠')();
    await wait();
    page.press('Write it instead')();
    await wait();
    expect(page.options()).toEqual([]);
    expect(page.has('Undo') && page.has('Type instead')).toBe(true);
    await write(20);
    page.press('Check')();
    await wait();
    expect(mockGrade.calls).toEqual([[20]]);
    expect(page.records().map(({ userAnswer }) => userAnswer)).toEqual(['没']);
    expect(mockSheet.props.about).toBeUndefined();
  });

  test('点了「Write it instead」和 Check 排在一起处理：不拿选的部件去判', async () => {
    const page = await open([BY_PART, MEANING]);
    page.option('讠')();
    await wait();
    const taps = [page.press('Write it instead'), page.press('Check')];
    taps.forEach(tap => tap());
    await wait();
    expect(page.records()).toHaveLength(0);
    expect(page.has('Undo')).toBe(true);
  });

  test('笔画取不到、部件画不出来：改成手写，说一声，不卡住', async () => {
    mockStrokes.state = 'fail';
    const page = await open([BY_PART, MEANING]);
    await wait(100);
    expect(page.says('The parts didn’t load, so write it instead.')).toBe(true);
    expect(page.has('Undo')).toBe(true);
    // 手写也判不了时还能打字
    mockPen.onBegin({ x: 10, y: 20, absoluteX: 10, absoluteY: 520 });
    mockPen.onFinalize({ x: 60, y: 20 }, true);
    await wait();
    page.press('Check')();
    await wait();
    expect(page.has('Write instead')).toBe(true);
    expect(page.says('Couldn’t check handwriting right now.')).toBe(true);
  });
});

both('%s：连词成句', (_name, open) => {
  const alone = open === practice;
  const start = async () => (alone ? practice([SENTENCE, MEANING]) : review([MEANING], { preferred: 'order', order: { id: 'order-1', type: 'order', stem: '', options: [], answer: ORDER.tiles.join(' '), order: ORDER } }));
  /** 混合复习里新题排在后面：先把前一道做掉 */
  const arrive = async page => {
    if (alone) return;
    page.option('没有')();
    await wait();
    page.press('Check')();
    await wait();
    page.press('Continue')();
    await wait();
  };
  const place = async (page, tiles) => {
    for (const tile of tiles) {
      page.tile(tile)();
      await wait(320);
    }
  };
  const orders = page => page.records().filter(({ questionType }) => questionType === 'order');

  test('点上去、点回来：从中间拿走留空位，下一块先补它；没排完不能交', async () => {
    const page = await start();
    await arrive(page);
    await place(page, ['我', '明天', '去']);
    expect(page.placed().sort()).toEqual(['去', '我', '明天'].sort());
    expect(page.off('Check')).toBe(true);
    await place(page, ['明天']);
    expect(page.gaps()).toBe(1);
    expect(page.off('Check')).toBe(true);
    await place(page, ['学校。']);
    expect(page.gaps()).toBe(0);
    page.press('Check')();
    await wait();
    // 学校。补在中间的空位里，还缺一块：交不出去
    expect(orders(page)).toHaveLength(0);
  });

  test('两下排在一起处理、刚挪走又点到它：不会又拿回来', async () => {
    const page = await start();
    await arrive(page);
    const taps = [page.tile('我'), page.tile('我')];
    taps.forEach(tap => tap());
    await wait(30);
    expect(page.placed()).toEqual(['我']);
    page.tile('我')();
    await wait(30);
    expect(page.placed()).toEqual(['我']);
    await wait(320);
    page.tile('我')();
    await wait();
    expect(page.placed()).toEqual([]);
  });

  test('放上最后一块马上点 Check：算上；连点只交一条', async () => {
    const page = await start();
    await arrive(page);
    await place(page, ['我', '明天', '去']);
    const taps = [page.tile('学校。'), page.press('Check'), page.press('Check')];
    taps.forEach(tap => tap());
    await wait();
    expect(orders(page).map(({ userAnswer, isCorrect }) => [userAnswer, isCorrect])).toEqual([['我 明天 去 学校。', true]]);
    expect(mockSheet.props).toMatchObject({ correct: true, speak: true, whole: { text: '我明天去学校。', another: false } });
    // 排完了念一遍整句
    expect(mockSaid).toContain('我明天去学校。');
  });

  test('排错：只有位置不对的标红、留在原处，放一遍整句；照样再交不收，挪开就不红，改对了能交', async () => {
    const page = await start();
    await arrive(page);
    await place(page, ['我', '明天', '学校。', '去']);
    page.press('Check')();
    await wait();
    expect(page.says('Not quite. Move the red words.')).toBe(true);
    expect(page.says('The other words are in the right place.')).toBe(true);
    expect(page.wrongTiles().sort()).toEqual(['去', '学校。'].sort());
    expect(page.placed()).toHaveLength(4);
    expect(audio('Play the sentence')).toMatchObject({ autoPlay: true, audioUrl: 'a.mp3' });
    expect(page.off('Check')).toBe(true);
    page.press('Check')();
    await wait();
    expect(orders(page)).toHaveLength(1);
    await place(page, ['学校。', '去']);
    expect(page.wrongTiles()).toEqual([]);
    expect(page.says('Now fill in the rest.')).toBe(true);
    await place(page, ['去', '学校。']);
    expect(page.says('Now check it again.')).toBe(true);
    // 末尾拿走一块不留空位，也不算排满；全拿走就从头再来
    await place(page, ['学校。']);
    expect(page.says('Now fill in the rest.')).toBe(true);
    await place(page, ['去', '明天', '我']);
    expect(page.says('Not quite. Try again.')).toBe(true);
    await place(page, ['我', '明天', '去', '学校。']);
    page.press('Check')();
    await wait();
    expect(orders(page).map(({ userAnswer }) => userAnswer)).toEqual(['我 明天 学校。 去', '我 明天 去 学校。']);
  });

  test('另一种也对的顺序：算对，面板里说一声', async () => {
    const page = await start();
    await arrive(page);
    await place(page, ['明天', '我', '去', '学校。']);
    page.press('Check')();
    await wait();
    expect(mockSheet.props).toMatchObject({ correct: true, whole: { another: true } });
  });

  test('点了 Check 以后碰到的词块不算：面板里、判的是同一份', async () => {
    const page = await start();
    await arrive(page);
    await place(page, ['我', '明天', '去', '学校。']);
    const taps = [page.press('Check'), page.tile('我')];
    taps.forEach(tap => tap());
    await wait(320);
    expect(page.placed()).toEqual([]);
    expect(orders(page).map(({ userAnswer }) => userAnswer)).toEqual(['我 明天 去 学校。']);
    expect(page.gaps()).toBe(0);
  });
});

both('%s：想不起来', (_name, open) => {
  const start = async () => {
    // 练过的词默写
    mockNet.nextReview = '2026-12-20 20:00:00';
    return open([FILL, MEANING]);
  };

  test('记一次错，不看结果，直接照着写；照着写对不再进错，最后还考', async () => {
    const page = await start();
    expect(page.has('Show me')).toBe(true);
    page.press('Show me')();
    await wait();
    expect(mockSheet.props).toBeNull();
    expect(mockCard.props).toMatchObject({ copying: true });
    expect(page.has('Show me')).toBe(false);
    expect(page.records().map(({ userAnswer, isCorrect }) => [userAnswer, isCorrect])).toEqual([['[show me]', false]]);
    await write(20);
    page.press('Check')();
    await wait();
    expect(page.records().map(({ userAnswer, attemptCount }) => [userAnswer, attemptCount])).toEqual([['[show me]', 1], ['没', 2]]);
    expect(mockSheet.props).toMatchObject({ correct: true, comesBack: true });
  });

  test('连点、和 Check 排在一起处理：只记一次', async () => {
    const page = await start();
    await write(20);
    const taps = [page.press('Show me'), page.press('Show me'), page.press('Check')];
    taps.forEach(tap => tap());
    await wait();
    taps[0]();
    await wait();
    expect(page.records().map(({ userAnswer }) => userAnswer)).toEqual(['[show me]']);
    expect(mockGrade.calls).toEqual([]);
  });

  test('正写着一笔时点它：那一笔不留到照着写的那张上', async () => {
    const page = await start();
    mockPen.onBegin({ x: 10, y: 20, absoluteX: 10, absoluteY: 520 });
    page.press('Show me')();
    setTimeout(() => mockPen.onFinalize({ x: 60, y: 20 }, true), 0);
    await wait();
    page.press('Check')();
    await wait();
    expect(mockGrade.calls).toEqual([]);
    await write(80);
    page.press('Check')();
    await wait();
    expect(mockGrade.calls).toEqual([[80]]);
  });

  test('同一处连点的第二下落在挪过来的按钮上：不变成打字；别处点的照常', async () => {
    const page = await start();
    page.press('Show me', { pageX: 200, pageY: 600 })();
    await wait(30);
    page.press('Type instead', { pageX: 204, pageY: 602 })();
    await wait(30);
    expect(page.has('Undo')).toBe(true);
    page.press('Type instead', { pageX: 80, pageY: 602 })();
    await wait(30);
    expect(page.has('Write instead')).toBe(true);
  });
});

describe('练习页：听音', () => {
  test('录音只自动放一遍；答对、往下、最后重考，每次出题只出来一次', async () => {
    const page = await practice([LISTEN, MEANING]);
    expect(mockCard.props.title).toBe('Which word do you hear?');
    expect(mockAudio.mounts).toEqual(['Play the word auto']);
    expect(audio('Play the word')).toMatchObject({ recordedOnly: true, audioUrl: 'listen.mp3' });
    audio('Play the word').onPlay();
    await wait();
    expect(page.says('Tap to hear it again')).toBe(true);
    page.option('朋友')();
    await wait();
    page.press('Check')();
    await wait();
    page.option('没有')();
    await wait();
    page.press('Check')();
    await wait();
    expect(mockSheet.props).toMatchObject({ correct: true, comesBack: true });
    // 上报带着当时的选项和选的那个；第一次选错写出它的拼音
    expect(page.records()[0]).toMatchObject({ questionType: 'listen', userAnswer: '朋友', extra: { selectedAnswer: '朋友', options: LISTEN.options } });
    expect(mockAudio.mounts.filter(label => label === 'Play the word auto')).toHaveLength(1);
    page.press('Continue')();
    await wait();
    expect(mockAudio.mounts.filter(label => label === 'Play the word auto')).toHaveLength(1);
  });

  test('一次都没出过声就放不出来：去掉这道，在下一道下面说一声；不记作答', async () => {
    const page = await practice([LISTEN, MEANING, FILL]);
    audio('Play the word').onError(new Error('offline'));
    await wait();
    expect(page.options()).toEqual(MEANING.options);
    expect(page.says('The recording didn’t play, so we skipped that question.')).toBe(true);
    expect(page.records()).toHaveLength(0);
    // 只是录音放不出来，不是不方便听：以后照样出
    expect(quiet.isQuiet()).toBe(false);
    page.option('没有')();
    await wait();
    page.press('Check')();
    await wait();
    page.press('Continue')();
    await wait();
    expect(page.has('Undo')).toBe(true);
    expect(page.says('we skipped that question')).toBe(false);
  });

  test('听到过以后再放不出来：题还在，照常答', async () => {
    const page = await practice([LISTEN, MEANING]);
    audio('Play the word').onPlay();
    await wait();
    audio('Play the word').onError(new Error('offline'));
    await wait();
    expect(page.options()).toEqual(LISTEN.options);
  });

  test('切走了、没出声：等他自己点，不当成放不出来', async () => {
    const page = await practice([LISTEN, MEANING]);
    audio('Play the word').onBlocked();
    await wait();
    expect(page.says('Tap to listen')).toBe(true);
    expect(page.options()).toEqual(LISTEN.options);
  });

  describe('现在不方便听', () => {
    test('录音放不出来和「听不了」同时来、连点：只去掉一道，进度条少一段', async () => {
      const page = await practice([LISTEN, MEANING, FILL]);
      const taps = [page.press('I can’t listen right now'), page.press('I can’t listen right now')];
      const failed = audio('Play the word').onError;
      taps.forEach(tap => tap());
      failed(new Error('offline'));
      await wait();
      expect(page.options()).toEqual(MEANING.options);
      expect(page.says('we skipped that question')).toBe(false);
      expect(page.records()).toHaveLength(0);
      expect(quiet.isQuiet()).toBe(true);
    });

    test('说过以后：取题时告诉后端；旧后端照样给了听音题，自己去掉；只有听音题的词照样出', async () => {
      expect(quiet.isQuiet()).toBe(true);
      let page = await practice([LISTEN, MEANING]);
      expect(mockNet.asked).toEqual([{ limit: 5, options: 4, quiet: true }]);
      expect(page.options()).toEqual(MEANING.options);
      page = await practice([LISTEN]);
      expect(page.options()).toEqual(LISTEN.options);
    });

    test('排错以后也不放整句，不出喇叭', async () => {
      const page = await practice([SENTENCE, MEANING]);
      for (const tile of ['学校。', '去', '明天', '我']) {
        page.tile(tile)();
        await wait(20);
      }
      page.press('Check')();
      await wait();
      expect(page.says('Not quite.')).toBe(true);
      expect(audio('Play the sentence')).toBeUndefined();
    });
  });
});

describe('练习页：听音题最后重考', () => {
  /** 听音选错、第二题答对，走到最后的重考 */
  const toRepeat = async () => {
    const page = await practice([LISTEN, MEANING]);
    const answer = async text => { page.option(text)(); await wait(); page.press('Check')(); await wait(); };
    await answer('朋友');
    await answer('没有');
    page.press('Continue')();
    await wait();
    await answer('没有');
    page.press('Continue')();
    await wait();
    expect(page.options().sort()).toEqual([...LISTEN.options].sort());
    return page;
  };
  /** 说过听不了以后这次打开期间不再出：这一组要听音题，先当没说过 */
  beforeEach(() => { jest.spyOn(quiet, 'isQuiet').mockReturnValue(false); });

  test('又放不出来：当看过了，直接收尾', async () => {
    await toRepeat();
    audio('Play the word').onError(new Error('offline'));
    await wait(120);
    expect(mockSummary.props.result.firstTries).toEqual([false, true]);
    // 小结里拿到的是原题，合成一行时才分得清考的是听音
    expect(mockSummary.props.result.missed.map(({ type }) => type)).toEqual(['listen']);
  });

  test('没存上：在底栏说、在底栏再试；再试存上了就到小结', async () => {
    const page = await toRepeat();
    mockNet.saves = false;
    // 前面有一条没存上
    page.option('朋友')();
    await wait();
    page.press('Check')();
    await wait();
    page.press('I can’t listen right now')();
    await wait(120);
    expect(page.says('Couldn’t save your answers.')).toBe(true);
    expect(page.has('Try again') && !page.has('Check')).toBe(true);
    expect(mockSummary.props).toBeNull();
    mockNet.saves = true;
    page.press('Try again')();
    await wait(120);
    expect(mockSummary.props).not.toBeNull();
  });
});

describe('练习页：第一次练习照着描', () => {
  test('没练过的词照着描，没有 Show me；写错再写还是描；练完清掉', async () => {
    const page = await practice([FILL]);
    expect(mockCard.props).toMatchObject({ tracing: true, copying: false });
    expect(page.has('Show me')).toBe(false);
    expect([...mockDisk.values()]).toEqual(['guest_a:1']);
    mockGrade.correct = false;
    await write(20);
    page.press('Check')();
    await wait();
    page.press('Write it again')();
    await wait();
    expect(mockCard.props).toMatchObject({ tracing: true, copying: false });
  });

  test('练了一半被收掉、前几题已经排了复习，再打开：还是描', async () => {
    await practice([FILL]);
    mockNet.nextReview = '2026-12-26 20:00:00';
    await practice([FILL]);
    expect(mockCard.props.tracing).toBe(true);
  });

  test('练过的、查不到练没练过的、复习里的：默写', async () => {
    mockNet.nextReview = '2026-12-26 20:00:00';
    let page = await practice([FILL]);
    expect(mockCard.props.tracing).toBe(false);
    expect(page.has('Show me')).toBe(true);
    mockNet.nextReview = null;
    mockSession.session = { wordId: 1, word: '没有', reviewMode: 'due' };
    page = await practice([FILL]);
    expect(mockCard.props.tracing).toBe(false);
  });

  test('三、四级的填字题照旧：不描，没有 Show me', async () => {
    const { reading, translation, ...plain } = FILL;
    const page = await practice([{ ...plain, question: '我 ( ) 有钱。' }]);
    expect(mockCard.props).toMatchObject({ tracing: false, beginner: false });
    expect(page.has('Show me')).toBe(false);
    expect(mockDisk.size).toBe(0);
    expect(reading && translation).toBeTruthy();
  });
});

test('练习页：部件画不出来的那道最后重考，一出来就知道画不出来：还是改成手写，不卡在空格子上', async () => {
  mockStrokes.state = 'fail';
  const page = await practice([BY_PART, MEANING]);
  await wait(100);
  page.press('Type instead')();
  await wait();
  const input = page.root.container.queryAll(({ props }) => props.accessibilityLabel === 'Type the missing character')[0];
  input.props.onChangeText('错');
  await wait();
  page.press('Check')();
  await wait();
  page.press('Continue')();
  await wait();
  page.option('没有')();
  await wait();
  page.press('Check')();
  await wait();
  page.press('Continue')();
  await wait(100);
  expect(page.options()).toEqual([]);
  expect(page.says('The parts didn’t load, so write it instead.')).toBe(true);
  expect(page.has('Undo')).toBe(true);
});

test('练习页：不认识的题型去掉，后面的照做', async () => {
  const page = await practice([{ id: 'x-1', type: 'dialogue', question: '', options: [], correctAnswer: '' }, MEANING]);
  expect(page.options()).toEqual(MEANING.options);
});

test('练习页：「Write it instead」换上手写格，同一处连点的第二下不留墨点；马上在那里写开的照算', async () => {
  const page = await practice([BY_PART, MEANING]);
  page.press('Write it instead', { pageX: 180, pageY: 520 })();
  await wait(30);
  mockPen.onBegin({ x: 100, y: 100, absoluteX: 182, absoluteY: 523 });
  mockPen.onFinalize({ x: 101, y: 102 }, true);
  await wait(30);
  expect(page.off('Check')).toBe(true);
  mockPen.onBegin({ x: 100, y: 100, absoluteX: 182, absoluteY: 523 });
  mockPen.onUpdate({ x: 140, y: 120 });
  mockPen.onFinalize({ x: 170, y: 140 }, true);
  await wait(30);
  expect(page.off('Check')).toBe(false);
});

/** 在手写格里照标准笔画把这个字写一遍。格子 240 见方，hanzi-writer 的数据 1024 见方、y 朝上 */
const writeCharacter = async char => {
  for (const median of require(`../../../assets/hanzi-data/${char}.json`).medians) {
    const [first, ...rest] = median.map(([x, y]) => ({ x: 20 + x * 0.19, y: 20 + (900 - y) * 0.19 }));
    mockPen.onBegin({ ...first, absoluteX: first.x, absoluteY: 500 + first.y });
    rest.forEach(point => mockPen.onUpdate(point));
    mockPen.onFinalize(rest[rest.length - 1], true);
  }
  await wait();
};

both('%s：写成形近的另一个字', (_name, open) => {
  // 三、四级：没有拼音
  const HUNDRED = { id: 'sentence-1-1', type: 'fill_word', question: '一 (  ) 块钱', options: [], correctAnswer: '百' };
  const BAI = { ...HUNDRED, question: '一 ( bǎi ) 块钱', reading: '一/yì 百/bǎi 块/kuài 钱/qián' };
  const answers = page => page.records().map(({ userAnswer, isCorrect }) => [userAnswer, isCorrect]);
  const WROTE_BAI = '[handwriting 5/6 strokes, 0 extra, like 白]';
  beforeEach(() => {
    mockStrokes.state = 'real';
    mockGrade.real = true;
    // 练过的词默写
    mockNet.nextReview = '2026-12-20 20:00:00';
  });
  const check = async (page, ms) => {
    page.press('Check')();
    await wait(ms);
  };

  test('三、四级：百写成白判错，说写的是哪个；照着再写还写成白也判错，写对了判对；题目一出来就取着笔画', async () => {
    const page = await open([HUNDRED, MEANING]);
    expect(mockStrokes.asked).toEqual(expect.arrayContaining(['百', '白']));
    await writeCharacter('白');
    await check(page);
    expect(mockSheet.props).toMatchObject({ correct: false, comesBack: true });
    expect(mockSheet.props.fill.instead).toEqual({ wrote: { char: '白', pinyin: 'bái', meaning: 'white' }, answer: { char: '百' } });
    for (const [char, correct] of [['白', false], ['百', true]]) {
      if (mockSheet.props) page.press('Write it again')();
      await wait();
      expect(mockCard.props.copying).toBe(true);
      await writeCharacter(char);
      await check(page);
      expect(mockSheet.props.correct).toBe(correct);
      expect(mockSheet.props.fill.instead?.wrote.char).toBe(correct ? undefined : '白');
    }
    expect(answers(page)).toEqual([[WROTE_BAI, false], [WROTE_BAI, false], ['百', true]]);
  });

  test('一、二级：「Show me」以后照着写也一样判，要写的字带上意思', async () => {
    const page = await open([BAI, MEANING]);
    page.press('Show me')();
    await wait();
    await writeCharacter('白');
    await check(page);
    expect(mockSheet.props).toMatchObject({ correct: false, fill: { instead: { wrote: { char: '白' }, answer: { char: '百', pinyin: 'bǎi', meaning: 'hundred' } } } });
    expect(answers(page)).toEqual([['[show me]', false], [WROTE_BAI, false]]);
  });

  test('写对的不受影响；形近字的笔画取不到：按写对算', async () => {
    let page = await open([HUNDRED, MEANING]);
    await writeCharacter('百');
    await check(page);
    expect(answers(page)).toEqual([['百', true]]);
    mockSaved.length = 0;
    mockStrokes.missing = '白';
    page = await open([HUNDRED, MEANING]);
    await writeCharacter('白');
    await check(page);
    expect(answers(page)).toEqual([['百', true]]);
    expect(mockSheet.props.correct).toBe(true);
  });

  test('形近字的笔画一直不来：等不到一秒就按写对算；等的时候连点 Check、又写了一笔都不算', async () => {
    mockStrokes.late = '白';
    const page = await open([HUNDRED, MEANING]);
    await writeCharacter('白');
    await check(page, 100);
    expect(answers(page)).toEqual([]);
    page.press('Check')();
    await write(200);
    await wait(900);
    expect(answers(page)).toEqual([['百', true]]);
    expect(mockSheet.props).toMatchObject({ correct: true, fill: { strokes: { length: 5 } } });
  });

  test('等的时候离开了这一页：不记作答', async () => {
    mockStrokes.late = '白';
    const page = await open([HUNDRED, MEANING]);
    await writeCharacter('白');
    await check(page, 100);
    page.root.unmount();
    roots = roots.filter(root => root !== page.root);
    await wait(900);
    expect(answers(page)).toEqual([]);
  });

  test('判的时候出了错：Check 不锁住，改成打字，说一声', async () => {
    const page = await open([HUNDRED, MEANING]);
    await writeCharacter('百');
    mockGrade.broken = true;
    await check(page);
    expect(answers(page)).toEqual([]);
    expect(page.says('Couldn’t check handwriting right now.')).toBe(true);
    page.press('Write instead')();
    await wait();
    mockGrade.broken = false;
    await check(page);
    expect(answers(page)).toEqual([['百', true]]);
  });

  test('补部件改成手写：没取到的笔画再取一次', async () => {
    const page = await open([{ ...BY_PART, correctAnswer: '百' }, MEANING]);
    expect(mockStrokes.asked).toContain('白');
    mockStrokes.asked = [];
    page.press('Write it instead')();
    await wait();
    expect(mockStrokes.asked).toEqual(expect.arrayContaining(['百', '白']));
  });
});

test('练习页：最后重考写成形近字也判错，写对了才算；第一次练习照着描也一样', async () => {
  mockStrokes.state = 'real';
  mockGrade.real = true;
  const page = await practice([{ id: 'sentence-1-1', type: 'fill_word', question: '一 ( bǎi ) 块钱', options: [], correctAnswer: '百', reading: '一/yì 百/bǎi 块/kuài 钱/qián' }]);
  expect(mockCard.props.tracing).toBe(true);
  for (const char of ['白', '白', '百']) {
    await writeCharacter(char);
    page.press('Check')();
    await wait();
    expect(mockSheet.props).toMatchObject({ correct: char === '百' });
    expect(mockSheet.props.fill.instead?.wrote.char).toBe(char === '百' ? undefined : '白');
    // 描错了直接往下：最后重考那道写错了再写一遍
    page.press(mockSaved.length === 2 ? 'Write it again' : 'Continue')();
    await wait(100);
  }
  expect(mockSaved.map(({ isCorrect }) => isCorrect)).toEqual([false, false, true]);
  expect(mockSummary.props).not.toBeNull();
});
