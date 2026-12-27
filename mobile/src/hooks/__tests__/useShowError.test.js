// 注册页：出错的一格光标本来就在，系统不会滚，说明藏在按钮后面（iPhone 17e 上看出来的）
/* global jest, test, expect, beforeEach, afterEach */
jest.mock('react-native-reanimated', () => ({ __esModule: true, default: { View: 'View' }, useAnimatedStyle: () => ({}), withTiming: value => value }));
jest.mock('@/hooks/useTapSettle', () => ({ useCarriedTapGuard: () => run => run }));
jest.mock('@/components/Icon', () => ({ __esModule: true, default: () => null }));

const React = require('react');
const { Keyboard, View } = require('react-native');
const { createRoot } = require('test-renderer');
const { FormField } = require('../../components/Form');
const { scrollToReveal } = require('../useShowError');

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
let keyboardShown = null;
beforeEach(() => {
  jest.useFakeTimers();
  keyboardShown = null;
  jest.spyOn(Keyboard, 'addListener').mockImplementation((event, run) => {
    if (event === 'keyboardDidShow') keyboardShown = run;
    return { remove: () => { keyboardShown = null; } };
  });
});
afterEach(() => { jest.useRealTimers(); jest.restoreAllMocks(); });

test('全看得见的不滚；下边、上边露不全的刚好滚到露全；比屏幕还高时保住下边的说明', () => {
  expect(scrollToReveal(100, 80, 0, 300)).toBeNull();
  expect(scrollToReveal(260, 100, 0, 300)).toBe(68);
  expect(scrollToReveal(40, 80, 100, 300)).toBe(32);
  expect(scrollToReveal(4, 80, 100, 300)).toBe(0);
  expect(scrollToReveal(100, 400, 0, 300)).toBe(208);
});

/** 一格输入框，外面滚动的那一层是假的：看得见 300 高，这一格从 260 起、有说明时 100 高 */
const mount = async () => {
  const scrollTo = jest.fn();
  const scroll = { current: { scrollTo, getBoundingClientRect: () => ({ top: 100, height: 300 }), getInnerViewRef: () => ({ getBoundingClientRect: () => ({ top: 100, height: 700 }) }) } };
  const root = createRoot();
  const field = { current: null };
  const show = error => React.act(async () => root.render(<FormField ref={field} label="Confirm password" value="" scroll={scroll} error={error} />));
  await show(undefined);
  // 光标在不在：App 里 focus() 一调就变，移走、移来的消息（onBlur、onFocus）晚一点才到
  let here = false;
  field.current.isFocused = () => here;
  const input = root.container.queryAll(({ props }) => props.accessibilityLabel === 'Confirm password')[0];
  const settle = () => React.act(async () => jest.advanceTimersByTime(100));
  return { scrollTo, show, settle, leave: () => { here = false; }, focus: () => React.act(async () => { here = true; input.props.onFocus({ nativeEvent: {} }); }), blur: () => React.act(async () => { here = false; input.props.onBlur({ nativeEvent: {} }); }) };
};
beforeEach(async () => {
  let node = null;
  await React.act(async () => createRoot().render(<View ref={found => { node = found ?? node; }} />));
  Object.getPrototypeOf(node).getBoundingClientRect = () => ({ top: 360, height: 100 });
});

test('光标已经在这一格：出错时把说明滚进来；没出错、光标不在时不滚', async () => {
  const page = await mount();
  await page.focus();
  await page.settle();
  expect(page.scrollTo).not.toHaveBeenCalled();
  await page.show('The passwords don’t match.');
  await page.settle();
  expect(page.scrollTo).toHaveBeenCalledWith({ y: 68, animated: true });
  await page.blur();
  page.scrollTo.mockClear();
  await page.show(undefined);
  await page.show('The passwords don’t match.');
  await page.settle();
  expect(page.scrollTo).not.toHaveBeenCalled();
});

test('几格一起标错、光标马上移到第一处：原来那一格还没收到「光标走了」，也不把页面带走', async () => {
  const page = await mount();
  await page.focus();
  await page.show('The passwords don’t match.');
  page.leave();
  await page.settle();
  expect(page.scrollTo).not.toHaveBeenCalled();
});

test('光标移过来才弹出键盘：键盘弹完再看一次', async () => {
  const page = await mount();
  await page.show('Use at least 6 characters.');
  await page.focus();
  await page.settle();
  page.scrollTo.mockClear();
  expect(keyboardShown).not.toBeNull();
  await React.act(async () => keyboardShown());
  await page.settle();
  expect(page.scrollTo).toHaveBeenCalledTimes(1);
});
