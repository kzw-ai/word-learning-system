// 对应网页版 LearningContext 里的「Your sign-in has expired」提示层。
// 不用系统提示框（Alert.alert）：页面上已经开着别的系统提示框（练习页「Unsaved answers」、删号确认）时，
// iOS 会把后来的丢掉，之后同一个凭证不会再问，学习者就一直停在「看着是登录、请求全被拒」的状态。
// 这里是根布局上盖住全屏的一层普通视图：失效没处理就一直在，不和系统提示框互斥。
import { router, usePathname } from 'expo-router';
import { useEffect, useState, type ReactNode } from 'react';
import { BackHandler, Keyboard, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import PrimaryButton from '@/components/PrimaryButton';
import SecondaryButton from '@/components/SecondaryButton';
import { useLearningContext } from '@/context/LearningContext';
import { setExpiredChoice, setExpiredPromptVisible } from '@/lib/expiredPrompt';
import { useSignInNoticeVisible } from '@/lib/signInNotice';
import { ios, radius, spacing, textStyle } from '@/theme';

const AUTH_PAGES = new Set(['/login', '/register']);

/** 提示层现在显示没有（停在登录、注册页上的不显示，直接退回访客）。身份和数据没存好、读好的提示层（SignInNotice）在它显示时让开 */
export const useExpiredPromptVisible = () => {
  const { expiredToken } = useLearningContext();
  const pathname = usePathname();
  return Boolean(expiredToken) && !AUTH_PAGES.has(pathname);
};

/** 包住底下的页面：提示层（含身份和数据没存好、读好的提示层 SignInNotice）显示时读屏（TalkBack、VoiceOver）跳过它们，只读提示 */
export function ExpiredPromptGate({ children }: { children: ReactNode }) {
  const expiredVisible = useExpiredPromptVisible();
  const noticeVisible = useSignInNoticeVisible();
  const visible = expiredVisible || noticeVisible;
  return (
    <View
      style={styles.gate}
      importantForAccessibility={visible ? 'no-hide-descendants' : 'auto'}
      accessibilityElementsHidden={visible}
      // 底下的页面也不接触摸（进行中的滑动、手写不会接着走）
      pointerEvents={visible ? 'none' : 'auto'}
    >
      {children}
    </View>
  );
}

/**
 * 登录在使用中失效（见 LearningContext 的 expiredToken）：问学习者重新登录还是以访客继续，两种都会清掉
 * 这一页没存上的内容。停在登录、注册页上的不问，直接退回访客（本来就在登录）。放在根布局里，能拿到当前页面
 */
export default function ExpiredSignInAlert() {
  const { expiredToken, clearExpiredAuth } = useLearningContext();
  const pathname = usePathname();
  const insets = useSafeAreaInsets();
  const visible = useExpiredPromptVisible();
  // 点了其中一个、正在退回访客：两个按钮都先禁用，免得连点
  const [handling, setHandling] = useState<string | null>(null);
  const onAuthPage = AUTH_PAGES.has(pathname);

  useEffect(() => {
    if (expiredToken && onAuthPage) void clearExpiredAuth();
  }, [expiredToken, onAuthPage, clearExpiredAuth]);

  useEffect(() => {
    if (!expiredToken) setHandling(null);
  }, [expiredToken]);

  // 显示期间：安卓返回键不起作用（必须二选一，同以前的系统提示框 cancelable: false；各页的返回键监听也看这个，
  // 见 expiredPrompt），底下的页面不能再交卷；软键盘收起（填字题正在打字时，键盘会盖住按钮）
  useEffect(() => {
    setExpiredPromptVisible(visible);
    if (!visible) return;
    Keyboard.dismiss();
    const sub = BackHandler.addEventListener('hardwareBackPress', () => true);
    return () => {
      sub.remove();
      setExpiredPromptVisible(false);
    };
  }, [visible]);

  if (!visible) return null;
  const busy = handling === expiredToken;

  return (
    <View
      style={styles.backdrop}
      accessibilityViewIsModal
      importantForAccessibility="yes"
      // 点在卡片外的遮罩上：这层自己接住，不落到底下的页面（安卓上手势、按钮会被点到）
      onStartShouldSetResponder={() => true}
    >
      {/* 字号调大、屏幕很矮时卡片放不下：可以滚 */}
      <ScrollView
        contentContainerStyle={[
          styles.scroll,
          {
            paddingTop: insets.top + spacing.lg,
            paddingBottom: insets.bottom + spacing.lg,
          },
        ]}
        keyboardShouldPersistTaps="handled"
      >
        <View style={styles.card} accessibilityRole="alert">
          <Text style={styles.title}>Your sign-in has expired</Text>
          <Text style={styles.message}>
            Sign in again to keep saving your progress to your account. Either way, anything on this screen that hasn’t
            been saved yet will be lost.
          </Text>
          <View style={styles.actions}>
            <PrimaryButton
              title="Sign in again"
              disabled={busy}
              onPress={() => {
                setHandling(expiredToken);
                setExpiredChoice('signIn');
                // 先去登录页再退回访客：退回访客时各页按新身份清空，不在原页面上停一下
                router.replace('/login');
                void clearExpiredAuth();
              }}
            />
            <SecondaryButton
              title="Continue as a guest"
              onCard
              disabled={busy}
              onPress={() => {
                setHandling(expiredToken);
                setExpiredChoice('guest');
                void clearExpiredAuth();
              }}
            />
          </View>
        </View>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    ...StyleSheet.absoluteFill,
    zIndex: 1000,
    elevation: 1000,
    backgroundColor: 'rgba(17, 17, 20, 0.45)',
  },
  scroll: {
    flexGrow: 1,
    justifyContent: 'center',
    paddingHorizontal: spacing['2xl'],
  },
  gate: { flex: 1 },
  card: {
    backgroundColor: ios.surface,
    borderRadius: radius['2xl'],
    padding: spacing['2xl'],
    gap: spacing.md,
    width: '100%',
    maxWidth: 400,
    alignSelf: 'center',
  },
  title: { ...textStyle.headline, color: ios.label },
  message: { ...textStyle.subheadline, color: ios.secondaryLabel },
  actions: { gap: spacing.sm, marginTop: spacing.sm },
});
