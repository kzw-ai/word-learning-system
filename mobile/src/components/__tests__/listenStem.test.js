// 听音题的播放钮，用真的 AudioPlayer（播放器、前后台是假的）：切后台、来电、断网、连点时各怎样。
// 只有「在前台、录音真的放不出来」才算放不出来（外面会去掉这道题），别的都等学习者自己点
/* global jest, test, expect, beforeEach, afterEach */
const mockApp = { state: 'active', listeners: new Set() };
const mockSound = { status: {}, listeners: new Set(), calls: [] };
const mockPlayer = { replace: source => mockSound.calls.push(source ? 'load' : 'clear'), play: () => mockSound.calls.push('play'), pause: () => mockSound.calls.push('pause') };
jest.mock('expo-audio', () => ({
  useAudioPlayer: () => mockPlayer,
  useAudioPlayerStatus: () => {
    const React = require('react');
    const [status, set] = React.useState(mockSound.status);
    React.useEffect(() => { mockSound.listeners.add(set); return () => { mockSound.listeners.delete(set); }; }, []);
    return status;
  },
}));
jest.mock('expo-speech', () => ({ speak: jest.fn(), stop: async () => undefined, getAvailableVoicesAsync: async () => [] }));
jest.mock('@/lib/apiClient', () => ({ buildApiUrl: url => `https://site${url}` }));
jest.mock('@/lib/autoPlay', () => ({ autoPlayOn: () => true }));
jest.mock('@/components/Icon', () => ({ __esModule: true, default: () => null }));
jest.mock('@/components/WordTiles', () => ({ __esModule: true, default: () => null }));
jest.mock('@/context/LearningSessionContext', () => ({ useNoteUserActivity: () => () => undefined }));

const React = require('react');
const { AppState } = require('react-native');
const { createRoot } = require('test-renderer');
const Speech = require('expo-speech');
const { ListenStem } = require('../review/ExtraStem');

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const failed = jest.fn();
const heard = jest.fn();
let root;
beforeEach(() => {
  jest.useFakeTimers();
  failed.mockClear();
  heard.mockClear();
  Speech.speak.mockClear();
  mockApp.state = 'active';
  mockApp.listeners.clear();
  Object.assign(mockSound, { status: { playing: false }, calls: [] });
  Object.defineProperty(AppState, 'currentState', { configurable: true, get: () => mockApp.state });
  jest.spyOn(AppState, 'addEventListener').mockImplementation((_type, listener) => {
    mockApp.listeners.add(listener);
    return { remove: () => mockApp.listeners.delete(listener) };
  });
});
afterEach(() => {
  React.act(() => root.unmount());
  jest.useRealTimers();
});

const open = () => {
  root = createRoot();
  React.act(() => root.render(<ListenStem id="listen-1" audio="/a.mp3" onPlay={heard} onFailed={failed} />));
};
const go = state => React.act(() => { mockApp.state = state; [...mockApp.listeners].forEach(listener => listener(state)); });
const sound = status => React.act(() => { mockSound.status = { playing: false, isBuffering: false, didJustFinish: false, error: null, ...status }; [...mockSound.listeners].forEach(set => set(mockSound.status)); });
const later = ms => React.act(() => jest.advanceTimersByTime(ms));
const button = () => root.container.queryAll(({ props }) => props.accessibilityRole === 'button')[0];
const tap = () => React.act(() => button().props.onClick({ stopPropagation: () => undefined, nativeEvent: {} }));
const plays = () => mockSound.calls.filter(call => call === 'play').length;
const tip = () => {
  const node = root.container.queryAll(({ props }) => [props.style].flat(9).some(style => style?.textAlign === 'center')).pop();
  const hidden = [node.props.style].flat(9).some(style => style?.opacity === 0);
  return hidden ? '' : node.children.map(child => child.text ?? child).join('');
};

test('出来时自动放一遍，有结果以前不写字；放完不再自己放', () => {
  open();
  expect([plays(), tip()]).toEqual([1, '']);
  sound({ playing: true });
  sound({ didJustFinish: true });
  later(20_000);
  expect([plays(), tip(), heard.mock.calls.length]).toEqual([1, 'Tap to hear it again', 1]);
  expect(failed).not.toHaveBeenCalled();
});

test('断网：取不到就报放不出来，不改用系统朗读；一直没声也报', () => {
  open();
  sound({ error: 'offline' });
  expect(failed).toHaveBeenCalledTimes(1);
  expect(Speech.speak).not.toHaveBeenCalled();
  React.act(() => root.unmount());
  sound({});
  open();
  later(4900);
  expect(failed).toHaveBeenCalledTimes(1);
  later(200);
  expect(failed).toHaveBeenCalledTimes(2);
});

test('还没出声就切到后台：停掉，回来等他自己点；不算放不出来', () => {
  open();
  go('background');
  later(10_000);
  go('active');
  later(10_000);
  expect(failed).not.toHaveBeenCalled();
  expect([plays(), tip()]).toEqual([1, 'Tap to listen']);
  tap();
  sound({ playing: true });
  expect([plays(), tip()]).toEqual([2, 'Tap to hear it again']);
});

test('题出来时人已经切走了（锁屏、别的 App）：不出声，回来自己点', () => {
  mockApp.state = 'background';
  open();
  later(10_000);
  expect([plays(), tip()]).toEqual([0, 'Tap to listen']);
  expect(failed).not.toHaveBeenCalled();
});

test('还没出声时来电（只是 inactive）、等到了时限：等他自己点，不算放不出来', () => {
  open();
  go('inactive');
  later(6000);
  expect(failed).not.toHaveBeenCalled();
  expect(tip()).toBe('Tap to listen');
});

test('放着的时候来电：停下，挂了不自己接着响，点一下再放', () => {
  open();
  sound({ playing: true });
  go('inactive');
  sound({ playing: false });
  go('active');
  later(10_000);
  expect([plays(), tip()]).toEqual([1, 'Tap to hear it again']);
  expect(mockSound.calls.slice(-1)).toEqual(['clear']);
  tap();
  expect(plays()).toBe(2);
});

test('听到过以后断网：点了放不出来只标在按钮上，题还在', () => {
  open();
  sound({ playing: true });
  sound({ didJustFinish: true });
  tap();
  sound({ error: 'offline' });
  expect(failed).not.toHaveBeenCalled();
  expect(button().props.accessibilityLabel).toContain('It didn’t play');
});

test('加载时连点：第二下是停，停了不算放不出来；再点重新放', () => {
  open();
  tap();
  later(10_000);
  expect(failed).not.toHaveBeenCalled();
  expect(tip()).toBe('Tap to listen');
  tap();
  expect(plays()).toBe(2);
});

test('还在加载就说听不了、换了题：之后才到的出错不再报', () => {
  open();
  React.act(() => root.unmount());
  later(10_000);
  expect(failed).not.toHaveBeenCalled();
  open();
});
