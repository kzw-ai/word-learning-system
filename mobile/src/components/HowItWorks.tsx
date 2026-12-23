import { Modal, Platform, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import Icon, { type IconName } from './Icon';
import PrimaryButton from './PrimaryButton';
import ScrollArea from './ScrollArea';
import { ios, MAX_SCALE, spacing, textStyle, tidyText, useScale } from '@/theme';

/** 怎么学，三步对应论文的学习流程（文字同网页的 Onboarding）。网页一页说一步，手机上一张说完，不用翻 */
const STEPS: { icon: IconName; title: string; body: string }[] = [
  {
    icon: 'quiz',
    title: 'Start with a quick self\u2011check',
    body: 'Each new word begins with one question: how well do you know it? Your answer decides where you start, so you never redo what you already know.',
  },
  {
    icon: 'characters',
    title: 'Learn it step by step',
    body: 'Characters, word, phrases, sentences, then practice. You see the parts first, then use the whole word.',
  },
  {
    icon: 'review',
    title: 'Come back to review',
    body: 'Each word comes back a few times over the next two weeks, then less often. Today’s review shows what\u00a0is\u00a0due.',
  },
];

/** 首页底部「How it works」打开的说明：iOS 是能往下拉着关的卡片，安卓是整页 */
export default function HowItWorks({ open, onClose }: { open: boolean; onClose: () => void }) {
  const tile = 44 * useScale(MAX_SCALE.icon);
  return (
    <Modal visible={open} animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose}>
      <SafeAreaView style={styles.root} edges={Platform.OS === 'ios' ? ['bottom'] : ['top', 'bottom']}>
        <ScrollArea contentContainerStyle={styles.content}>
          <Text style={styles.title} accessibilityRole="header">How it works</Text>
          {STEPS.map(({ icon, title, body }) => (
            <View key={title} style={styles.row} accessible accessibilityLabel={`${title}. ${body}`}>
              <View style={[styles.tile, { width: tile, height: tile }]}>
                <Icon name={icon} size={22} color={ios.secondaryLabel} />
              </View>
              <View style={styles.text}>
                <Text style={styles.rowTitle}>{title}</Text>
                <Text style={styles.body} {...tidyText}>{body}</Text>
              </View>
            </View>
          ))}
        </ScrollArea>
        <View style={styles.footer}>
          <PrimaryButton title="Got it" onPress={onClose} />
        </View>
      </SafeAreaView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: ios.groupedBg },
  content: { paddingHorizontal: spacing['2xl'], paddingTop: 40, paddingBottom: spacing['2xl'], gap: 28 },
  title: { ...textStyle.largeTitle, color: ios.label, marginBottom: spacing.sm },
  row: { flexDirection: 'row', alignItems: 'flex-start', gap: spacing.lg },
  tile: { borderRadius: 12, backgroundColor: ios.surface, alignItems: 'center', justifyContent: 'center' },
  text: { flex: 1, gap: 2 },
  rowTitle: { ...textStyle.headline, color: ios.label },
  body: { ...textStyle.callout, color: ios.secondaryLabel },
  footer: { paddingHorizontal: spacing.xl, paddingVertical: spacing.sm },
});
