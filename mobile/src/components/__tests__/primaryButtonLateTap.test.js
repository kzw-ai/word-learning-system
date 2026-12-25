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
const mount = async submit => {
  const Page = () => {
    const [selected, setSelected] = React.useState('');
    return React.createElement(React.Fragment, null,
      React.createElement(Pressable, { testID: 'option', onPress: () => setSelected('呼') }),
      React.createElement(PrimaryButton, { title: 'Check', disabled: !selected, onPress: () => submit(selected) }));
  };
  const root = createRoot();
  await React.act(async () => { root.render(React.createElement(Page)); });
  const find = match => root.container.queryAll(node => match(node.props))[0];
  const click = node => node.props.onClick({ stopPropagation: () => undefined, nativeEvent: {} });
  return {
    option: () => find(props => props.testID === 'option'),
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
