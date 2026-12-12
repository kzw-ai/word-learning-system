// 源文件：pages/privacy.tsx（网页版）。正文占位，正式文案由作者提供后再替换。
import { router } from 'expo-router';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import NavBar, { NavButton } from '@/components/NavBar';
import Screen from '@/components/Screen';
import { ios, spacing, textStyle } from '@/theme';

export default function PrivacyPolicy() {
  return (
    <Screen>
      <NavBar title="Privacy" left={<NavButton label="Home" direction="back" onPress={() => router.replace('/')} />} />

      <ScrollView style={styles.flex} contentContainerStyle={styles.content}>
        <Text style={styles.title} accessibilityRole="header">
          Privacy Policy
        </Text>
        <View style={styles.card}>
          <Text style={styles.body}>
            This is placeholder content. The full privacy policy text will be provided by the author.
          </Text>
          <Text style={styles.body}>
            Word Learning keeps your learning progress with a guest identity or a signed-in account.
            Learning records are stored on the server and are associated only with your account or this
            device’s guest ID, so you can pick up where you left off.
          </Text>
        </View>
      </ScrollView>
    </Screen>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  content: { paddingHorizontal: spacing.xl, paddingTop: spacing.sm, paddingBottom: spacing.xl, gap: spacing.lg },
  title: { ...textStyle.largeTitle, color: ios.label },
  card: { backgroundColor: ios.surface, borderRadius: 16, padding: spacing.lg, gap: spacing.md },
  body: { ...textStyle.body, color: ios.label },
});
