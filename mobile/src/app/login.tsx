// 源文件：pages/login.tsx（网页版）。RN 版：凭证写 SecureStore，跳转用 router.replace。
import { router, useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { BackHandler, KeyboardAvoidingView, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { FormError, FormField, FormSwitch } from '@/components/Form';
import NavBar, { NavButton } from '@/components/NavBar';
import PrimaryButton from '@/components/PrimaryButton';
import Screen from '@/components/Screen';
import { authenticatedFetch } from '@/lib/authClient';
import { beginAuthTransition, setActiveAuthUserId, setInMemorySession } from '@/lib/authHeaders';
import { AUTH_KEYS, removeSecure, setSecure } from '@/lib/storage';
import { useLearningContext } from '@/context/LearningContext';
import { ios, spacing, textStyle } from '@/theme';

export default function Login() {
  const { setUserId } = useLearningContext();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [rememberMe, setRememberMe] = useState(true);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submittingRef = useRef(false);
  const mountedRef = useRef(true);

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
    const trimmedUser = username.trim();
    if (!trimmedUser || !password) {
      setError('Please enter your username and password.');
      return;
    }
    submittingRef.current = true;
    setLoading(true);
    const keepSignedIn = rememberMe;
    try {
      // 登录不并库（后端 login 不读 X-Guest-Id）；只有注册才把访客记录并入账号
      const response = await authenticatedFetch('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ username: trimmedUser, password, remember_me: keepSignedIn }),
      });
      const result = await response.json();
      if (!mountedRef.current) return;
      if (result.success) {
        // 写入新账号凭证期间标记认证过渡态，防止旧访客 tracker 携带新账号 token 发送请求或期间新建错误 tracker
        const endTransition = beginAuthTransition();
        try {
          if (keepSignedIn) {
            setInMemorySession(null, null);
            await setSecure('session_token', result.data.session_token);
            await setSecure('user_id', result.data.user_id);
            await setSecure('username', result.data.username);
          } else {
            // 未勾选保持 7 天登录：仅保留内存凭证，冷启后退出登录
            for (const key of AUTH_KEYS) await removeSecure(key);
            setInMemorySession(result.data.session_token, result.data.username);
          }
          if (!mountedRef.current) return;
          setPassword('');
          setActiveAuthUserId(result.data.user_id);
          endTransition();
          setUserId(result.data.user_id);
          router.replace('/');
        } finally {
          endTransition();
        }
      } else {
        setError(result.error || 'Sign-in failed');
      }
    } catch {
      if (mountedRef.current) setError('Network error. Please try again later.');
    } finally {
      submittingRef.current = false;
      if (mountedRef.current) setLoading(false);
    }
  };

  return (
    <Screen>
      <NavBar title="Sign in" left={<NavButton label="Home" direction="back" disabled={loading} onPress={() => router.replace('/')} />} />

      <KeyboardAvoidingView style={styles.flex} behavior="padding">
        <ScrollView style={styles.flex} contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
          <Text style={styles.subtitle}>Sign in to continue learning.</Text>

          {error && <FormError message={error} />}

          <View style={styles.fields}>
            <FormField
              label="Username or email"
              value={username}
              onChangeText={setUsername}
              placeholder="Username or email"
              editable={!loading}
              textContentType="username"
              autoComplete="username"
            />
            <FormField
              label="Password"
              password
              value={password}
              onChangeText={setPassword}
              placeholder="Password"
              editable={!loading}
              textContentType="password"
              autoComplete="current-password"
              returnKeyType="go"
              onSubmitEditing={handleSubmit}
            />
            <FormSwitch label="Keep me signed in for 7 days" value={rememberMe} onValueChange={setRememberMe} disabled={loading} />
          </View>

          <PrimaryButton title="Sign in" onPress={handleSubmit} loading={loading} />

          <Pressable style={styles.linkBtn} disabled={loading} onPress={() => router.replace('/register')} accessibilityRole="link">
            <Text style={styles.linkText}>
              No account yet? <Text style={styles.linkStrong}>Sign up</Text>
            </Text>
          </Pressable>

          <Pressable style={styles.linkBtn} disabled={loading} onPress={() => router.push('/privacy')} accessibilityRole="link">
            <Text style={styles.linkText}>Privacy policy</Text>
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
  linkBtn: { minHeight: 44, alignItems: 'center', justifyContent: 'center' },
  linkText: { ...textStyle.subheadline, color: ios.secondaryLabel },
  linkStrong: { fontWeight: '600', color: ios.tint },
});
