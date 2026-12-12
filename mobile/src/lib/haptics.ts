import { Platform } from 'react-native';
import * as Haptics from 'expo-haptics';

// 轻触觉反馈封装：Web 端与未链接原生模块的环境静默降级，绝不阻断交互。
const run = (fn: () => Promise<void>) => {
  if (Platform.OS === 'web') return;
  try {
    void fn().catch(() => {});
  } catch {
    // 忽略模拟器或旧版 dev build 缺少原生模块时的异常
  }
};

export const hapticSelection = () => run(() => Haptics.selectionAsync());

export const hapticLight = () => run(() => Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light));

export const hapticSuccess = () => run(() => Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success));

export const hapticWarning = () => run(() => Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning));

export const hapticError = () => run(() => Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error));

