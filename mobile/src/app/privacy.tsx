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
      'Word Learning is a Chinese vocabulary learning app designed for HSK learners. We collect only the minimum information required to save your study progress, schedule reviews, and keep your account secure.',
    ],
  },
  {
    title: 'Information We Collect',
    paragraphs: [
      'Guest mode: When you study without signing in, the app generates a random guest identifier stored in local app storage on your device so your progress can be saved and restored until the app is uninstalled.',
      'Optional account: If you choose to register, we store your username, a salted cryptographic hash of your password, your optional email address, and your native language preference (defaults to English and can be changed during sign-up).',
      'Learning records: Words studied, self-check ratings, exercise answers, handwriting practice scores, review schedules, active study time, and in-app study interaction events (such as module navigation, foreground/background transitions, and idle intervals).',
    ],
  },
  {
    title: 'How We Use Information',
    paragraphs: [
      'Your data is used solely to provide core learning features: syncing progress across sessions, merging guest history into your account upon sign-up, scheduling spaced-repetition reviews, and personalizing word recommendations.',
      'We do not sell your personal information, serve third-party advertisements, or track you across other apps or websites.',
    ],
  },
  {
    title: 'Permissions & Audio',
    paragraphs: [
      'The app uses network access to sync learning progress and play pronunciation audio from learnchinese.kzwbelieve.top, with on-device speech synthesis as a fallback.',
      'Word Learning does not request access to your microphone, camera, photos, contacts, or location.',
    ],
  },
  {
    title: 'Storage, Security & Account Deletion',
    paragraphs: [
      'When you choose to stay signed in, authentication tokens are stored in encrypted on-device storage (iOS Keychain / Android Keystore); otherwise they are kept in memory for the current session only. Guest identifiers and local session mirrors are stored in standard app-private local storage and cleared when the app is uninstalled. Production network requests use HTTPS.',
      'You can permanently delete your account and all associated learning records at any time inside the app under Account → Delete my account.',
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
      'We may update this policy as the app evolves; the latest version is always available here and on learnchinese.kzwbelieve.top. For privacy inquiries or data deletion requests, please use the developer support contact listed on the app store page.',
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
