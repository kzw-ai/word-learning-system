import { router, useFocusEffect } from 'expo-router';
import { useCallback } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import NavBar, { NavButton } from '@/components/NavBar';
import Screen from '@/components/Screen';
import ScrollArea from '@/components/ScrollArea';
import { ios, spacing, textStyle, tidyText } from '@/theme';
import { addBackListener } from '@/lib/expiredPrompt';

/** 正文和网页的隐私政策（网页仓库 pages/privacy.tsx）同一份，只把存储方式、权限、删号入口写成 App 的实际情况。改了要两边一起改 */
const SECTIONS: { title: string; paragraphs: string[] }[] = [
  {
    title: 'Overview',
    paragraphs: [
      'Word Learning is a Chinese vocabulary learning app designed for HSK learners. We collect the information we need to save your study progress, schedule reviews, keep your account secure, and see how the learning features are used.',
    ],
  },
  {
    title: 'Information we collect',
    paragraphs: [
      'Guest mode: When you study without signing in, the app generates a random guest identifier and keeps it on your device, so your progress can be saved and restored. Your study records are stored on our server under this identifier. If you uninstall the app, it can no longer get back to them, but they are not deleted from the server.',
      'Optional account: If you choose to register, we store your username, a salted cryptographic hash of your password, and your optional email address. Sign-up used to ask for a native language as well, so accounts created before late December 2026 may still have one on file.',
      'Learning records: The HSK level you choose, words studied, words we recommend and whether you follow them, self-check ratings, exercise answers with the time taken and how often you changed your choice, handwriting practice results (your strokes stay on your device), review schedules, active study time, study interaction events (such as module navigation, switching to and from the app, and idle intervals), and that you study in the mobile app.',
      'Server logs: Our server records requests (IP address, app or system version, address requested, and time) to keep the service running and secure.',
    ],
  },
  {
    title: 'How we use information',
    paragraphs: [
      'Your data is used to provide the learning features: syncing progress across sessions, merging guest history into your account upon sign-up, scheduling spaced-repetition reviews, and personalizing word recommendations.',
      'We also analyze learning records to understand how people learn with the app and to improve it, including for research on vocabulary learning.',
      'We do not sell your personal information, serve third-party advertisements, or track you across other apps or websites.',
    ],
  },
  {
    title: 'Permissions and audio',
    paragraphs: [
      'The app uses network access to sync learning progress, play pronunciation audio, and download stroke-order data from learnchinese.kzwbelieve.top, with your device’s speech synthesis as a fallback.',
      'Word Learning does not request access to your microphone, camera, photos, contacts, or location.',
    ],
  },
  {
    title: 'Storage, security and account deletion',
    paragraphs: [
      'When you sign up, or sign in with “Keep me signed in for 7 days” turned on, authentication tokens are stored in encrypted on-device storage (iOS Keychain / Android Keystore); otherwise they are kept in memory for the current session only. Guest identifiers, a copy of your current study session, and answers waiting to be uploaded are stored in the app’s private storage on your device and cleared when the app is uninstalled. Production network requests use HTTPS.',
      'You can permanently delete your account and all associated learning records at any time inside the app under Account → Delete account. Guest records are not tied to an account and can’t be deleted in the app.',
    ],
  },
  {
    title: 'Children’s privacy',
    paragraphs: [
      'Word Learning is not directed to children under 13, and we do not knowingly collect personal information from children under 13.',
    ],
  },
  {
    title: 'Changes and contact',
    paragraphs: [
      'We may update this policy as the app evolves; changes come with new versions of the app. For privacy inquiries or data deletion requests, please use the developer support contact listed on the app store page.',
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
        title="Privacy policy"
        left={<NavButton label={canGoBack ? 'Back' : 'Home'} direction="back" onPress={handleBack} />}
      />

      <ScrollArea contentContainerStyle={styles.content}>
        <Text style={styles.updated}>Effective December 2026</Text>

        {SECTIONS.map(section => (
          <View key={section.title} style={styles.card}>
            <Text style={styles.sectionTitle} accessibilityRole="header">
              {section.title}
            </Text>
            {section.paragraphs.map((paragraph, i) => {
              // 「Guest mode: …」「Server logs: …」：段首的名目加粗，翻的时候找得到
              const [, lead, rest] = /^([A-Z][A-Za-z ]{3,24}:)( [\s\S]+)$/.exec(paragraph) ?? [];
              return (
                <Text key={i} style={styles.body} {...tidyText}>
                  {lead ? <Text style={styles.lead}>{lead}</Text> : null}
                  {rest ?? paragraph}
                </Text>
              );
            })}
          </View>
        ))}
      </ScrollArea>
    </Screen>
  );
}

const styles = StyleSheet.create({
  content: { paddingHorizontal: spacing.xl, paddingVertical: spacing.lg, gap: spacing.md },
  updated: { ...textStyle.subheadline, color: ios.secondaryLabel, paddingHorizontal: spacing.xs },
  card: { backgroundColor: ios.surface, borderRadius: 16, padding: spacing.lg, gap: spacing.sm },
  sectionTitle: { ...textStyle.headline, color: ios.label },
  body: { ...textStyle.subheadline, color: ios.secondaryLabel, lineHeight: 22 },
  lead: { fontWeight: '600', color: ios.label },
});
