// 源文件：pages/login.tsx（网页版）。RN 版：凭证写 SecureStore（见 useSignIn），跳转用 router.replace。
import { router, useFocusEffect } from 'expo-router';
import { useCallback, useRef, useState, type ComponentRef } from 'react';
import { KeyboardAvoidingView, StyleSheet, View, type TextInput } from 'react-native';
import { FormField, FormLink, FormSwitch } from '@/components/Form';
import NavBar, { NavIconButton } from '@/components/NavBar';
import PageTitle from '@/components/PageTitle';
import NoticeLine from '@/components/NoticeLine';
import PrimaryButton from '@/components/PrimaryButton';
import Screen from '@/components/Screen';
import ScrollArea from '@/components/ScrollArea';
import { useSignIn } from '@/hooks/useSignIn';
import { spacing } from '@/theme';
import { addBackListener } from '@/lib/expiredPrompt';

export default function Login() {
  const signIn = useSignIn();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [rememberMe, setRememberMe] = useState(true);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // 哪一格没填
  const [fieldErrors, setFieldErrors] = useState<{ username?: string; password?: string }>({});
  const usernameRef = useRef<ComponentRef<typeof TextInput>>(null);
  const passwordRef = useRef<ComponentRef<typeof TextInput>>(null);
  const submittingRef = useRef(false);
  const badPasswords = useRef(0);
  // 这个登录页是不是在最前面：深链接又打开了一个登录页时，前一个登录完不再跳转（由最前面的那个来）
  const focusedRef = useRef(false);

  /** 没登录就离开：先清空密码。带着填了一半的密码离开，系统会问要不要存密码，存下的是没验证过的 */
  const leaveTo = (path: '/settings' | '/register') => {
    setPassword('');
    router.replace(path);
  };

  useFocusEffect(
    useCallback(() => {
      focusedRef.current = true;
      const sub = addBackListener(() => {
        if (submittingRef.current) return true;
        setPassword('');
        router.replace('/settings');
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
    const missing = {
      username: username.trim() ? undefined : 'Enter your username or email.',
      password: password ? undefined : 'Enter your password.',
    };
    setFieldErrors(missing);
    setError(null);
    if (missing.username || missing.password) {
      (missing.username ? usernameRef : passwordRef).current?.focus();
      return;
    }
    submittingRef.current = true;
    setLoading(true);
    const result = await signIn({ username, password, keepSignedIn: rememberMe });
    submittingRef.current = false;
    if (result.status === 'left') return;
    // 另一个登录页又提交成功了、排在后面，或者它在最前面（深链接又打开了一个，可能还在提交）：
    // 这次登录会被它取代，不跳首页（由它来）
    if (result.status === 'signed-in' && focusedRef.current) {
      router.replace('/');
      return;
    }
    setLoading(false);
    if (result.status === 'failed') {
      if (result.badPassword) badPasswords.current += 1;
      // 现在没有找回密码：连着两次不对，多半是忘了，说清楚，不让人一直找「Forgot password」（同网页）
      setError(result.badPassword && badPasswords.current > 1
        ? `${result.error.replace(/([^.!?])$/, '$1.')} Passwords can’t be reset yet, so if you’ve forgotten yours, you’ll need a new account.`
        : result.error);
    } else setPassword('');
  };

  return (
    <Screen bare>
      <NavBar left={<NavIconButton kind="back" label="Back to settings" disabled={loading} onPress={() => leaveTo('/settings')} />} />

      <KeyboardAvoidingView style={styles.flex} behavior="padding">
        <ScrollArea contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
          <PageTitle sub="Keep your progress on every device.">Sign in</PageTitle>
          <View style={styles.fields}>
            <FormField
              ref={usernameRef}
              label="Username or email"
              value={username}
              onChangeText={text => {
                setUsername(text);
                setFieldErrors(f => ({ ...f, username: undefined }));
              }}
              error={fieldErrors.username}
              editable={!loading}
              textContentType="username"
              autoComplete="username"
              returnKeyType="next"
              submitBehavior="submit"
              onSubmitEditing={() => passwordRef.current?.focus()}
            />
            <FormField
              ref={passwordRef}
              label="Password"
              password
              value={password}
              onChangeText={text => {
                setPassword(text);
                setFieldErrors(f => ({ ...f, password: undefined }));
              }}
              error={fieldErrors.password}
              editable={!loading}
              textContentType="password"
              autoComplete="current-password"
              returnKeyType="go"
              onSubmitEditing={handleSubmit}
            />
            <FormSwitch label="Keep me signed in for 7 days" value={rememberMe} onValueChange={setRememberMe} disabled={loading} />
          </View>

          {/* 报错写在按钮正上方：键盘开着时也看得到 */}
          <View style={styles.submit}>
            {error && <NoticeLine>{error}</NoticeLine>}
            <PrimaryButton title="Sign in" onPress={handleSubmit} loading={loading} />
          </View>

          <View>
            <FormLink action="Sign up" disabled={loading} onPress={() => leaveTo('/register')}>No account yet?</FormLink>
            <FormLink action="Privacy policy" disabled={loading} onPress={() => router.push('/privacy')} />
          </View>
        </ScrollArea>
      </KeyboardAvoidingView>
    </Screen>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  content: { paddingHorizontal: spacing.xl, paddingVertical: spacing.lg, gap: spacing.xl },
  fields: { gap: spacing.lg },
  submit: { gap: spacing.md },
});
