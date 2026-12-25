// 答完一题：读屏焦点移到结果面板的标题，两个平台都是。不移的话安卓落在左上角的关闭上，再点两下就退出了练习
/* global jest, test, expect, beforeEach, afterEach */
jest.mock('@/lib/screenReader', () => ({ screenReaderOn: () => true, focusMovesIn: () => undefined }));
jest.mock('react-native-reanimated', () => ({ __esModule: true, default: { View: 'View' }, SlideInDown: { duration: () => undefined }, ZoomIn: { springify: () => ({ delay: () => undefined }) } }));
jest.mock('@/components/Icon', () => ({ __esModule: true, default: () => null }));
jest.mock('@/components/AudioPlayer', () => ({ __esModule: true, default: () => null }));
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ bottom: 0 }), initialWindowMetrics: null }));

const React = require('react');
const { AccessibilityInfo, Platform } = require('react-native');
const { createRoot } = require('test-renderer');
const ResultSheet = require('../ResultSheet').default;
const QuestionCard = require('../exercise/QuestionCard').default;

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const system = Platform.OS;
beforeEach(() => jest.useFakeTimers());
afterEach(() => { Platform.OS = system; jest.useRealTimers(); });

test.each(['ios', 'android'])('%s', os => {
  jest.clearAllMocks();
  Platform.OS = os;
  const focus = jest.spyOn(AccessibilityInfo, 'sendAccessibilityEvent').mockImplementation(() => undefined);
  const said = jest.spyOn(AccessibilityInfo, 'announceForAccessibilityWithOptions').mockImplementation(() => undefined);
  const root = createRoot();
  React.act(() => root.render(<ResultSheet correct={false} title="Not quite" answer="高兴" action={null} />));
  React.act(() => jest.advanceTimersByTime(3000));
  expect(focus.mock.calls.map(([node, event]) => [node.props.accessibilityLabel, event])).toEqual([['Not quite. The answer is 高兴.', 'focus']]);
  // 标题念的就是对错和答案，不另外再念一遍
  expect(said).not.toHaveBeenCalled();
});

test('照着写完一遍再交：题目不跟结果面板抢焦点；换到下一题才移到题目开头', () => {
  jest.clearAllMocks();
  const focus = jest.spyOn(AccessibilityInfo, 'sendAccessibilityEvent').mockImplementation(() => undefined);
  const question = { id: 'sentence-1-1', type: 'fill_word', question: '我很高____。', options: [], correctAnswer: '兴' };
  const root = createRoot();
  const show = props => {
    React.act(() => root.render(<QuestionCard question={question} word="高兴" mode="write" {...props} />));
    React.act(() => jest.advanceTimersByTime(3000));
    return focus.mock.calls.length;
  };
  expect(show({ turn: '1', revealed: false })).toBe(1);
  expect(show({ turn: '1', revealed: true })).toBe(1);
  expect(show({ turn: '1:copy', revealed: false, copying: true })).toBe(2);
  expect(show({ turn: '1', revealed: true })).toBe(2);
  expect(show({ turn: '2', revealed: false })).toBe(3);
});
