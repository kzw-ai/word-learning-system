// 源文件：pages/login.tsx（网页版）。RN 版：凭证写 SecureStore，跳转用 router.replace。
import { router, useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, KeyboardAvoidingView, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { FormError, FormField, FormSwitch } from '@/components/Form';
import NavBar, { NavButton } from '@/components/NavBar';
import PrimaryButton from '@/components/PrimaryButton';
import Screen from '@/components/Screen';
import { authenticatedFetch } from '@/lib/authClient';
import { beginAuthTransition, setActiveAuthUserId } from '@/lib/authHeaders';
import { persistSignIn } from '@/lib/signInPersistence';
import { markIdentityVerified } from '@/lib/answerOutbox';
import { useLearningContext } from '@/context/LearningContext';
import { ios, spacing, textStyle } from '@/theme';
import { addBackListener } from '@/lib/expiredPrompt';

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
      const sub = addBackListener(() => {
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
          // 保存凭证（勾了保持登录时先记待清理记号、最后才撤，见 persistSignIn）；没保存住只保留内存凭证
          const saved = await persistSignIn(result.data, keepSignedIn);
          // 凭证已经换成这次登录的：身份切换做完，不看登录页还在不在（页面中途被关掉就停下的话，
          // 界面还是原来的身份，请求却带着新账号的内存凭证）。只有页面上的事（清密码、提示、跳转）看页面在不在
          // 刚从服务器登录拿到的凭证：身份确认过了（补传收到 403 可以当真拒收，见 answerOutbox）
          markIdentityVerified(result.data.user_id);
          setActiveAuthUserId(result.data.user_id);
          endTransition();
          setUserId(result.data.user_id);
          if (!mountedRef.current) return;
          setPassword('');
          if (keepSignedIn && !saved) {
            // 勾了保持登录但凭证存不进本机（重试过）：这次照常能学，告诉学习者下次打开要重新登录，不悄悄变成访客。
            // 先提示、学习者点了再跳首页：页面转场时弹的提示在 iOS 上可能被吞掉。提示开着时返回键被
            // 提交中的拦截挡住（安卓返回键关掉提示也算看过）
            await new Promise<void>(resolve => {
              let done = false;
              const finish = () => {
                if (!done) {
                  done = true;
                  resolve();
                }
              };
              Alert.alert(
                'Couldn’t keep you signed in',
                'You’re signed in for now, but this device couldn’t save your sign-in. You’ll need to sign in again the next time you open the app.',
                [{ text: 'OK', onPress: finish }],
                { cancelable: true, onDismiss: finish },
              );
            });
            if (!mountedRef.current) return;
          }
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
