// 源文件：pages/register.tsx（网页版）。RN 版：跳转用 router.replace。
import { router, useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useRef, useState, type ComponentRef } from 'react';
import { KeyboardAvoidingView, StyleSheet, View, type ScrollView, type TextInput } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Text from '@/components/Text';
import { FormField, FormLink } from '@/components/Form';
import Icon from '@/components/Icon';
import NavBar, { NavIconButton } from '@/components/NavBar';
import PageTitle from '@/components/PageTitle';
import NoticeLine from '@/components/NoticeLine';
import PrimaryButton from '@/components/PrimaryButton';
import Screen from '@/components/Screen';
import { useSignIn } from '@/hooks/useSignIn';
import { authenticatedFetch, isAuthSessionChanged } from '@/lib/authClient';
import { getSignInCount } from '@/lib/authHeaders';
import { isTemporaryGuestId, storedGuestId } from '@/lib/guestIdentity';
import { LOCAL_STEP_TIMEOUT_MS } from '@/lib/storage';
import { withTimeout } from '@/lib/withTimeout';
import { rotateGuestAfterSignUp, signUpIdentity } from '@/lib/signInPersistence';
import { drainOutbox, flushOutboxLater, holdOutbox, moveOutbox } from '@/lib/answerOutbox';
import { holdReviewAnswers, moveReviewData } from '@/lib/reviewRound';
import { clearLocalSession } from '@/context/LearningSessionContext';
import { useLearningContext } from '@/context/LearningContext';
import { ios, textStyle, tidyText, useScreenClass } from '@/theme';
import { addBackListener } from '@/lib/expiredPrompt';

const STILL_LOADING = 'We’re still loading your sign-in on this device. Try again in a moment.';
const ANSWERS_WAITING = 'Some of your answers haven’t been saved yet. Check your connection and try again.';
// 注册请求发出前身份变了（另一个页面登录、退出了）：请求没发，账号没建
const SIGN_IN_CHANGED = 'Your sign-in changed before we could create your account. Please try again.';

type Field = 'username' | 'email' | 'password' | 'confirmPassword';
/** 服务器说的是哪一格：写到那一格下面，光标也移过去（同网页） */
const fieldOf = (message: string): Field | null =>
  /email/i.test(message) && !/^Usernames/.test(message) ? 'email' : /username/i.test(message) && !/password/i.test(message) ? 'username'
    : /password/i.test(message) && !/username/i.test(message) ? 'password' : null;

export default function Register() {
  const { setUserId } = useLearningContext();
  const { short } = useScreenClass();
  const insets = useSafeAreaInsets();
  const signIn = useSignIn();
  const [username, setUsername] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<Field, string>>>({});
  const inputs = {
    username: useRef<ComponentRef<typeof TextInput>>(null),
    email: useRef<ComponentRef<typeof TextInput>>(null),
    password: useRef<ComponentRef<typeof TextInput>>(null),
    confirmPassword: useRef<ComponentRef<typeof TextInput>>(null),
  };
  // 服务器说哪一格不对：输入框解开以后才聚焦得上（提交中是锁着的）
  const [focusField, setFocusField] = useState<Field | null>(null);
  useEffect(() => {
    if (loading || !focusField) return;
    inputs[focusField].current?.focus();
    setFocusField(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loading, focusField]);
  const [success, setSuccess] = useState(false);
  // 注册完接着用同一个账号密码登录上了；没登上（或者访客记录没并进去）时请人自己去登录页
  const [signedIn, setSignedIn] = useState(false);
  // 注册成功但访客进度没能并进新账号（留在本机的访客身份下）
  const [guestKept, setGuestKept] = useState(false);
  // 出错的一格连同说明滚进来，见 FormField 的 scroll
  const scrollRef = useRef<ComponentRef<typeof ScrollView>>(null);
  const submittingRef = useRef(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  /** 没注册就离开：先清空密码。带着填了一半的密码离开，系统会问要不要存密码，存下的是没用过的 */
  const leaveTo = (path: '/settings' | '/login') => {
    setPassword('');
    setConfirmPassword('');
    router.replace(path);
  };

  useFocusEffect(
    useCallback(() => {
      const sub = addBackListener(() => {
        if (submittingRef.current) return true;
        setPassword('');
        setConfirmPassword('');
        router.replace('/settings');
        return true;
      });
      return () => sub.remove();
    }, [])
  );

  const handleSubmit = async () => {
    if (submittingRef.current) return;
    setError(null);
    // 一次把每一格的问题都标出来，光标移到第一处（顺序同表单，从上到下）
    const name = username.trim();
    const address = email.trim();
    const problems: Record<Field, string | undefined> = {
      username: !name ? 'Enter a username.' : name.includes('@') ? 'Usernames can’t contain @. Put your email in the email field.'
        : name.length < 2 || name.length > 30 ? 'Use 2 to 30 characters.' : undefined,
      email: address && !/^\S+@\S+\.\S+$/.test(address) ? 'Enter a full email address, or leave it empty.' : undefined,
      password: password.length < 6 ? 'Use at least 6 characters.' : undefined,
      confirmPassword: password !== confirmPassword ? 'The passwords don’t match.' : undefined,
    };
    setFieldErrors(problems);
    const first = (Object.keys(problems) as Field[]).find(field => problems[field]);
    if (first) {
      inputs[first].current?.focus();
      return;
    }
    submittingRef.current = true;
    setLoading(true);
    // 点 Sign up 这一刻登录过几次：注册回来时别的页面已经登录了别的账号，就不自动登录，不把人换走
    const signInsAtSubmit = getSignInCount();
    let releaseOutbox: () => void = () => undefined;
    let releaseReview: (() => void) | null = null;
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
          setError(ANSWERS_WAITING);
          return;
        }
        if (drained === 'unreadable') {
          setError('We couldn’t read the answers saved on this device. Please try again.');
          return;
        }
        // 混合复习的作答是另一条队列，一样先交完
        releaseReview = await holdReviewAnswers(submittedGuestId);
        if (!mountedRef.current) return;
        if (!releaseReview) {
          setError(ANSWERS_WAITING);
          return;
        }
      }
      await submitRegistration(submittedGuestId, signInsAtSubmit);
    } finally {
      releaseOutbox();
      releaseReview?.();
      // 没传完就不注册了：交接结束后让补传接着在后台传（等注册那轮停下再开一轮，不受注册的时限），
      // 下次点注册时多半已经传完
      if (pendingGuest) void flushOutboxLater(pendingGuest);
      submittingRef.current = false;
      if (mountedRef.current) setLoading(false);
    }
  };

  const submitRegistration = async (submittedGuestId: string | null, signInsAtSubmit: number) => {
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
        // 混合复习没做完的一轮、今天的安排也改到新账号名下：登录以后接着做，用的还是同一节会话
        await Promise.race([
          Promise.all([moveOutbox(submittedGuestId, newUserId), moveReviewData(submittedGuestId, newUserId)]),
          new Promise(resolve => setTimeout(resolve, 10_000)),
        ]);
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
        if (!mountedRef.current) return;
        // 直接登录，不用把刚填的再填一遍（自己的手机，保持登录默认开着，同登录页）。
        // 访客记录没并进去的先说清楚：登录以后看不到它，会以为丢了
        if (!mergeFailed && getSignInCount() === signInsAtSubmit) {
          const outcome = await signIn({ username, password, keepSignedIn: true });
          if (outcome.status === 'left') return;
          setSignedIn(outcome.status === 'signed-in');
        }
        setSuccess(true);
      } else {
        const message: string = result.error || 'Sign-up failed. Please try again.';
        const field = fieldOf(message);
        if (field) {
          setFieldErrors({ [field]: /[.!?]$/.test(message) ? message : `${message}.` });
          setFocusField(field);
        } else {
          setError(message);
        }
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
      <Screen
        center
        nav={<NavBar />}
        footer={signedIn
          ? <PrimaryButton title="Continue" onPress={() => router.replace('/')} />
          : <PrimaryButton title="Sign in" onPress={() => router.replace('/login')} />}
      >
        {/* 办成了一件事：绿勾。橙色徽章只留给学习上的成就 */}
        <Icon name="correct" size={44} color={ios.green} />
        <PageTitle
          center
          sub={guestKept
            ? 'Your account is ready, but your progress so far couldn’t be moved into it. It’s still on this device under your guest profile: sign in to use your new account, and sign out any time to get back to it.'
            : signedIn ? 'You’re signed in, and your progress is saved to your account.' : 'Your account is ready. Sign in to start using it.'}
        >
          You’re signed up!
        </PageTitle>
      </Screen>
    );
  }

  const change = (field: Field, set: (text: string) => void) => (text: string) => {
    set(text);
    setFieldErrors(f => ({ ...f, [field]: undefined }));
  };

  return (
    // 键盘出来时整页让出它的高度，按钮停在键盘上面。底栏让开屏幕底部横条的那一截藏到键盘后面，不然按钮离键盘空一大块
    <KeyboardAvoidingView style={styles.page} behavior="padding" keyboardVerticalOffset={-insets.bottom}>
      <Screen
        nav={<NavBar left={<NavIconButton kind="back" label="Back to settings" disabled={loading} onPress={() => leaveTo('/settings')} />} />}
        // 四格填下来，矮屏上跟在表单后面的按钮要滚很远才看到：固定在屏幕底部，出错的话也写在它上面
        footer={
          <>
            {error && <NoticeLine style={styles.error}>{error}</NoticeLine>}
            <PrimaryButton title="Sign up" onPress={handleSubmit} loading={loading} />
          </>
        }
        style={[styles.content, short && styles.contentShort]}
        scrollRef={scrollRef}
        scroll={{ keyboardShouldPersistTaps: 'handled' }}
      >
        <PageTitle sub="Keep your progress on every device.">Sign up</PageTitle>

        <View style={[styles.fields, short && styles.fieldsShort]}>
          <FormField
            ref={inputs.username}
            scroll={scrollRef}
            label="Username"
            value={username}
            onChangeText={change('username', setUsername)}
            error={fieldErrors.username}
            editable={!loading}
            textContentType="username"
            autoComplete="username-new"
            returnKeyType="next"
            submitBehavior="submit"
            onSubmitEditing={() => inputs.email.current?.focus()}
          />
          <FormField
            ref={inputs.email}
            scroll={scrollRef}
            label="Email (optional)"
            hint="You can sign in with it"
            value={email}
            onChangeText={change('email', setEmail)}
            error={fieldErrors.email}
            editable={!loading}
            keyboardType="email-address"
            textContentType="emailAddress"
            autoComplete="email"
            returnKeyType="next"
            submitBehavior="submit"
            onSubmitEditing={() => inputs.password.current?.focus()}
          />
          <FormField
            ref={inputs.password}
            scroll={scrollRef}
            label="Password"
            hint="At least 6 characters"
            password
            value={password}
            onChangeText={change('password', setPassword)}
            error={fieldErrors.password}
            editable={!loading}
            textContentType="newPassword"
            autoComplete="new-password"
            returnKeyType="next"
            submitBehavior="submit"
            onSubmitEditing={() => inputs.confirmPassword.current?.focus()}
          />
          <FormField
            ref={inputs.confirmPassword}
            scroll={scrollRef}
            label="Confirm password"
            password
            value={confirmPassword}
            onChangeText={change('confirmPassword', setConfirmPassword)}
            error={fieldErrors.confirmPassword}
            editable={!loading}
            textContentType="newPassword"
            autoComplete="new-password"
            returnKeyType="go"
            onSubmitEditing={handleSubmit}
          />
          {/* 现在没有找回密码：填的时候就说，不等忘了才知道 */}
          <Text style={[styles.note, short && styles.noteShort]} {...tidyText}>{'Keep\u00a0your\u00a0password\u00a0safe. It\u00a0can’t\u00a0be\u00a0reset\u00a0yet.'}</Text>
        </View>

        <View>
          <FormLink action="Sign in" disabled={loading} onPress={() => leaveTo('/login')}>Already have an account?</FormLink>
          <FormLink action="Privacy policy" disabled={loading} onPress={() => router.push('/privacy')} />
        </View>
      </Screen>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: ios.surface },
  content: { gap: 20 },
  contentShort: { gap: 8 },
  fields: { gap: 16 },
  fieldsShort: { gap: 8 },
  note: { ...textStyle.note, color: ios.secondary, marginTop: -6 },
  noteShort: { marginTop: 0 },
  error: { marginBottom: 12 },
});
