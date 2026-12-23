// 源文件：components/learning/StepProgress.tsx（网页版）。RN 版：Tailwind → StyleSheet + theme。
import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { fontSize, ios } from '@/theme';
import { hapticSelection } from '@/lib/haptics';

const STEPS = [
  { key: 'character', label: 'Chars' },
  { key: 'word', label: 'Word' },
  { key: 'collocation', label: 'Phrases' },
  { key: 'sentence', label: 'Sentences' },
  { key: 'exercise', label: 'Practice' },
] as const;

interface StepProgressProps {
  /** 当前所在步骤 */
  current: string;
  /** 本轮从哪一步进入，之前的步骤显示为「跳过」 */
  entry?: string | null;
  /** 单字词跳过字页 */
  skipCharacter?: boolean;
  /** 没有搭配的词跳过搭配页 */
  skipCollocation?: boolean;
  /** 点一格跳到那一步 */
  onSelect?: (key: string) => void;
}

export default function StepProgress({ current, entry, skipCharacter = false, skipCollocation = false, onSelect }: StepProgressProps) {
  // 这个词没有的那一页（单字词的 Chars、没有搭配的词的 Phrases）：显示为跳过，点不开
  const absent = (key: string) => (skipCharacter && key === 'character') || (skipCollocation && key === 'collocation');
  const currentIndex = STEPS.findIndex(step => step.key === current);
  const entryIndex = Math.max(0, STEPS.findIndex(step => step.key === entry));
  const startIndex = Math.min(entryIndex, Math.max(currentIndex, 0));

  return (
    <View style={styles.row} accessibilityLabel="Learning steps">
      {STEPS.map((step, index) => {
        const skipped = index < startIndex || absent(step.key);
        const done = !skipped && index >= startIndex && index < currentIndex;
        const active = index === currentIndex;
        const state = active ? 'current' : done ? 'done' : skipped ? 'skipped' : 'not started';

        // 单色：当前步骤黑字加粗、深色细线；做完的中灰线；没到的二级灰字、浅灰线；跳过的三级灰
        const labelColor = active ? ios.label : skipped ? ios.tertiaryLabel : ios.secondaryLabel;
        const labelWeight = active ? '700' : '500';
        const barColor = active ? ios.label : done ? '#c7c7cc' : skipped ? '#ececf1' : ios.fill;

        const content = (
          <>
            {/* 当前一步是粗体，小屏（iPhone SE）上「Sentence」会折成两行：限一行，放不下时略缩小 */}
            <Text
              style={[styles.label, { color: labelColor, fontWeight: labelWeight }]}
              numberOfLines={1}
              adjustsFontSizeToFit
              minimumFontScale={0.8}
            >
              {step.label}
            </Text>
            <View style={[styles.bar, { backgroundColor: barColor }]} />
          </>
        );

        const selectable = onSelect && !active && !absent(step.key);
        return (
          <View key={step.key} style={styles.step}>
            {selectable ? (
              <Pressable
                style={styles.stepBox}
                onPress={() => {
                  hapticSelection();
                  onSelect(step.key);
                }}
                accessibilityLabel={`${step.label}: ${state}. Go to this step`}
              >
                {content}
              </Pressable>
            ) : (
              <View style={styles.stepBox} accessibilityLabel={`${step.label}: ${state}`}>
                {content}
              </View>
            )}
          </View>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', gap: 4 },
  step: { flex: 1 },
  stepBox: {
    minHeight: 36,
    flexDirection: 'column',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
    borderRadius: 8,
  },
  label: { fontSize: fontSize.body, lineHeight: 20 },
  bar: { height: 3, width: '100%', borderRadius: 999 },
});
