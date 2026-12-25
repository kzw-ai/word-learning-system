// 主按钮停用时收不收点按。选了马上点 Check 这些先后顺序见 answering.test.js
/* global jest, test, expect */
jest.mock('@/context/LearningSessionContext', () => ({ useNoteUserActivity: () => () => undefined }));
jest.mock('@/hooks/useTapSettle', () => ({ useCarriedTapGuard: () => run => run }));

const React = require('react');
const { Platform } = require('react-native');
const { createRoot } = require('test-renderer');
const PrimaryButton = require('../PrimaryButton').default;

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const mount = async props => {
  const onPress = jest.fn();
  const root = createRoot();
  await React.act(async () => { root.render(React.createElement(PrimaryButton, { title: 'Check', onPress, ...props })); });
  const button = root.container.queryAll(node => node.props.accessibilityLabel === 'Check')[0];
  return { button, onPress, tap: () => React.act(async () => button.props.onClick({ stopPropagation: () => undefined, nativeEvent: {} })) };
};

test('停用时不收点按；decides 的照样交给 onPress 判断，读屏器仍知道它停用着', async () => {
  const plain = await mount({ disabled: true });
  await plain.tap();
  expect(plain.onPress).not.toHaveBeenCalled();
  const check = await mount({ disabled: true, decides: true });
  expect(check.button.props.accessibilityState.disabled).toBe(true);
  await check.tap();
  expect(check.onPress).toHaveBeenCalledTimes(1);
});

test('提交中（转圈）谁都点不动', async () => {
  const check = await mount({ loading: true, decides: true });
  await check.tap();
  expect(check.onPress).not.toHaveBeenCalled();
});

test('安卓：停用的按钮自己收不到点击，decides 的里面垫一层铺满的来收', async () => {
  const was = Platform.OS;
  Platform.OS = 'android';
  try {
    const layers = ({ button }) => button.queryAll(node => node.props.collapsable === false && node.props.style?.position === 'absolute');
    expect(layers(await mount({ decides: true }))).toHaveLength(1);
    expect(layers(await mount({}))).toHaveLength(0);
  } finally {
    Platform.OS = was;
  }
});
