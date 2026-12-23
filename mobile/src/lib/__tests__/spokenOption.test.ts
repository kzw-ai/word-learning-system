import { Platform } from 'react-native';

import { spokenOption } from '../spokenOption';

const on = (os: 'ios' | 'android', run: () => void) => {
  const before = Platform.OS;
  Platform.OS = os;
  try { run(); } finally { Platform.OS = before; }
};

describe('spokenOption', () => {
  it('iOS：选项用中文念，对错单独放', () => on('ios', () => {
    expect(spokenOption('奶奶', 'Your answer, not correct', 'zh-CN')).toEqual({
      accessibilityLabel: '奶奶', accessibilityLanguage: 'zh-CN', accessibilityValue: { text: 'Your answer, not correct' },
    });
  }));

  it('安卓：对错接在名字后面，不用 value（系统不清旧的，会念到下一题去）', () => on('android', () => {
    expect(spokenOption('奶奶', 'Your answer, not correct', 'zh-CN')).toEqual({ accessibilityLabel: '奶奶, Your answer, not correct' });
    expect(spokenOption('奶奶', undefined, 'zh-CN')).toEqual({ accessibilityLabel: '奶奶' });
  }));
});
