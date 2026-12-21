// 登录没能保存好时的提示层（内容见 lib/signInNotice）。和登录失效提示层（ExpiredSignInAlert）一样是根布局上
// 盖住全屏的一层普通视图：不和系统提示框互斥，跳到首页以后也还在，学习者点「OK」或按安卓返回键才关掉。
// 登录失效提示层显示时这层先不出来（读屏、返回键都归它；提示还留着，那边处理完再出来，退回访客的会收起，见 LearningContext）
import { useEffect } from 'react';
import { BackHandler, Keyboard, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useExpiredPromptVisible } from '@/components/ExpiredSignInAlert';
import PrimaryButton from '@/components/PrimaryButton';
import { dismissSignInNotice, useSignInNotice, type SignInNoticeKind } from '@/lib/signInNotice';
import { ios, radius, spacing, textStyle } from '@/theme';

const COPY: Record<SignInNoticeKind, { title: string; message: string }> = {
  'not-saved': {
    title: 'Couldn’t keep you signed in',
    message: 'You’re signed in for now, but this device couldn’t save your sign-in. '
      + 'You’ll need to sign in again the next time you open the app.',
  },
  uncertain: {
    title: 'Sign-in not fully saved',
    message: 'You’re signed in for now, but this phone couldn’t update its saved sign-in. '
      + 'The next time you open the app, it may still be signed in, possibly to an earlier account. '
      + 'If so, sign out from the Account page.',
  },
};

export default function SignInNotice() {
  const notice = useSignInNotice();
  const expiredVisible = useExpiredPromptVisible();
  const insets = useSafeAreaInsets();
  const shown = notice && !expiredVisible ? notice : null;
  const shownId = shown?.id ?? null;

  // 显示期间：安卓返回键关掉这一条提示（各页的返回键监听也看这个，见 expiredPrompt 的 addBackListener）；软键盘收起
  useEffect(() => {
    if (shownId === null) return;
    Keyboard.dismiss();
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      dismissSignInNotice(shownId);
      return true;
    });
    return () => sub.remove();
  }, [shownId]);

  if (!shown) return null;
  const { title, message } = COPY[shown.kind];

  return (
    <View
      // 换成另一条提示时整层换掉：旧提示上按着没松手的「OK」不会关掉新的
      key={shown.id}
      style={styles.backdrop}
      accessibilityViewIsModal
      importantForAccessibility="yes"
      // 点在卡片外的遮罩上：这层自己接住，不落到底下的页面
      onStartShouldSetResponder={() => true}
    >
      {/* 字号调大、屏幕很矮时卡片放不下：可以滚 */}
      <ScrollView
        contentContainerStyle={[
          styles.scroll,
          { paddingTop: insets.top + spacing.lg, paddingBottom: insets.bottom + spacing.lg },
        ]}
      >
        <View style={styles.card} accessibilityRole="alert">
          <Text style={styles.title}>{title}</Text>
          <Text style={styles.message}>{message}</Text>
          <View style={styles.actions}>
            <PrimaryButton title="OK" onPress={() => dismissSignInNotice(shown.id)} />
          </View>
        </View>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    ...StyleSheet.absoluteFill,
    // 在登录失效提示层（1000）底下：两个都在时先处理失效
    zIndex: 999,
    elevation: 999,
    backgroundColor: 'rgba(17, 17, 20, 0.45)',
  },
  scroll: {
    flexGrow: 1,
    justifyContent: 'center',
    paddingHorizontal: spacing['2xl'],
  },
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
