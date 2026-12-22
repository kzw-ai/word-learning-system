// 源文件：pages/register.tsx（网页版）。RN 版：跳转用 router.replace。
import { router, useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { KeyboardAvoidingView, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { FormError, FormField } from '@/components/Form';
import Icon from '@/components/Icon';
import NavBar, { NavButton } from '@/components/NavBar';
import PrimaryButton from '@/components/PrimaryButton';
import Screen from '@/components/Screen';
import { authenticatedFetch, isAuthSessionChanged } from '@/lib/authClient';
import { isTemporaryGuestId, storedGuestId } from '@/lib/guestIdentity';
import { LOCAL_STEP_TIMEOUT_MS } from '@/lib/storage';
import { withTimeout } from '@/lib/withTimeout';
import { rotateGuestAfterSignUp, signUpIdentity } from '@/lib/signInPersistence';
import { drainOutbox, flushOutboxLater, holdOutbox, moveOutbox } from '@/lib/answerOutbox';
import { clearLocalSession } from '@/context/LearningSessionContext';
import { useLearningContext } from '@/context/LearningContext';
import { ios, spacing, textStyle, warm } from '@/theme';
import { addBackListener } from '@/lib/expiredPrompt';

const STILL_LOADING = 'We’re still loading your sign-in on this device. Try again in a moment.';
// 注册请求发出前身份变了（另一个页面登录、退出了）：请求没发，账号没建
const SIGN_IN_CHANGED = 'Your sign-in changed before we could create your account. Please try again.';

// 提交英文值、显示本族语写法（同网页 <option value>）：以前提交的是显示文字，和网页注册的账号对不上
const LANGUAGES = [
  { value: 'English', label: 'English' },
  { value: 'Spanish', label: 'Español' },
  { value: 'French', label: 'Français' },
  { value: 'German', label: 'Deutsch' },
  { value: 'Japanese', label: '日本語' },
  { value: 'Korean', label: '한국어' },
];

export default function Register() {
  const { setUserId } = useLearningContext();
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
    let releaseOutbox: () => void = () => undefined;
    let pendingGuest: string | null = null;
    try {
      // 交接哪个访客（先同步判断）：生效的是访客才交接它；登录着的照常注册，不交接、不读访客 ID，请求也不带身份，
      // 见 signUpIdentity
      const identity = signUpIdentity();
      if (identity.kind === 'not-ready') {
        setError(STILL_LOADING);
        return;
      }
      let submittedGuestId: string | null = null;
      if (identity.kind === 'guest') {
        // 生效的是访客时本次运行已经定下了它（直接从内存给出）；万一要读存储、存储卡住，也不一直转圈
        const storedGuest = await withTimeout(storedGuestId(), LOCAL_STEP_TIMEOUT_MS, 'Guest ID did not load')
          .catch(() => undefined);
        // 这次启动时存储读不出来、用的是临时访客 ID：存储里可能还有原来的访客（之前学的都在它名下），
        // 这时注册只会把临时的这个并进账号。先不注册，重开 App 读到原来的访客再注册
        if (isTemporaryGuestId(storedGuest)) {
          setError('We couldn’t load your progress on this device. Close and reopen the app, then try again.');
          return;
        }
        // 读不出、和生效的访客对不上（期间换了身份）：先不注册
        if (storedGuest !== identity.guestId) {
          setError(STILL_LOADING);
          return;
        }
        submittedGuestId = storedGuest;
      }
      // 注册期间这个访客的待传作答由这里交接：回前台、启动的普通补传先停（注册请求在路上、服务器已经并完时
      // 再按访客补传，就落在没人用的访客名下了）
      if (submittedGuestId) releaseOutbox = holdOutbox(submittedGuestId);
      // 访客还有没传上的作答（离线练过）：先全部传上（正在补传的等它停，期间新记下的也传，最多等十几秒），
      // 注册时服务器才能把它们并进新账号。没传完就先不注册：注册时队列空着、也没有在途的补传，
      // 才不会有作答在服务器合并之后才按访客到达（落在没人用的访客名下，或者被当成别人的会话拒收删掉）。
      // 本机记下的作答读不出来时也先不注册：不知道里面有没有没传上的
      if (submittedGuestId) {
        const drained = await drainOutbox(submittedGuestId).catch(() => 'unreadable' as const);
        if (drained !== 'done') pendingGuest = submittedGuestId;
        if (!mountedRef.current) return;
        if (drained === 'stopped') {
          setError('Some of your answers haven’t been saved yet. Check your connection and try again.');
          return;
        }
        if (drained === 'unreadable') {
          setError('We couldn’t read the answers saved on this device. Please try again.');
          return;
        }
      }
      await submitRegistration(submittedGuestId);
    } finally {
      releaseOutbox();
      // 没传完就不注册了：交接结束后让补传接着在后台传（等注册那轮停下再开一轮，不受注册的时限），
      // 下次点注册时多半已经传完
      if (pendingGuest) void flushOutboxLater(pendingGuest);
      submittingRef.current = false;
      if (mountedRef.current) setLoading(false);
    }
  };

  const submitRegistration = async (submittedGuestId: string | null) => {
    // 交接访客：传空作答期间可能换了身份（另一个页面登录了），发请求前再核对一次，带上这时的认证代次：
    // 请求头只有这个访客的 X-Guest-Id，后端据此把访客期间的学习记录并入新账号。读请求头前后身份变了就不发
    let expectedAuthEpoch: number | undefined;
    if (submittedGuestId) {
      const now = signUpIdentity();
      if (now.kind !== 'guest' || now.guestId !== submittedGuestId) {
        setError(SIGN_IN_CHANGED);
        return;
      }
      expectedAuthEpoch = now.epoch;
    }
    try {
      const response = await authenticatedFetch('/api/auth/register', {
        method: 'POST',
        body: JSON.stringify({
          username: username.trim(),
          password,
          email: email.trim() || null,
          native_language: nativeLanguage,
        }),
        // 不交接访客（登录着注册）：请求不带身份，服务器不把哪个访客并进新账号
        ...(submittedGuestId ? { expectedAuthEpoch } : { withoutIdentity: true }),
      });
      const result = await response.json();
      // 账号建好了，但访客记录没并进去（后端只在注册时合并一次，之后登录不会再并）：
      // 这时不能清访客缓存、换访客 ID，否则访客的学习记录就再也找不回来。留着原访客身份，
      // 以后从账号退出时会回到这个访客，进度还在
      const mergeFailed = result.success && result.data?.guest_merge === 'failed';
      const newUserId = result.success && typeof result.data?.user_id === 'string' ? result.data.user_id : null;
      // 兜底：注册前已经传空，正常没有剩的；万一有（传空之后又记下的）改记到新账号名下，用这个账号登录后补传
      // （服务器上这些会话已经属于新账号，按访客再发会被拒；之后换了新访客 ID，旧访客的队列也没人补传了）。
      // 页面已经关了也要挪：服务器那边已经并完了
      // 最多等 10 秒：本机存储卡住时不能让注册页一直转圈（服务器那边账号已经建好了）
      if (submittedGuestId && !mergeFailed && newUserId) {
        await Promise.race([moveOutbox(submittedGuestId, newUserId), new Promise(resolve => setTimeout(resolve, 10_000))]);
      }
      if (!mountedRef.current) return;
      if (result.success) {
        setGuestKept(mergeFailed);
        // 换新的访客 ID：和登录排同一个队列，轮到它时页面还开着、仍是原访客、没有登录才换（避免慢请求覆盖已登录账号、
        // 两个注册页都换），见 rotateGuestAfterSignUp
        if (submittedGuestId && !mergeFailed) {
          await rotateGuestAfterSignUp(submittedGuestId, {
            stillWanted: () => mountedRef.current,
            clearOldGuest: clearLocalSession,
            publish: setUserId,
          });
        }
        if (mountedRef.current) setSuccess(true);
      } else {
        setError(result.error || 'Sign-up failed');
      }
    } catch (error) {
      if (!mountedRef.current) return;
      // 发请求前身份变了：请求没发出去
      if (isAuthSessionChanged(error)) {
        setError(SIGN_IN_CHANGED);
        return;
      }
      // 超时、断网：请求可能已经到了服务器、账号已经建好（只是响应没回来），再点注册会说用户名已被占用
      setError('We couldn’t confirm your sign-up. Check your connection. If the account was created, sign in with this username and password.');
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
              hint="At least 6 characters"
              password
              value={password}
              onChangeText={setPassword}
              placeholder="Password"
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
                  const active = nativeLanguage === lang.value;
                  return (
                    <Pressable
                      key={lang.value}
                      style={[styles.langChip, active && styles.langChipActive]}
                      disabled={loading}
                      onPress={() => setNativeLanguage(lang.value)}
                      accessibilityRole="radio"
                      accessibilityState={{ selected: active }}
                    >
                      <Text style={[styles.langText, active && styles.langTextActive]}>{lang.label}</Text>
                    </Pressable>
                  );
                })}
              </View>
            </View>
          </View>

          {/* 报错写在按钮正上方：表单长，写在最上面的话点完按钮看不到 */}
          <View style={styles.submit}>
            {error && <FormError message={error} />}
            <PrimaryButton title="Sign up" onPress={handleSubmit} loading={loading} />
          </View>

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
  submit: { gap: spacing.md },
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
