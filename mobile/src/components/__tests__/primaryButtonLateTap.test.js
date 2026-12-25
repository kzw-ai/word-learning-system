// 选完马上点 Check：手机忙的时候两下排在一起处理，处理到 Check 时「选中」还没画出来，这一下不能丢
/* global jest, test, expect */
jest.mock('@/context/LearningSessionContext', () => ({ useNoteUserActivity: () => () => undefined }));
jest.mock('@/hooks/useTapSettle', () => ({ useCarriedTapGuard: () => run => run }));

const React = require('react');
const { Pressable } = require('react-native');
const { createRoot } = require('test-renderer');
const PrimaryButton = require('../PrimaryButton').default;

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

/** 一个选项加一个 Check。返回的 taps 是现在屏幕上这两个按钮的点击，要在重新渲染以前先取出来 */
const mount = async (submit, withChosen = true) => {
  const Page = () => {
    const [selected, setSelected] = React.useState('');
    const chosen = React.useRef(false);
    chosen.current = selected !== '';
    return React.createElement(React.Fragment, null,
      ...['呼', '吸'].map(word => React.createElement(Pressable, { key: word, testID: word, onPress: () => { setSelected(word); chosen.current = true; } })),
      React.createElement(PrimaryButton, { title: 'Check', disabled: !selected, chosen: withChosen ? chosen : undefined, onPress: () => submit(selected) }));
  };
  const root = createRoot();
  await React.act(async () => { root.render(React.createElement(Page)); });
  const find = match => root.container.queryAll(node => match(node.props))[0];
  const click = node => node.props.onClick({ stopPropagation: () => undefined, nativeEvent: {} });
  return {
    option: (word = '呼') => find(props => props.testID === word),
    check: () => find(props => props.accessibilityLabel === 'Check'),
    click
  };
};

test('两下在同一批里处理：等选中画出来再交，交的是刚选的', async () => {
  const submit = jest.fn();
  const { option, check, click } = await mount(submit);
  const [first, second] = [option(), check()];
  await React.act(async () => {
    click(first);
    click(second);
  });
  expect(submit.mock.calls).toEqual([['呼']]);
});

test('没选就点：不交；之后再选也不会自己交上去；读屏器知道它停用着', async () => {
  const submit = jest.fn();
  const { option, check, click } = await mount(submit);
  expect(check().props.accessibilityState.disabled).toBe(true);
  await React.act(async () => click(check()));
  await React.act(async () => click(option()));
  expect(submit).not.toHaveBeenCalled();
  expect(check().props.accessibilityState.disabled).toBe(false);
  await React.act(async () => click(check()));
  expect(submit.mock.calls).toEqual([['呼']]);
});

test('先点 Check 才点选项，两下在同一批里处理：不替学习者交', async () => {
  const submit = jest.fn();
  const { option, check, click } = await mount(submit);
  const [first, second] = [check(), option()];
  await React.act(async () => {
    click(first);
    click(second);
  });
  expect(submit).not.toHaveBeenCalled();
});

test('安卓：停用的按钮自己收不到点击，里面垫一层铺满的来收', async () => {
  const { Platform } = require('react-native');
  const was = Platform.OS;
  Platform.OS = 'android';
  try {
    const layer = page => page.check().queryAll(node => node.props.collapsable === false && node.props.style?.position === 'absolute');
    expect(layer(await mount(jest.fn()))).toHaveLength(1);
    // 不用等选择的按钮（Continue、加载中的）停用了就是停用，不垫
    expect(layer(await mount(jest.fn(), false))).toHaveLength(0);
  } finally {
    Platform.OS = was;
  }
});

test('已经选了一项，改选另一项后马上点：交的是改选的', async () => {
  const submit = jest.fn();
  const { option, check, click } = await mount(submit);
  await React.act(async () => click(option()));
  const [first, second] = [option('吸'), check()];
  await React.act(async () => {
    click(first);
    click(second);
  });
  expect(submit.mock.calls).toEqual([['吸']]);
});

test('连点的两下排在一起处理：只交一次', async () => {
  const submit = jest.fn();
  const { option, check, click } = await mount(submit);
  await React.act(async () => click(option()));
  const button = check();
  await React.act(async () => {
    click(button);
    click(button);
  });
  expect(submit).toHaveBeenCalledTimes(1);
});
