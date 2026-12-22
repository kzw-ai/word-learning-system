import { router, useFocusEffect } from 'expo-router';
import { useCallback } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import NavBar, { NavButton } from '@/components/NavBar';
import Screen from '@/components/Screen';
import { ios, spacing, textStyle } from '@/theme';
import { addBackListener } from '@/lib/expiredPrompt';

const SECTIONS: { title: string; paragraphs: string[] }[] = [
  {
    title: 'Overview',
    paragraphs: [
      'Word Learning is a Chinese vocabulary learning app designed for HSK learners. We collect the information we need to save your study progress, schedule reviews, keep your account secure, and see how the learning features are used.',
    ],
  },
  {
    title: 'Information We Collect',
    paragraphs: [
      'Guest mode: When you study without signing in, the app generates a random guest identifier and keeps it on your device, so your progress can be saved and restored. Your study records are stored on our server under this identifier. If you uninstall the app, it can no longer get back to them, but they are not deleted from the server.',
      'Optional account: If you choose to register, we store your username, a salted cryptographic hash of your password, your optional email address, and your native language preference (defaults to English and can be changed during sign-up).',
      'Learning records: The HSK level you choose, words studied, words we recommend and whether you follow them, self-check ratings, exercise answers with the time taken and how often you changed your choice, handwriting practice results (your strokes stay on your device), review schedules, active study time, study interaction events (such as module navigation, switching to and from the app, and idle intervals), and that you study in the mobile app.',
      'Server logs: Our server records requests (IP address, app or system version, address requested, and time) to keep the service running and secure.',
    ],
  },
  {
    title: 'How We Use Information',
    paragraphs: [
      'Your data is used to provide the learning features: syncing progress across sessions, merging guest history into your account upon sign-up, scheduling spaced-repetition reviews, and personalizing word recommendations.',
      'We also analyze learning records to understand how people learn with the app and to improve it, including for research on vocabulary learning.',
      'We do not sell your personal information, serve third-party advertisements, or track you across other apps or websites.',
    ],
  },
  {
    title: 'Permissions & Audio',
    paragraphs: [
      'The app uses network access to sync learning progress, play pronunciation audio, and download stroke-order data from learnchinese.kzwbelieve.top, with your phone’s speech synthesis as a fallback.',
      'Word Learning does not request access to your microphone, camera, photos, contacts, or location.',
    ],
  },
  {
    title: 'Storage, Security & Account Deletion',
    paragraphs: [
      'When you choose to stay signed in, authentication tokens are stored in encrypted on-device storage (iOS Keychain / Android Keystore); otherwise they are kept in memory for the current session only. Guest identifiers, a copy of your current study session, and answers waiting to be uploaded are stored in the app’s private storage on your device and cleared when the app is uninstalled. Production network requests use HTTPS.',
      'You can permanently delete your account and all associated learning records at any time inside the app under Account → Delete my account. Guest records are not tied to an account and can’t be deleted in the app.',
    ],
  },
  {
    title: 'Children’s Privacy',
    paragraphs: [
      'Word Learning is not directed to children under 13, and we do not knowingly collect personal information from children under 13.',
    ],
  },
  {
    title: 'Changes & Contact',
    paragraphs: [
      'We may update this policy as the app evolves; the latest version is always available here. For privacy inquiries or data deletion requests, please use the developer support contact listed on the app store page.',
    ],
  },
];

export default function PrivacyPolicy() {
  const canGoBack = router.canGoBack();
  const handleBack = useCallback(() => {
    if (canGoBack) {
      router.back();
    } else {
      router.replace('/');
    }
  }, [canGoBack]);

  useFocusEffect(
    useCallback(() => {
      const sub = addBackListener(() => {
        handleBack();
        return true;
      });
      return () => sub.remove();
    }, [handleBack])
  );

  return (
    <Screen>
      <NavBar
        title="Privacy"
        left={<NavButton label={canGoBack ? 'Back' : 'Home'} direction="back" onPress={handleBack} />}
      />

      <ScrollView style={styles.flex} contentContainerStyle={styles.content}>
        <View style={styles.header}>
          <Text style={styles.title} accessibilityRole="header">
            Privacy Policy
          </Text>
          <Text style={styles.updated}>Effective December 2026</Text>
        </View>

        {SECTIONS.map(section => (
          <View key={section.title} style={styles.card}>
            <Text style={styles.sectionTitle} accessibilityRole="header">
              {section.title}
            </Text>
            {section.paragraphs.map((paragraph, i) => (
              <Text key={i} style={styles.body}>
                {paragraph}
              </Text>
            ))}
          </View>
        ))}
      </ScrollView>
    </Screen>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  content: { paddingHorizontal: spacing.xl, paddingTop: spacing.sm, paddingBottom: spacing['2xl'], gap: spacing.md },
  header: { gap: spacing.xs, paddingBottom: spacing.xs },
  title: { ...textStyle.largeTitle, color: ios.label },
  updated: { ...textStyle.subheadline, color: ios.secondaryLabel },
  card: { backgroundColor: ios.surface, borderRadius: 16, padding: spacing.lg, gap: spacing.sm },
  sectionTitle: { ...textStyle.headline, color: ios.label },
  body: { ...textStyle.subheadline, color: ios.secondaryLabel, lineHeight: 22 },
});
