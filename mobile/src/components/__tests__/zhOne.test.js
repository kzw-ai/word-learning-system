// 「一」像破折号、像一条占位的横线，各处怎么垫底；答错面板在很矮的屏上按钮左右排；补部件答错念出是哪个部件（模拟器走查看出来的）
/* global jest, test, expect, describe, beforeEach, afterAll */
const mockWindow = { width: 390, height: 844, scale: 3, fontScale: 1 };
jest.mock('react-native/Libraries/Utilities/useWindowDimensions', () => ({ __esModule: true, default: () => mockWindow }));
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ bottom: 0, top: 0 }), initialWindowMetrics: null }));
jest.mock('@/context/LearningSessionContext', () => ({ useNoteUserActivity: () => () => undefined }));
jest.mock('@/hooks/useTapSettle', () => ({ useCarriedTapGuard: () => run => run }));
jest.mock('@/components/Icon', () => ({ __esModule: true, default: () => null }));

const React = require('react');
const { Platform, StyleSheet } = require('react-native');
const { createRoot } = require('test-renderer');
const PageTitle = require('../PageTitle').default;
const PrimaryButton = require('../PrimaryButton').default;
const ListRow = require('../ListRow').default;
const Zh = require('../Zh').default;
const AgainOrContinue = require('../exercise/AgainOrContinue').default;
const { OptionNote } = require('../exercise/OptionNote');

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const system = Platform.OS;
beforeEach(() => { Platform.OS = 'ios'; Object.assign(mockWindow, { width: 390, height: 844, fontScale: 1 }); });
afterAll(() => { Platform.OS = system; });

const draw = element => {
  const root = createRoot();
  React.act(() => root.render(element));
  return root.container.queryAll(() => true).map(({ type, props }) => ({ type: String(type), props, style: StyleSheet.flatten(props.style) ?? {} }));
};
const grounds = nodes => nodes.map(({ style }) => style.backgroundColor).filter(color => /^rgba/.test(color ?? ''));
const isText = ({ type }) => /Text$/.test(type);

describe('单独的「一」', () => {
  test('安卓：标题里夹着的「一」也算汉字，那一行留够高', () => {
    Platform.OS = 'android';
    const height = title => draw(<PageTitle>{title}</PageTitle>).find(isText).style.lineHeight;
    const plain = height('You’re partway through');
    expect(height(['You’re partway through ', '顺利'])).toBeGreaterThan(plain);
    expect(height(['You’re partway through ', <Zh key="zh">一</Zh>])).toBe(height(['You’re partway through ', '顺利']));
  });

  test('蓝底按钮垫浅色，停用时和白底按钮上垫深色；别的词不垫', () => {
    const on = props => grounds(draw(<PrimaryButton onPress={() => undefined} title="Continue 一" {...props} />));
    expect(on({})).toEqual(['rgba(255, 255, 255, 0.22)']);
    expect(on({ disabled: true })).toEqual(['rgba(14, 20, 51, 0.1)']);
    expect(on({ onBrand: true })).toEqual(['rgba(14, 20, 51, 0.1)']);
    expect(on({ title: 'Continue 一下' })).toEqual([]);
  });

  test('词单里单独一行：圆角的底托着字，字本身不再垫；别的词还是占满一行的文字', () => {
    const row = label => draw(<ListRow label={label} labelStyle={{ fontSize: 22 }} onPress={() => undefined} />);
    const tile = row('一').filter(({ style }) => style.backgroundColor === 'rgba(14, 20, 51, 0.1)');
    expect(tile).toHaveLength(1);
    expect(isText(tile[0])).toBe(false);
    expect(tile[0].style.borderRadius).toBeGreaterThan(0);
    expect(grounds(row('一'))).toHaveLength(1);
    expect(grounds(row('一起'))).toHaveLength(0);
    expect(row('一起').find(isText).style.flex).toBe(1);
  });
});

test('答错面板的两个按钮：很矮的屏左右排，iPhone SE 和更高的上下排，字号调大时上下排', () => {
  const beside = (width, height, fontScale = 1) => {
    Object.assign(mockWindow, { width, height, fontScale });
    return draw(<AgainOrContinue typing={false} onAgain={() => undefined} onContinue={() => undefined} />).some(({ style }) => style.flexDirection === 'row-reverse');
  };
  expect(beside(320, 568)).toBe(true);
  expect(beside(360, 592)).toBe(true);
  expect(beside(360, 592, 1.3)).toBe(false);
  expect(beside(375, 647)).toBe(false);
  expect(beside(390, 844)).toBe(false);
});

test('选错的部件是画出来的：读屏器念得出是哪个部件', () => {
  const nodes = draw(<OptionNote option={{ word: '氵', meaning: 'water', byMeaning: true, drawn: () => null }} />);
  expect(nodes.map(({ props }) => props.accessibilityLabel).filter(Boolean)).toEqual(['氵 means “water”.']);
});
