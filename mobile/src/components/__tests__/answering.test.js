// 手机忙的时候，点按、打的字、写的笔画攒在一起处理，处理的时候屏幕还是上一次画的。
// 练习页、混合复习的真页面各走一遍：交上去的都是点下去那一刻的，不丢、不交两条、不替学习者交
/* global jest, test, expect, describe, beforeEach, afterEach */
const mockPen = {};
jest.mock('react-native-gesture-handler', () => {
  const pan = new Proxy({}, { get: (_, key) => value => { mockPen[key] = value; return pan; } });
  return { Gesture: { Pan: () => pan }, GestureDetector: ({ children }) => children };
});
jest.mock('react-native-svg', () => ({ __esModule: true, default: 'Svg', Circle: 'Circle', ClipPath: 'ClipPath', Defs: 'Defs', G: 'G', Line: 'Line', Path: 'Path', Rect: 'Rect' }));
jest.mock('@react-native-async-storage/async-storage', () => ({ __esModule: true, default: { getItem: async () => null, setItem: async () => undefined } }));
jest.mock('@/lib/storage', () => ({ withStorageRetry: run => run(), getLocal: async () => null, setLocal: async () => undefined, getLocalWithRetry: async () => null, setLocalWithRetry: async () => undefined }));
jest.mock('@/lib/exercise/fillMode', () => ({ preferredFillMode: () => 'write', rememberFillMode: () => undefined }));
jest.mock('@/lib/haptics', () => ({ hapticLight: jest.fn(), hapticSelection: jest.fn(), hapticSuccess: jest.fn(), hapticError: jest.fn(), hapticWarning: jest.fn() }));
jest.mock('@/lib/announce', () => ({ announce: () => () => undefined }));
jest.mock('@/lib/expiredPrompt', () => ({ isExpiredPromptVisible: () => false, addBackListener: () => ({ remove: () => undefined }) }));
// 连点、换按钮的保护另有测试（useTapSettle.test.ts）
jest.mock('@/hooks/useTapSettle', () => ({ useCarriedTapGuard: () => run => run, useTapSettle: () => run => run }));
// 判手写：记下判的是哪几笔，一律算对
const mockGraded = [];
jest.mock('@/lib/strokeData', () => ({ loadCharacterData: async () => ({}) }));
jest.mock('@/lib/exercise/bundledStrokes', () => ({ bundledStrokes: () => null }));
jest.mock('@/lib/handwriting', () => ({
  ...jest.requireActual('@/lib/handwriting'),
  gradeMended: () => null,
  gradeAsWritten: strokes => { mockGraded.push(strokes.map(stroke => stroke[0][1])); return { correct: true, matched: 1, expected: 1, extra: 0 }; },
}));

// 只留和作答有关的：外壳照原样摆出里面的东西，结果面板记下收到什么
const mockSheet = { props: null };
const mockShell = names => function Shell({ children, ...props }) {
  const React = require('react');
  return React.createElement(React.Fragment, null, ...names.map((name, i) => React.createElement(React.Fragment, { key: i }, props[name])), children);
};
jest.mock('@/components/Screen', () => ({ __esModule: true, default: mockShell(['nav', 'sheet', 'footer']) }));
jest.mock('@/components/exercise/QuestionCard', () => ({ __esModule: true, default: mockShell([]) }));
jest.mock('@/components/exercise/PracticeNav', () => ({ __esModule: true, default: () => null }));
jest.mock('@/components/exercise/AnswerSheet', () => ({ __esModule: true, default: props => { mockSheet.props = props; return null; } }));
jest.mock('@/components/exercise/PracticeSummary', () => ({ __esModule: true, default: () => null }));
jest.mock('@/components/exercise/OptionNote', () => ({ wrongOption: () => null, spokenNote: () => '', OptionNote: () => null }));
jest.mock('@/components/review/ExtraStem', () => ({ ListenStem: () => null, MeaningStem: () => null }));
jest.mock('@/components/AudioPlayer', () => ({ __esModule: true, default: () => null }));
jest.mock('@/components/NoticeLine', () => ({ __esModule: true, default: () => null, InfoLine: () => null }));
jest.mock('@/components/Icon', () => ({ __esModule: true, default: () => null }));
jest.mock('@/components/NavBar', () => ({ __esModule: true, default: () => null, NavIconButton: () => null }));
jest.mock('@/components/LoadState', () => ({ LoadError: () => null, Loading: () => null }));
jest.mock('react-native-reanimated', () => ({ __esModule: true, default: { View: 'View' }, ZoomIn: { springify: () => undefined }, LinearTransition: { duration: () => undefined } }));

// 练习页的外部：身份、学习位置、记时间、取题、存作答
const mockSaved = [];
const mockQuestions = { list: [] };
jest.mock('expo-router', () => ({
  router: { replace: jest.fn() },
  useFocusEffect: run => require('react').useEffect(run, [run]),
}));
jest.mock('@/context/LearningContext', () => ({ useLearningContext: () => ({ userId: 'guest_a' }) }));
const mockSession = {
  session: { wordId: 1, word: '高兴' }, hydrated: true, restored: true, serverStateLoaded: true,
  updateSession: () => undefined, noteUserActivity: () => undefined,
};
jest.mock('@/context/LearningSessionContext', () => ({
  useNoteUserActivity: () => () => undefined, useLearningSession: () => mockSession, useFollowingAway: () => false, useStudyingMark: () => undefined,
  reviewedToday: () => [], todayReviewKey: () => '2026-12-25',
}));
const mockTimer = { hesitations: 0 };
const mockTracking = {
  exerciseTimer: {
    getHesitationCount: () => mockTimer.hesitations, recordHesitation: () => { mockTimer.hesitations += 1; }, startTimer: () => { mockTimer.hesitations = 0; },
    startTime: new Date(), submitAnswer: () => undefined, getActiveSeconds: () => 3, excludeSince: () => undefined,
  },
  trackEvent: () => undefined, endSession: async () => undefined,
  persistExercise: async record => { mockSaved.push(record); return true; }, trackExercise: async () => 'saved',
};
jest.mock('@/hooks/useTimeTracking', () => ({ useComprehensiveTracking: () => mockTracking }));
jest.mock('@/hooks/useWordData', () => ({ useWordData: () => ({ word: null }) }));
jest.mock('@/lib/answerOutbox', () => ({ flushOutbox: async () => undefined, recordOutcome: () => undefined }));
jest.mock('@/lib/authClient', () => ({ authenticatedFetch: async () => ({}), authenticatedGet: async () => ({}) }));
jest.mock('@/lib/apiClient', () => ({ fetchWordExercises: async () => ({ wordId: 1, word: '高兴', questions: mockQuestions.list }) }));

const React = require('react');
const { createRoot } = require('test-renderer');
const Exercise = require('../../app/exercise').default;
const ReviewQuestion = require('../review/ReviewQuestion').default;
const { fakeDevice, fakeServer, fakeTime, play } = require('../../lib/reviewRound/__fixtures__/env');

// 不用 act：它会把先后顺序揉在一起，看不出谁先谁后
beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = false;
  mockSaved.length = 0;
  mockGraded.length = 0;
  mockTimer.hesitations = 0;
  mockSheet.props = null;
});
afterEach(() => { globalThis.IS_REACT_ACT_ENVIRONMENT = true; });
/** 等一会儿，再把已经排着的都做完：机器忙的时候，光等时间不够它画出来 */
const wait = async (ms = 100) => {
  await new Promise(resolve => setTimeout(resolve, ms));
  for (let i = 0; i < 30; i += 1) await new Promise(resolve => setImmediate(resolve));
};

/** 屏幕上现在的按钮、选项、输入框。点的都是取出来那一刻画着的，手机忙的时候就是这样 */
const screenOf = root => {
  const all = () => root.container.queryAll(() => true);
  const by = (match, what) => {
    const node = all().find(({ props }) => match(props));
    if (!node) throw new Error(`not on screen: ${what}`);
    return node;
  };
  const press = node => () => {
    // Pressable 停用时不收点击
    if (node.props.onClick && !(node.props.focusable === false && node.props.accessibilityState?.disabled === undefined)) node.props.onClick({ stopPropagation: () => undefined, nativeEvent: {} });
  };
  const textOf = node => node.queryAll(() => true).flatMap(item => item.children ?? []).filter(child => typeof child === 'string' || child?.text).map(child => child.text ?? child);
  return {
    has: title => all().some(({ props }) => props.accessibilityLabel === title),
    button: title => press(by(props => props.accessibilityRole === 'button' && props.accessibilityLabel === title, title)),
    tool: title => press(all().find(node => node.props.accessibilityRole === 'button' && !node.props.accessibilityLabel && textOf(node).includes(title))),
    option: text => press(by(props => props.accessibilityRole === 'radio' && String(props.accessibilityLabel).startsWith(text), text)),
    /** 手指按下选项，返回抬手：按下以后屏幕变了，抬手时用的是新画的那一份 */
    hold: text => {
      const tile = () => by(props => props.accessibilityRole === 'radio' && String(props.accessibilityLabel).startsWith(text), text).props;
      const event = { persist: () => undefined, stopPropagation: () => undefined, currentTarget: { measure: () => undefined }, nativeEvent: { pageX: 0, pageY: 0, timestamp: 0 } };
      tile().onResponderGrant(event);
      return () => tile().onResponderRelease(event);
    },
    /** 选中的那一项 */
    chosen: () => all().filter(({ props }) => props.accessibilityRole === 'radio' && (props.accessibilityState?.checked || props.accessibilityState?.selected)).map(({ props }) => props.accessibilityLabel.split(',')[0]),
    input: () => by(props => props.accessibilityLabel === 'Type the missing character', 'input').props,
  };
};

/** 写一笔，起点的 y 就是它的名字。落笔当场处理，「抬笔」排在后面的点按之后 */
const write = y => {
  mockPen.onBegin({ x: 10, y });
  setTimeout(() => mockPen.onFinalize({ x: 60, y }, true), 0);
};
/** 平常写一笔：处理完、画出来 */
const written = async y => { write(y); await wait(); };

const CHOICE = { id: 'definition-1', type: 'definition', question: 'happy', options: ['高兴', '难过', '生气', '着急'], correctAnswer: '高兴' };
const FILL = { id: 'sentence-1-1', type: 'fill_word', question: '我很高____。', options: [], correctAnswer: '兴' };

/** 练习页：sent() 是存下的作答 */
const exercisePage = async question => {
  mockQuestions.list = [question, { ...CHOICE, id: 'definition-2' }];
  const root = createRoot();
  root.render(React.createElement(Exercise));
  await wait(200);
  return { ...screenOf(root), sent: () => mockSaved.map(({ userAnswer }) => userAnswer), records: () => mockSaved, revealed: () => mockSheet.props };
};

/** 混合复习：真的控制器接假后端，只有一个词、一道题 */
const reviewPage = async question => {
  const time = fakeTime();
  const type = question.type;
  const server = fakeServer(time, { 1: { remaining: { definition: 0, collocation: 0, fill_word: 0, [type]: 1 } } });
  const { round } = server.api;
  server.api.round = async (...args) => {
    const payload = await round(...args);
    return { ...payload, data: payload.data.map(item => ({ ...item, extra: null, questions: [question] })) };
  };
  const page = await fakeDevice({ time, server }).open();
  const Page = () => {
    const [view, setView] = React.useState(page.round.getView());
    const [mode, setMode] = React.useState('write');
    React.useEffect(() => page.round.subscribe(() => setView(page.round.getView())), []);
    if (view.phase !== 'question') return null;
    return React.createElement(ReviewQuestion, {
      view, actions: page.round, word: null, fillMode: mode, onFillMode: setMode, exitLabel: 'Back', onExit: () => undefined, notice: null, onNotice: () => undefined,
    });
  };
  const root = createRoot();
  root.render(React.createElement(Page));
  await wait(200);
  return { ...screenOf(root), sent: () => server.records.map(({ userAnswer }) => userAnswer), records: () => server.records, revealed: () => mockSheet.props };
};

describe.each([['练习页', exercisePage], ['混合复习', reviewPage]])('%s', (_name, open) => {
  test('选一项马上点 Check：交刚选的', async () => {
    const page = await open(CHOICE);
    const taps = [page.option('高兴'), page.button('Check')];
    taps.forEach(tap => tap());
    await wait();
    expect(page.sent()).toEqual(['高兴']);
  });

  test('已经选了一项，改选另一项马上点 Check：交改选的', async () => {
    const page = await open(CHOICE);
    page.option('难过')();
    await wait();
    const taps = [page.option('高兴'), page.button('Check')];
    taps.forEach(tap => tap());
    await wait();
    expect(page.sent()).toEqual(['高兴']);
    expect(page.records()[0].hesitationCount).toBe(1);
  });

  test('改选、又选回来，马上点 Check：交最后选的，改了几次也记得对', async () => {
    const page = await open(CHOICE);
    page.option('高兴')();
    await wait();
    const taps = [page.option('难过'), page.option('高兴'), page.button('Check')];
    taps.forEach(tap => tap());
    await wait();
    expect(page.sent()).toEqual(['高兴']);
    expect(page.records()[0].hesitationCount).toBe(2);
  });

  test('点 Check 以后又碰到别的选项：交点 Check 那一刻的；连点 Check 只交一条', async () => {
    const page = await open(CHOICE);
    page.option('高兴')();
    await wait();
    const taps = [page.button('Check'), page.option('难过'), page.button('Check')];
    taps.forEach(tap => tap());
    await wait();
    expect(page.sent()).toEqual(['高兴']);
    expect(page.revealed().correct).toBe(true);
  });

  test('没选就点 Check：不交，之后再选也不会自己交上去', async () => {
    const page = await open(CHOICE);
    const taps = [page.button('Check'), page.option('高兴')];
    taps.forEach(tap => tap());
    await wait();
    expect(page.sent()).toEqual([]);
  });

  test('第一次选错，连点的第二下 Check 不算；再选了也要自己点', async () => {
    const page = await open(CHOICE);
    page.option('难过')();
    await wait();
    const taps = [page.button('Check'), page.button('Check')];
    taps.forEach(tap => tap());
    await wait();
    page.option('高兴')();
    await wait();
    expect(page.sent()).toEqual(['难过']);
    page.button('Check')();
    await wait();
    expect(page.sent()).toEqual(['难过', '高兴']);
  });

  test('选错点了 Check，手指又按在刚划掉的那一项上：不会重新选上', async () => {
    const page = await open(CHOICE);
    const lift = page.hold('难过');
    lift();
    await wait();
    const check = page.button('Check');
    const again = page.hold('难过');
    check();
    await wait();
    expect(page.sent()).toEqual(['难过']);
    again();
    await wait();
    expect(page.chosen()).toEqual([]);
    // 按别的照常选上
    page.hold('高兴')();
    await wait();
    expect(page.chosen()).toEqual(['高兴']);
  });

  test('写完最后一笔马上点 Check：最后一笔也算，连点只交一条', async () => {
    const page = await open(FILL);
    await written(20);
    const check = page.button('Check');
    write(40);
    check();
    check();
    await wait();
    expect(mockGraded).toEqual([[20, 40]]);
    expect(page.sent()).toEqual(['兴']);
    expect(page.revealed().fill.strokes).toHaveLength(2);
  });

  test('只写一笔就点 Check：不用再点一次', async () => {
    const page = await open(FILL);
    const check = page.button('Check');
    write(20);
    check();
    await wait();
    expect(mockGraded).toEqual([[20]]);
    expect(page.sent()).toEqual(['兴']);
  });

  test('写完马上点 Undo：撤的是刚写的，前面的还在', async () => {
    const page = await open(FILL);
    await written(20);
    const undo = page.tool('Undo');
    write(40);
    undo();
    await wait();
    page.button('Check')();
    await wait();
    expect(mockGraded).toEqual([[20]]);
  });

  test('点了 Undo 马上又写：撤的是前一笔，新写的不丢', async () => {
    const page = await open(FILL);
    await written(20);
    await written(40);
    page.tool('Undo')();
    write(60);
    await wait();
    page.button('Check')();
    await wait();
    expect(mockGraded).toEqual([[20, 60]]);
  });

  test('最后一笔的落笔也排在 Check 后面、那时格子已经画成锁着：照样算上；判完以后写的不算', async () => {
    const page = await open(FILL);
    await written(20);
    const check = page.button('Check');
    // 手势事件已经在队里，Check 先处理
    setTimeout(() => {
      mockPen.onBegin({ x: 10, y: 40 });
      mockPen.onFinalize({ x: 60, y: 40 }, true);
    }, 0);
    check();
    await wait();
    expect(mockGraded).toEqual([[20, 40]]);
    mockPen.onBegin({ x: 10, y: 60 });
    mockPen.onFinalize({ x: 60, y: 60 }, true);
    await wait();
    expect(page.revealed().fill.strokes.map(stroke => stroke[0][1])).toEqual([20, 40]);
  });

  test('写完马上点 Clear、再点 Check：一笔不剩，不交；点了 Clear 马上又写的不丢', async () => {
    const page = await open(FILL);
    await written(20);
    let [clear, check] = [page.tool('Clear'), page.button('Check')];
    write(40);
    clear();
    check();
    await wait();
    expect(mockGraded).toEqual([]);
    await written(60);
    [clear, check] = [page.tool('Clear'), page.button('Check')];
    clear();
    write(80);
    check();
    await wait();
    expect(mockGraded).toEqual([[80]]);
  });

  test('第一笔刚写完就点 Undo：格子空着，点 Check 不交', async () => {
    const page = await open(FILL);
    const taps = [page.tool('Undo'), page.button('Check')];
    write(20);
    taps.forEach(tap => tap());
    await wait();
    expect(page.sent()).toEqual([]);
    expect(mockGraded).toEqual([]);
  });

  test('点了 Check 又碰到 Undo、Clear、Type instead：判的、显示的都是点 Check 那一刻的', async () => {
    const page = await open(FILL);
    await written(20);
    await written(40);
    const taps = [page.button('Check'), page.tool('Undo'), page.tool('Clear'), page.tool('Type instead')];
    taps.forEach(tap => tap());
    await wait();
    expect(mockGraded).toEqual([[20, 40]]);
    expect(page.sent()).toEqual(['兴']);
    expect(page.revealed().fill).toMatchObject({ mode: 'write' });
    expect(page.revealed().fill.strokes.map(stroke => stroke[0][1])).toEqual([20, 40]);
  });

  test('打字：键盘的 Done 和 Check 连用只交一条，交的是打好的', async () => {
    const page = await open(FILL);
    page.tool('Type instead')();
    await wait();
    const [input, check] = [page.input(), page.button('Check')];
    input.onChangeText('兴');
    input.onSubmitEditing();
    check();
    await wait();
    expect(page.sent()).toEqual(['兴']);
  });

  test('空着按 Done：不交，随后打的字也不会自己交上去', async () => {
    const page = await open(FILL);
    page.tool('Type instead')();
    await wait();
    const input = page.input();
    input.onSubmitEditing();
    input.onChangeText('兴');
    await wait();
    expect(page.sent()).toEqual([]);
  });

  test('按 Done 以后换成手写：交打的字，不拿以前写的笔迹去判', async () => {
    const page = await open(FILL);
    await written(20);
    page.tool('Type instead')();
    await wait();
    page.input().onChangeText('兴');
    await wait();
    const [input, back] = [page.input(), page.tool('Write instead')];
    input.onSubmitEditing();
    back();
    await wait();
    expect(page.sent()).toEqual(['兴']);
    expect(mockGraded).toEqual([]);
    expect(page.revealed().fill).toMatchObject({ mode: 'type', text: '兴' });
  });

  test('先换成手写、再碰到旧输入框的 Done 或 Check：不拿以前写的笔迹去判', async () => {
    const page = await open(FILL);
    await written(20);
    page.tool('Type instead')();
    await wait();
    page.input().onChangeText('星');
    await wait();
    const [input, back, check] = [page.input(), page.tool('Write instead'), page.button('Check')];
    back();
    input.onSubmitEditing();
    check();
    await wait();
    expect(page.sent()).toEqual([]);
    expect(mockGraded).toEqual([]);
    // 画出来以后照常能交
    page.button('Check')();
    await wait();
    expect(mockGraded).toEqual([[20]]);
  });
});

test('混合复习：正在写时题被换掉（刚在别的设备上做过），写到一半的不带到下一道', async () => {
  const time = fakeTime();
  const server = fakeServer(time, Object.fromEntries([1, 2].map(id => [id, { remaining: { definition: 0, collocation: 0, fill_word: 1 } }])));
  const { round } = server.api;
  server.api.round = async (...args) => {
    const payload = await round(...args);
    return { ...payload, data: payload.data.map(item => ({ ...item, extra: null })) };
  };
  const page = await fakeDevice({ time, server }).open();
  const root = createRoot();
  const Page = () => {
    const [view, setView] = React.useState(page.round.getView());
    React.useEffect(() => page.round.subscribe(() => setView(page.round.getView())), []);
    return view.phase !== 'question' ? null : React.createElement(ReviewQuestion, {
      view, actions: page.round, word: null, fillMode: 'write', onFillMode: () => undefined, exitLabel: 'Back', onExit: () => undefined, notice: null, onNotice: () => undefined,
    });
  };
  root.render(React.createElement(Page));
  await wait(200);
  const { wordId } = page.view().word;
  const phone = await fakeDevice({ time, server }).open({ words: [wordId] });
  await play(phone, time);
  time.isHidden = true;
  page.handlers.onHide();
  await time.pass(11 * 60_000);
  const { superseded } = server.api;
  server.api.superseded = async (...args) => { const answer = await superseded(...args); await time.delay(4000); return answer; };
  time.isHidden = false;
  page.handlers.onShow();
  await wait();
  // 旧的手写格上落笔，还没抬起，题就换了
  const { onBegin, onFinalize } = mockPen;
  onBegin({ x: 10, y: 20 });
  await time.pass(5000);
  await wait();
  expect(page.view().word.wordId).not.toBe(wordId);
  onFinalize({ x: 60, y: 20 }, true);
  await wait();
  const screen = screenOf(root);
  screen.button('Check')();
  await wait();
  expect(mockGraded).toEqual([]);
  expect(page.view().stage).toBe('answer');
});
