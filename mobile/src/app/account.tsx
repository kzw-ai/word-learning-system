// 账号页：登录后从这里退出登录 / 删除账号（Apple 5.1.1(v) 要求 App 内可删账号）。
import { router } from 'expo-router';
import { useEffect, useState } from 'react';
import { Alert, StyleSheet, Text, View } from 'react-native';
import { FormError } from '@/components/Form';
import NavBar, { NavButton } from '@/components/NavBar';
import Screen from '@/components/Screen';
import SecondaryButton from '@/components/SecondaryButton';
import SectionHeader from '@/components/SectionHeader';
import { authenticatedFetch } from '@/lib/authClient';
import { getSecure } from '@/lib/storage';
import { useLearningContext } from '@/context/LearningContext';
import { ios, spacing, textStyle } from '@/theme';

export default function Account() {
  const { clearAuth } = useLearningContext();
  const [username, setUsername] = useState('');
  const [signingOut, setSigningOut] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  useEffect(() => {
    getSecure('username').then(u => setUsername(u ?? ''));
  }, []);

  const handleSignOut = async () => {
    setSigningOut(true);
    try {
      // 先让服务端凭证失效（失败不阻塞退出，和网页版 useAuth.logout 一致）
      await authenticatedFetch('/api/auth/logout', { method: 'POST' }).catch(() => {});
    } finally {
      await clearAuth();
      router.replace('/');
    }
  };

  const handleDeleteAccount = async () => {
    setDeleting(true);
    setDeleteError(null);
    try {
      const response = await authenticatedFetch('/api/auth/account/delete', { method: 'POST' });
      const result = await response.json();
      if (response.ok && result.success) {
        // 后端删账号时会一并删 session，这里只需清本地凭证、退回访客身份
        await clearAuth();
        router.replace('/');
      } else {
        setDeleteError(
          response.status === 401
            ? 'Sign in first to delete your account.'
            : (result.error || 'Could not delete the account.')
        );
      }
    } catch {
      setDeleteError('Network error. Please try again later.');
    } finally {
      setDeleting(false);
    }
  };

  // 删账号用系统确认框（iOS / 安卓原生的 Alert，删除按钮是系统的 destructive 红字）
  const confirmDelete = () => {
    setDeleteError(null);
    Alert.alert(
      'Delete your account permanently?',
      'This deletes your account and all learning records. This cannot be undone.',
      [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Delete permanently', style: 'destructive', onPress: handleDeleteAccount },
      ]
    );
  };

  return (
    <Screen>
      <NavBar title="Account" left={<NavButton label="Home" direction="back" onPress={() => router.replace('/')} />} />

      <View style={styles.content}>
        <View style={styles.section}>
          <SectionHeader title="Signed in as" icon="person" />
          <View style={styles.card}>
            <Text style={styles.username}>{username || '—'}</Text>
          </View>
        </View>

        {deleteError && <FormError message={deleteError} />}

        <View style={styles.actions}>
          <SecondaryButton title="Privacy policy" onPress={() => router.replace('/privacy')} disabled={signingOut || deleting} />
          <SecondaryButton title="Sign out" onPress={handleSignOut} loading={signingOut} disabled={deleting} />
          <SecondaryButton title="Delete my account" destructive onPress={confirmDelete} loading={deleting} disabled={signingOut} />
        </View>
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  content: { paddingHorizontal: spacing.xl, paddingTop: spacing.md, gap: spacing.xl },
  section: { gap: spacing.sm },
  card: { backgroundColor: ios.surface, borderRadius: 16, paddingHorizontal: spacing.lg, paddingVertical: spacing.lg },
  username: { ...textStyle.title3, color: ios.label },
  actions: { gap: spacing.md },
});
