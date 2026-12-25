/* eslint-disable import/first -- jest.mock 必须在 import 之前 */
// 读屏器的点击直接调用 Pressable 的 onPress，不经过根布局的 onTouchStart：共用按钮要自己告诉学习位置「用户动了」

let mockContext: any;
jest.mock('react', () => ({
  ...jest.requireActual('react'),
  useContext: () => mockContext,
  // 直接当函数调用，没有渲染器：状态、effect 用不上（在 primaryButtonLateTap.test.js 里测）
  useState: (value: unknown) => [value, () => undefined],
  useEffect: () => undefined,
}));
jest.mock('expo-glass-effect', () => ({
  GlassView: 'GlassView',
  isLiquidGlassAvailable: () => false,
}));
// 连点的第二下不收（逻辑在 useTapSettle.test.ts 里测），这里只看按钮有没有用上它
let mockAccepts = true;
jest.mock('@/hooks/useTapSettle', () => ({
  useCarriedTapGuard: () => (run: () => void) => () => { if (mockAccepts) run(); },
}));
jest.mock('@/context/LearningContext', () => ({ useLearningContext: () => ({ userId: 'guest_1' }) }));
jest.mock('@/lib/apiClient', () => ({ fetchLearningState: jest.fn(), saveLearningState: jest.fn() }));
jest.mock('@/lib/storage', () => ({ getLocal: jest.fn(), setLocal: jest.fn(), removeLocal: jest.fn() }));
jest.mock('@/lib/authHeaders', () => ({
  getActiveAuthUserId: () => 'guest_1', getAuthEpoch: () => 0, isAuthTransitioning: () => false,
  getAuthStateSnapshot: () => ({ authEpoch: 0, transitioning: false }), subscribeAuthState: () => () => undefined,
}));

import PrimaryButton from '../PrimaryButton';
import SecondaryButton from '../SecondaryButton';

const press = (element: any) => element.props.onPress();

describe.each([
  ['PrimaryButton', PrimaryButton],
  ['SecondaryButton', SecondaryButton],
])('%s', (_name, Button: any) => {
  it('按下（含读屏器的点击）：先结束回前台的窗口，再执行按钮自己的动作', () => {
    const calls: string[] = [];
    mockContext = { noteUserActivity: () => calls.push('activity') };
    press(Button({ title: 'Continue', onPress: () => calls.push('press') }));
    expect(calls).toEqual(['activity', 'press']);
  });

  it('不在 Provider 里：照常执行按钮的动作，不报错', () => {
    mockContext = undefined;
    const onPress = jest.fn();
    press(Button({ title: 'Continue', onPress }));
    expect(onPress).toHaveBeenCalledTimes(1);
  });

  it('上一页同一处连点的第二下不算数', () => {
    mockAccepts = false;
    const onPress = jest.fn();
    press(Button({ title: 'Continue', onPress }));
    mockAccepts = true;
    expect(onPress).not.toHaveBeenCalled();
  });
});
