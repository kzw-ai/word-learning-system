// 安卓：字号、行高、字距按同一个倍数自己放大，不交给系统（安卓 14 起字号越大放大得越少，行高比字放大得少，最后一行被切掉半截）
/* global jest, test, expect, describe, beforeEach, afterAll */
const mockWindow = { width: 412, height: 915, scale: 2.6, fontScale: 1 };
jest.mock('react-native/Libraries/Utilities/useWindowDimensions', () => ({ __esModule: true, default: () => mockWindow }));

const React = require('react');
const { Platform, StyleSheet } = require('react-native');
const { createRoot } = require('test-renderer');
const Text = require('../Text').default;

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const system = Platform.OS;
beforeEach(() => { Platform.OS = 'android'; });
afterAll(() => { Platform.OS = system; });

/** 画出来的几个 Text，从外到里 */
const drawn = (fontScale, element) => {
  mockWindow.fontScale = fontScale;
  const root = createRoot();
  React.act(() => root.render(element));
  return root.container.queryAll(node => /Text$/.test(String(node.type))).map(({ props }) => ({ ...StyleSheet.flatten(props.style), system: props.allowFontScaling }));
};
const style = { fontSize: 20, lineHeight: 28, letterSpacing: -0.5 };

describe('安卓的系统大字号', () => {
  test('字号、行高、字距放大同样的倍数，不再交给系统放大一次', () => {
    expect(drawn(1.3, <Text style={style}>Words</Text>)[0]).toMatchObject({ fontSize: 26, lineHeight: 36.4, letterSpacing: -0.65, system: false });
  });

  test('默认字号下和样式里写的一样', () => {
    expect(drawn(1, <Text style={style}>Words</Text>)[0]).toMatchObject({ ...style, system: false });
  });

  test('有上限的到上限为止；写了不放大的不放大', () => {
    expect(drawn(1.3, <Text style={style} maxFontSizeMultiplier={1.25}>Words</Text>)[0]).toMatchObject({ fontSize: 25, lineHeight: 35 });
    expect(drawn(1.3, <Text style={style} allowFontScaling={false}>Words</Text>)[0]).toMatchObject(style);
  });

  test('套在里面的跟着外层放大：自己写了字号的乘一次，没写的不重复乘', () => {
    const [outer, sized, plain] = drawn(1.3, <Text style={style}><Text style={{ fontSize: 10 }}>a</Text><Text style={{ fontWeight: '700' }}>b</Text></Text>);
    expect(outer.fontSize).toBe(26);
    expect(sized).toMatchObject({ fontSize: 13, system: false });
    expect(plain.fontSize).toBeUndefined();
  });

  test('没写字号的按系统默认的 14 放大', () => {
    expect(drawn(1.3, <Text>Words</Text>)[0].fontSize).toBeCloseTo(18.2);
  });

  test('调到最大：标题比正文少放大一点，字号和行高还是同一个倍数', () => {
    const [title] = drawn(2, <Text style={{ fontSize: 34, lineHeight: 38 }}>Words</Text>);
    expect(title.lineHeight / title.fontSize).toBeCloseTo(38 / 34);
    expect(title.fontSize).toBeCloseTo(47.6);
  });

  test('iOS 照旧由系统放大', () => {
    Platform.OS = 'ios';
    const [text] = drawn(1.3, <Text style={style}>Words</Text>);
    expect(text).toMatchObject(style);
    expect(text.system).not.toBe(false);
  });
});
