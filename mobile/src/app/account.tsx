// 账号页：登录后从这里退出登录 / 删除账号（Apple 5.1.1(v) 要求 App 内可删账号）。
import { router, useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { Alert, StyleSheet, View } from 'react-native';
import Icon from '@/components/Icon';
import Text from '@/components/Text';
import ListRow, { ListCard } from '@/components/ListRow';
import NavBar, { NavIconButton } from '@/components/NavBar';
import PageTitle from '@/components/PageTitle';
import NoticeLine from '@/components/NoticeLine';
import Screen from '@/components/Screen';
import { authenticatedFetch } from '@/lib/authClient';
import { clearOutbox } from '@/lib/answerOutbox';
import { getActiveAuthUserId, getAuthEpoch, getInMemoryUsername, snapshotSignIn } from '@/lib/authHeaders';
import { forgetReviewData, reviewAnswersLeft } from '@/lib/reviewRound';
import { getSecure } from '@/lib/storage';
import { isGuestId } from '@/lib/guestIdentity';
import { useLearningContext } from '@/context/LearningContext';
import { clearLocalSession } from '@/context/LearningSessionContext';
import { ios, textStyle } from '@/theme';
import { addBackListener, clearExpiredChoice, takeExpiredChoice } from '@/lib/expiredPrompt';

export default function Account() {
  const { userId, clearAuth } = useLearningContext();
  const [username, setUsername] = useState('');
  const [signingOut, setSigningOut] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  // 仅在账号页位于栈顶获得焦点时处理访客拦截和实体返回键，避免打开隐私页期间触发 401 时误替换隐私页
  useFocusEffect(
    useCallback(() => {
      // 退回了访客：登录失效时选了重新登录的去登录页（提示层已经在带过去，这里不抢着回首页），
      // 选了以访客继续、或别处退出的回首页
      if (userId && userId.startsWith('guest_')) {
        router.replace(takeExpiredChoice() === 'signIn' ? '/login' : '/');
        return;
      }
      const sub = addBackListener(() => {
        if (signingOut || deleting) return true;
        router.replace('/settings');
        return true;
      });
      return () => sub.remove();
    }, [userId, signingOut, deleting])
  );

  useEffect(() => {
    const mem = getInMemoryUsername();
    if (mem) {
      setUsername(mem);
      return;
    }
    getSecure('username').then(u => setUsername(u ?? ''));
  }, []);

  /**
   * 发请求前记下这次登录，请求回来后还是同一次才接着清理、跳转：请求慢的时候，登录失效提示可能已经清掉了这个身份、
   * 学习者又重新登录了（同一个账号也算），迟到的这次退出不能把新登录清掉。不比认证代次：前一个账号的清理这时才做完，
   * 结束过渡也会改代次，那样学习者后来点的退出就被吞掉了
   */
  const identitySnapshot = snapshotSignIn;

  /** 混合复习里还有没交上的作答：说清会怎样，问一句再退 */
  const confirmSignOut = (words: number) => new Promise<boolean>(resolve => {
    Alert.alert(
      'Sign out anyway?',
      `Your answers for ${words} ${words === 1 ? 'word' : 'words'} haven’t been sent yet. They’ll stay on this device and be sent the next time you sign in here.`,
      [
        { text: 'Stay signed in', style: 'cancel', onPress: () => resolve(false) },
        { text: 'Sign out', onPress: () => resolve(true) },
      ],
      { onDismiss: () => resolve(false) }
    );
  });

  const handleSignOut = async () => {
    // 自己退出：之前登录失效提示里的选择作废（不然退回访客时按它跳去登录页）
    clearExpiredChoice();
    setSigningOut(true);
    const stillSame = identitySnapshot();
    // 混合复习的作答先补交（最多等几秒）：退出以后就交不了了，换一台设备接着学时服务器上会少这几题
    const left = await reviewAnswersLeft(userId);
    // 他选了先不退，或者等的时候登录已经换了（不能把新登录的退掉）：不往下走
    if ((left > 0 && stillSame() && !(await confirmSignOut(left))) || !stillSame()) {
      setSigningOut(false);
      return;
    }
    try {
      // 先让服务端凭证失效（失败不阻塞退出，和网页版 useAuth.logout 一致）。正在切换身份（另一个登录页正在保存新凭证）
      // 时不发：拿到的可能是新账号的凭证，服务器会把刚登录的新账号退掉
      await authenticatedFetch('/api/auth/logout', { method: 'POST', expectedAuthEpoch: getAuthEpoch() }).catch(() => {});
    } finally {
      let signedOut = false;
      if (stillSame()) {
        await clearAuth({ clearLocalUserId: userId });
        // 退出期间又登录了（深链接进了登录页）：这次退出没做，不把登录页、登录后去的页面换回首页
        signedOut = isGuestId(getActiveAuthUserId());
      } else if (getActiveAuthUserId() !== userId) {
        // 身份已经换成别的（登录失效提示退回了访客、登了别的账号）：新身份不动，但原账号留在本机的学习位置照样清掉。
        // 同一个账号又登回来了就不清（新登录可能已经写了它）
        await clearLocalSession(userId);
      }
      if (signedOut) router.replace('/');
      // 没退成（期间换了登录）：页面不再停在「退出中」（退回了访客的，由上面的焦点处理带回首页）
      else setSigningOut(false);
    }
  };

  const handleDeleteAccount = async () => {
    clearExpiredChoice();
    setDeleting(true);
    setDeleteError(null);
    const stillSame = identitySnapshot();
    try {
      // 带上界面上的账号：钥匙串里的凭证和界面对不上时（凭证写到一半被打断之类），服务器拒绝，不删错号（同网页）
      const response = await authenticatedFetch('/api/auth/account/delete', {
        method: 'POST',
        body: JSON.stringify({ confirm_user_id: userId }),
      });
      const result = await response.json();
      if (response.ok && result.success) {
        // 后端删账号时会一并删 session；清掉该账号的本地缓存并退回原有独立访客身份（不轮换访客 ID，避免丢失未合并的访客记录）。
        // 本机还没传上的这个账号的作答也删掉（账号已经没了，传不上；隐私页说删号会删掉全部学习记录）
        await clearOutbox(userId);
        await forgetReviewData(userId);
        // 等删号响应的时候身份已经换了（登录失效提示清掉、重新登录了）：新身份不动
        if (stillSame()) {
          await clearAuth({ clearLocalUserId: userId });
          // 退回访客期间又登录了（深链接进了登录页）：不把登录页、登录后去的页面换回首页
          if (isGuestId(getActiveAuthUserId())) {
            router.replace('/');
            // 首页看不出账号是删了还是只是退出了：说一声
            Alert.alert('Account deleted', 'Your account and its learning records are gone. You can keep studying without an account.');
          }
        } else {
          // 账号已经删了：它留在本机的学习位置照样清掉（新身份不动）
          await clearLocalSession(userId);
        }
      } else {
        setDeleteError(
          response.status === 401
            ? 'Sign in first to delete your account.'
            : response.status === 409
              ? 'This device is signed in to a different account than shown. Sign out, sign in again, and try again.'
              : (result.error || 'Couldn’t delete the account. Please try again.')
        );
      }
    } catch {
      setDeleteError('Couldn’t connect. Check your connection and try again.');
    } finally {
      setDeleting(false);
    }
  };

  // 删账号用系统确认框（iOS / 安卓原生的 Alert，删除按钮是系统的 destructive 红字）
  const confirmDelete = () => {
    setDeleteError(null);
    Alert.alert(
      username ? `Delete the account ${username} permanently?` : 'Delete your account permanently?',
      'This deletes your account and all learning records. This cannot be undone.',
      [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Delete permanently', style: 'destructive', onPress: handleDeleteAccount },
      ]
    );
  };

  return (
    // 退出、删号进行中不能离开（同安卓返回键）：离开后删号失败的提示就看不到了
    <Screen
      nav={<NavBar left={<NavIconButton kind="back" label="Back to settings" disabled={signingOut || deleting} onPress={() => router.replace('/settings')} />} />}
      style={styles.content}
    >
      <PageTitle>Your account</PageTitle>
      <ListCard>
        <View style={styles.who} accessible accessibilityLabel={`Signed in as ${username || 'your account'}`}>
          <View style={styles.icon}><Icon name="person" size={20} weight="medium" color={ios.secondary} /></View>
          <View style={styles.name}>
            <Text style={styles.label}>Signed in as</Text>
            <Text style={styles.username}>{username || 'your account'}</Text>
          </View>
        </View>
        <ListRow icon="privacy" label="Privacy policy" onPress={() => router.push('/privacy')} disabled={signingOut || deleting} />
        <ListRow
          icon="signOut"
          label={signingOut ? 'Signing out…' : 'Sign out'}
          chevron={false}
          onPress={handleSignOut}
          disabled={signingOut || deleting}
        />
      </ListCard>

      {/* 删除账号单独一组：和「退出」隔开，不会点错 */}
      <View style={styles.group}>
        <ListCard>
          <ListRow
            icon="remove"
            label={deleting ? 'Deleting your account…' : 'Delete account'}
            destructive
            chevron={false}
            onPress={confirmDelete}
            disabled={signingOut || deleting}
          />
        </ListCard>
        {deleteError && <NoticeLine>{deleteError}</NoticeLine>}
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  content: { gap: 20 },
  // 和下面几行（ListRow）的图标、文字对齐
  who: { flexDirection: 'row', alignItems: 'center', gap: 14, paddingLeft: 16 },
  icon: { minWidth: 24, alignItems: 'center' },
  name: { flex: 1, minHeight: 64, paddingVertical: 10, paddingRight: 16, justifyContent: 'center' },
  label: { ...textStyle.note, color: ios.secondary },
  username: { ...textStyle.body, fontWeight: '600' },
  group: { gap: 10 },
});
