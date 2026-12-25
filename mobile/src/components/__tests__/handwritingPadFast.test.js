// 手机忙的时候连写的两笔排在一起处理：一笔也不能丢
/* global jest, test, expect */
let mockHandlers;
jest.mock('react-native-gesture-handler', () => ({
  Gesture: { Pan: () => new Proxy({}, { get: (_, key, self) => () => (key ? self : undefined) }) },
  GestureDetector: ({ children }) => children,
}));
jest.mock('react-native-svg', () => ({ __esModule: true, default: 'Svg', Circle: 'Circle', Line: 'Line', Path: 'Path', Rect: 'Rect' }));

const React = require('react');
const { PanResponder } = require('react-native');
const { createRoot } = require('test-renderer');
jest.spyOn(PanResponder, 'create').mockImplementation(handlers => {
  mockHandlers ??= handlers;
  return { panHandlers: {} };
});
const HandwritingPad = require('../HandwritingPad').default;

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

test('两笔在同一批里处理：两笔都留下，顺序不变', async () => {
  let latest = [];
  const Page = () => {
    const [strokes, setStrokes] = React.useState([]);
    latest = strokes;
    return React.createElement(HandwritingPad, { strokes, onChange: setStrokes });
  };
  const root = createRoot();
  await React.act(async () => { root.render(React.createElement(Page)); });
  const at = (x, y) => ({ nativeEvent: { locationX: x, locationY: y } });
  const draw = (x, y) => {
    mockHandlers.onPanResponderGrant(at(x, y));
    mockHandlers.onPanResponderMove(at(x + 40, y));
    mockHandlers.onPanResponderRelease();
  };
  await React.act(async () => {
    draw(10, 20);
    draw(10, 120);
  });
  expect(latest.map(stroke => stroke[0][1])).toEqual([20, 120]);
});
