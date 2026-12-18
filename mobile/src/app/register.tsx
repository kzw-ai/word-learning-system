// 源文件：pages/register.tsx（网页版）。RN 版：跳转用 router.replace。
import { router, useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { BackHandler, KeyboardAvoidingView, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { FormError, FormField } from '@/components/Form';
import Icon from '@/components/Icon';
import NavBar, { NavButton } from '@/components/NavBar';
import PrimaryButton from '@/components/PrimaryButton';
import Screen from '@/components/Screen';
import { authenticatedFetch } from '@/lib/authClient';
import { beginAuthTransition, getSessionToken, setActiveAuthUserId } from '@/lib/authHeaders';
import { resetGuestId, storedGuestId } from '@/lib/guestIdentity';
import { clearLocalSession } from '@/context/LearningSessionContext';
import { useLearningContext } from '@/context/LearningContext';
import { ios, spacing, textStyle, warm } from '@/theme';

const LANGUAGES = ['English', 'Español', 'Français', 'Deutsch', '日本語', '한국어'];

export default function Register() {
  const { userId, setUserId } = useLearningContext();
  const [username, setUsername] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [nativeLanguage, setNativeLanguage] = useState('English');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState(false);
  // 注册成功但访客进度没能并进新账号（留在本机的访客身份下）
  const [guestKept, setGuestKept] = useState(false);
  const submittingRef = useRef(false);
  const mountedRef = useRef(true);
  const userIdRef = useRef(userId);
  userIdRef.current = userId;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useFocusEffect(
    useCallback(() => {
      const sub = BackHandler.addEventListener('hardwareBackPress', () => {
        if (submittingRef.current) return true;
        router.replace('/');
        return true;
      });
      return () => sub.remove();
    }, [])
  );

  const handleSubmit = async () => {
    if (submittingRef.current) return;
    setError(null);
    // 客户端验证
    if (password !== confirmPassword) {
      setError('The passwords don’t match');
      return;
    }
    if (password.length < 6) {
      setError('Use at least 6 characters for the password');
      return;
    }
    if (!username.trim()) {
      setError('Please enter a username');
      return;
    }
    submittingRef.current = true;
    setLoading(true);
    const submittedGuestId = await storedGuestId();
    try {
      // 还没登录：请求头只有 X-Guest-Id，后端据此把访客期间的学习记录并入新账号
      const response = await authenticatedFetch('/api/auth/register', {
        method: 'POST',
        body: JSON.stringify({
          username: username.trim(),
          password,
          email: email.trim() || null,
          native_language: nativeLanguage,
        }),
      });
      const result = await response.json();
      if (!mountedRef.current) return;
      if (result.success) {
        // 账号建好了，但访客记录没并进去（后端只在注册时合并一次，之后登录不会再并）：
        // 这时不能清访客缓存、换访客 ID，否则访客的学习记录就再也找不回来。留着原访客身份，
        // 以后从账号退出时会回到这个访客，进度还在
        const mergeFailed = result.data?.guest_merge === 'failed';
        // 仅当页面仍挂载、尚未登录且仍为原访客时才清理旧访客缓存并轮换 ID，避免慢请求覆盖已登录账号
        // 读不出钥匙串时当作已经有登录：宁可不清访客缓存，也不冒险覆盖注册期间登上的账号
        const activeToken = await getSessionToken().catch(() => 'unreadable');
        if (mountedRef.current) setGuestKept(mergeFailed);
        if (submittedGuestId && !mergeFailed && !activeToken && userIdRef.current === submittedGuestId) {
          const endTransition = beginAuthTransition();
          try {
            await clearLocalSession(submittedGuestId);
            const freshGuestId = await resetGuestId();
            if (mountedRef.current && !(await getSessionToken().catch(() => 'unreadable'))) {
              setActiveAuthUserId(freshGuestId);
              endTransition();
              setUserId(freshGuestId);
            }
          } finally {
            endTransition();
          }
        }
        if (mountedRef.current) setSuccess(true);
      } else {
        setError(result.error || 'Sign-up failed');
      }
    } catch {
      // 超时、断网：请求可能已经到了服务器、账号已经建好（只是响应没回来），再点注册会说用户名已被占用
      if (mountedRef.current) setError('We couldn’t confirm your sign-up. Check your connection. If the account was created, sign in with this username and password.');
    } finally {
      submittingRef.current = false;
      if (mountedRef.current) setLoading(false);
    }
  };

  if (success) {
    return (
      <Screen>
        <NavBar title="Sign up" left={<NavButton label="Home" direction="back" disabled={loading} onPress={() => router.replace('/')} />} />
        <View style={[styles.flex, styles.content]}>
          <View style={styles.successCard}>
            {/* 注册成功是成就：暖橙色图标（不用 emoji） */}
            <Icon name="done" size={44} color={warm.icon} />
            <Text style={styles.successTitle}>You’re signed up!</Text>
            <Text style={styles.successText}>
              {guestKept
                ? 'Your account is ready, but your progress so far couldn’t be moved into it. It’s still on this phone under your guest profile: sign in to use your new account, and sign out any time to get back to it.'
                : 'Your account is ready. Sign in to continue.'}
            </Text>
          </View>
        </View>
        <View style={styles.footer}>
          <PrimaryButton title="Sign in now" onPress={() => router.replace('/login')} />
        </View>
      </Screen>
    );
  }

  return (
    <Screen>
      <NavBar title="Sign up" left={<NavButton label="Home" direction="back" disabled={loading} onPress={() => router.replace('/')} />} />

      <KeyboardAvoidingView style={styles.flex} behavior="padding">
        <ScrollView style={styles.flex} contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
          <Text style={styles.subtitle}>Create an account to keep your progress on any device.</Text>

          {error && <FormError message={error} />}

          <View style={styles.fields}>
            <FormField
              label="Username"
              value={username}
              onChangeText={setUsername}
              placeholder="Username"
              editable={!loading}
              textContentType="username"
              autoComplete="username"
            />
            <FormField
              label="Email (optional)"
              value={email}
              onChangeText={setEmail}
              placeholder="Email"
              editable={!loading}
              keyboardType="email-address"
              textContentType="emailAddress"
              autoComplete="email"
            />
            <FormField
              label="Password"
              password
              value={password}
              onChangeText={setPassword}
              placeholder="At least 6 characters"
              editable={!loading}
              textContentType="newPassword"
              autoComplete="new-password"
            />
            <FormField
              label="Confirm password"
              password
              value={confirmPassword}
              onChangeText={setConfirmPassword}
              placeholder="Type the password again"
              editable={!loading}
              textContentType="newPassword"
              autoComplete="new-password"
            />

            <View style={styles.langField}>
              <Text style={styles.label}>Native language</Text>
              {/* 选中样式同练习选项：靛蓝细框加浅靛蓝底 */}
              <View style={styles.langWrap} accessibilityRole="radiogroup">
                {LANGUAGES.map(lang => {
                  const active = nativeLanguage === lang;
                  return (
                    <Pressable
                      key={lang}
                      style={[styles.langChip, active && styles.langChipActive]}
                      disabled={loading}
                      onPress={() => setNativeLanguage(lang)}
                      accessibilityRole="radio"
                      accessibilityState={{ selected: active }}
                    >
                      <Text style={[styles.langText, active && styles.langTextActive]}>{lang}</Text>
                    </Pressable>
                  );
                })}
              </View>
            </View>
          </View>

          <PrimaryButton title="Sign up" onPress={handleSubmit} loading={loading} />

          <Pressable style={styles.linkBtn} disabled={loading} onPress={() => router.replace('/login')} accessibilityRole="link">
            <Text style={styles.linkText}>
              Already have an account? <Text style={styles.linkStrong}>Sign in</Text>
            </Text>
          </Pressable>
        </ScrollView>
      </KeyboardAvoidingView>
    </Screen>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  content: { paddingHorizontal: spacing.xl, paddingTop: spacing.md, paddingBottom: spacing.xl, gap: spacing.xl },
  subtitle: { ...textStyle.body, color: ios.secondaryLabel },
  fields: { gap: spacing.lg },
  label: { ...textStyle.subheadline, fontWeight: '600', color: ios.secondaryLabel, paddingHorizontal: spacing.xs },
  langField: { gap: 6 },
  langWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  langChip: {
    minHeight: 40,
    paddingHorizontal: spacing.lg,
    borderRadius: 20,
    borderWidth: 2,
    borderColor: 'transparent',
    backgroundColor: ios.surface,
    alignItems: 'center',
    justifyContent: 'center',
  },
  langChipActive: { borderColor: ios.tint, backgroundColor: ios.tintBg },
  langText: { fontSize: 15, fontWeight: '500', color: ios.label },
  langTextActive: { fontWeight: '600' },
  linkBtn: { minHeight: 44, alignItems: 'center', justifyContent: 'center' },
  linkText: { ...textStyle.subheadline, color: ios.secondaryLabel },
  linkStrong: { fontWeight: '600', color: ios.tint },
  successCard: { backgroundColor: ios.surface, borderRadius: 22, padding: spacing['2xl'], alignItems: 'center', gap: spacing.sm },
  successTitle: { ...textStyle.title2, color: ios.label, marginTop: spacing.xs },
  successText: { ...textStyle.body, color: ios.secondaryLabel, textAlign: 'center' },
  footer: { paddingHorizontal: spacing.xl, paddingVertical: spacing.sm },
});
