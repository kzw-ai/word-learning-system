// 手机忙的时候连写的两笔排在一起处理：一笔也不能丢
/* global jest, test, expect */
const mockPen = {};
jest.mock('react-native-gesture-handler', () => {
  const pan = new Proxy({}, { get: (_, key) => value => { mockPen[key] = value; return pan; } });
  return { Gesture: { Pan: () => pan }, GestureDetector: ({ children }) => children };
});
jest.mock('react-native-svg', () => ({ __esModule: true, default: 'Svg', Circle: 'Circle', Line: 'Line', Path: 'Path' }));

const React = require('react');
const { createRoot } = require('test-renderer');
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
  const draw = (x, y) => {
    mockPen.onBegin({ x, y });
    mockPen.onUpdate({ x: x + 40, y });
    mockPen.onFinalize();
  };
  await React.act(async () => {
    draw(10, 20);
    draw(10, 120);
  });
  expect(latest.map(stroke => stroke[0][1])).toEqual([20, 120]);
});
