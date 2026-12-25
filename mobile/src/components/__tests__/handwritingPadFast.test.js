// 手写格：手机忙的时候连写的两笔排在一起处理，一笔也不能丢；很快的短笔、被打断的笔画。
// 写完马上点 Undo、Clear、Check 见 answering.test.js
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

const draw = (x, y) => {
  mockPen.onBegin({ x, y });
  mockPen.onUpdate({ x: x + 40, y });
  mockPen.onFinalize({ x: x + 40, y }, true);
};

let latest;
const mount = async () => {
  const Page = () => {
    const [strokes, setStrokes] = React.useState([]);
    latest = strokes;
    return React.createElement(HandwritingPad, { strokes, onChange: setStrokes, accepts: () => true });
  };
  await React.act(async () => { createRoot().render(React.createElement(Page)); });
};

test('两笔在同一批里处理：两笔都留下，顺序不变', async () => {
  await mount();
  await React.act(async () => {
    draw(10, 20);
    draw(10, 120);
  });
  expect(latest.map(stroke => stroke[0][1])).toEqual([20, 120]);
});

test('写得很快、中间一个点都没报的短笔：补上抬手的位置', async () => {
  await mount();
  await React.act(async () => {
    mockPen.onBegin({ x: 10, y: 20 });
    mockPen.onFinalize({ x: 50, y: 60 }, true);
  });
  expect(latest).toEqual([[[10, 20], [50, 60]]]);
});

test('被系统打断的一笔：留下写到的那一截，不连到打断时报的位置', async () => {
  await mount();
  await React.act(async () => {
    mockPen.onBegin({ x: 10, y: 20 });
    mockPen.onUpdate({ x: 40, y: 20 });
    mockPen.onFinalize({ x: 240, y: 240 }, false);
  });
  expect(latest).toEqual([[[10, 20], [40, 20]]]);
});

test('打断之前先报了很远的位置：末尾落在格子外面的去掉，写到的都留着', async () => {
  await mount();
  await React.act(async () => {
    mockPen.onBegin({ x: 10, y: 20 });
    mockPen.onUpdate({ x: 153, y: 127 });
    mockPen.onUpdate({ x: 380, y: 700 });
    mockPen.onUpdate({ x: 543, y: 983 });
    mockPen.onFinalize({ x: 543, y: 983 }, false);
  });
  expect(latest).toEqual([[[10, 20], [153, 127]]]);
});

test('自己写出格子再抬手：照样留着', async () => {
  await mount();
  await React.act(async () => {
    mockPen.onBegin({ x: 200, y: 200 });
    mockPen.onUpdate({ x: 255, y: 255 });
    mockPen.onFinalize({ x: 260, y: 260 }, true);
  });
  expect(latest).toEqual([[[200, 200], [255, 255], [260, 260]]]);
});
