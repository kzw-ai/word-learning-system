// 源文件：pages/login.tsx（网页版）。RN 版：凭证写 SecureStore，跳转用 router.replace。
import { router, useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { KeyboardAvoidingView, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { FormError, FormField, FormSwitch } from '@/components/Form';
import NavBar, { NavButton } from '@/components/NavBar';
import PrimaryButton from '@/components/PrimaryButton';
import Screen from '@/components/Screen';
import { authenticatedFetch } from '@/lib/authClient';
import { setActiveAuthUserId } from '@/lib/authHeaders';
import { commitSignIn, startSignInAttempt } from '@/lib/signInPersistence';
import { dismissSignInNotice, showSignInNotice } from '@/lib/signInNotice';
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
  // 这个登录页是不是在最前面：深链接又打开了一个登录页时，前一个登录完不再提示、跳转（由最前面的那个来）
  const focusedRef = useRef(false);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useFocusEffect(
    useCallback(() => {
      focusedRef.current = true;
      const sub = addBackListener(() => {
        if (submittingRef.current) return true;
        router.replace('/');
        return true;
      });
      return () => {
        focusedRef.current = false;
        sub.remove();
      };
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
    // 取号：响应回来时比它后提交的登录已经在保存了，这次就不保存（以学习者最后一次提交为准，见 commitSignIn）
    const attempt = startSignInAttempt();
    try {
      // 登录不并库（后端 login 不读 X-Guest-Id）；只有注册才把访客记录并入账号
      const response = await authenticatedFetch('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ username: trimmedUser, password, remember_me: keepSignedIn }),
      });
      const result = await response.json();
      if (!mountedRef.current) return;
      if (result.success) {
        // 保存凭证（勾了保持登录时先记待清理记号、最后才撤，见 persistSignIn）；没保存住只保留内存凭证。
        // 和别的登录页实例提交的登录排队，一次做完（发布了身份）才轮到下一次，见 commitSignIn
        const { saved, superseded, uncertain } = await commitSignIn(result.data, keepSignedIn, () => {
          // 凭证已经换成这次登录的：身份切换做完，不看登录页还在不在（页面中途被关掉就停下的话，
          // 界面还是原来的身份，请求却带着新账号的内存凭证）。只有页面上的事（清密码、提示、跳转）看页面在不在
          // 刚从服务器登录拿到的凭证：身份确认过了（补传收到 403 可以当真拒收，见 answerOutbox）
          markIdentityVerified(result.data.user_id);
          setActiveAuthUserId(result.data.user_id);
          setUserId(result.data.user_id);
        }, attempt);
        // 这次登录生效了（没被后来的取代）：按它的结果给提示，或者收起之前那次登录的提示（已经过时）。
        // 不管登录页还在不在、在不在最前面：提示层在根布局上（见 SignInNotice），页面被盖住时没有别人替它说；
        // 也不等学习者关掉它（不用系统提示框，iOS 上不会被别的提示框挤掉、让页面一直停在提交中）
        if (!superseded) {
          // 说不准下次打开是什么状态（见 SignInSaveResult）：不管勾没勾保持登录都说，不承诺下次要重新登录
          if (uncertain) showSignInNotice('uncertain');
          // 勾了保持登录但凭证存不进本机（重试过）：这次照常能学，告诉学习者下次打开要重新登录，不悄悄变成访客
          else if (keepSignedIn && !saved) showSignInNotice('not-saved');
          else dismissSignInNotice();
        }
        if (!mountedRef.current) return;
        setPassword('');
        // 另一个登录页又提交成功了、排在后面，或者比这次后提交的已经先保存了（这次没保存），或者它在最前面
        // （深链接又打开了一个，可能还在提交）：这次登录会被它取代，不跳首页（由它来）
        if (superseded || !focusedRef.current) return;
        router.replace('/');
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
