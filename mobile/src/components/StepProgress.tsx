// 源文件：components/learning/StepProgress.tsx（网页版）。RN 版：Tailwind → StyleSheet + theme。
import React, { useEffect, useState } from 'react';
import { Pressable, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { fontSize, ios, spacing, textStyle, tidyText } from '@/theme';
import { hapticSelection } from '@/lib/haptics';
import { getLocal, setLocal } from '@/lib/storage';

// flex：五格等宽时小屏（iPhone SE）上「Sentences」比格子宽，会缩得比旁边的字小；长的名字格子宽一点，比例同网页
const STEPS = [
  { key: 'character', label: 'Characters', flex: 1.3 },
  { key: 'word', label: 'Word', flex: 0.85 },
  { key: 'collocation', label: 'Phrases', flex: 1.05 },
  { key: 'sentence', label: 'Sentences', flex: 1.25 },
  { key: 'exercise', label: 'Practice', flex: 1.05 },
] as const;

// 第一次见到自评或复习跳过的步骤时，进度条下面说一句怎么回事；只说一次，之后不再占注意力（同网页）
const HINT_SEEN_KEY = 'learningSystem.skippedStepsHintSeen';
let hintSeenInMemory = false;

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
  /** 词的数据到了没有。没到时还不知道是不是单字词，会把「Characters」误算成跳过：提示要等数据到了再决定 */
  ready?: boolean;
}

export default function StepProgress({ current, entry, skipCharacter = false, skipCollocation = false, onSelect, ready = true }: StepProgressProps) {
  // 这个词没有的那一页（单字词的 Characters、没有搭配的词的 Phrases）：显示为跳过，点不开
  const absent = (key: string) => (skipCharacter && key === 'character') || (skipCollocation && key === 'collocation');
  const currentIndex = STEPS.findIndex(step => step.key === current);
  const entryIndex = Math.max(0, STEPS.findIndex(step => step.key === entry));
  const startIndex = Math.min(entryIndex, Math.max(currentIndex, 0));
  // 单字词的「Characters」、没有搭配的词的「Phrases」不算：那是没有这一页，不是跳过，也点不开
  const skippedLabels = STEPS.slice(0, startIndex).filter(step => !absent(step.key)).map(step => step.label);
  const hasSkipped = skippedLabels.length > 0 && Boolean(onSelect);
  const [showHint, setShowHint] = useState(false);
  useEffect(() => {
    if (!ready || !hasSkipped || hintSeenInMemory) return;
    let alive = true;
    void getLocal(HINT_SEEN_KEY).then(seen => {
      if (!alive || seen === '1' || hintSeenInMemory) return;
      hintSeenInMemory = true;
      void setLocal(HINT_SEEN_KEY, '1');
      setShowHint(true);
    });
    return () => {
      alive = false;
    };
  }, [ready, hasSkipped]);

  // 系统字号调大时五格用同一个上限，按屏宽取刚好放得下的倍率：各自缩字的话，五个字五种大小
  const { width, fontScale } = useWindowDimensions();
  const maxScale = width >= 430 ? 1.25 : width >= 390 ? 1.1 : 1.05;

  return (
    <View>
    <View style={styles.row}>
      {STEPS.map((step, index) => {
        const skipped = index < startIndex || absent(step.key);
        const done = !skipped && index >= startIndex && index < currentIndex;
        const active = index === currentIndex;
        const state = active ? 'current' : done ? 'done' : skipped ? 'skipped' : 'not started';

        // 单色（同网页）：当前一步黑字黑条；做完的横条深、没到的浅，学到后面看得出填满了。跳过但能点的字要看得清（对比度 4.5），
        // 用细一点的字和更浅的横条区分；没有那一页的（单字词的 Characters、没有搭配的 Phrases）点不了，用浅灰
        const labelColor = active ? ios.label : absent(step.key) ? ios.tertiaryLabel : ios.secondaryLabel;
        const labelWeight = active ? '700' : skipped && !absent(step.key) ? '400' : '500';
        const barColor = active ? ios.label : done ? '#8e8e93' : skipped ? '#e3e3e8' : '#d1d1d6';

        const content = (
          <>
            {/* 限一行；更窄的屏幕或系统字号调大、仍放不下时才略缩小 */}
            <Text
              style={[styles.label, { color: labelColor, fontWeight: labelWeight }]}
              numberOfLines={1}
              adjustsFontSizeToFit
              minimumFontScale={0.8}
              maxFontSizeMultiplier={maxScale}
            >
              {/* 360 宽以下的手机放不下五个名字，第一个用短的 */}
              {step.key === 'character' && width < 360 ? 'Chars' : step.label}
            </Text>
            <View style={[styles.bar, { backgroundColor: barColor }]} />
          </>
        );

        const selectable = onSelect && !active && !absent(step.key);
        return (
          <View key={step.key} style={{ flex: step.flex }}>
            {selectable ? (
              <Pressable
                style={styles.stepBox}
                onPress={() => {
                  hapticSelection();
                  onSelect(step.key);
                }}
                hitSlop={{ top: 4, bottom: 4 }}
                accessibilityRole="button"
                accessibilityLabel={`${step.label}: ${state}. Go to this step`}
              >
                {content}
              </Pressable>
            ) : (
              <View style={styles.stepBox} accessible accessibilityState={{ selected: active }} accessibilityLabel={`${step.label}: ${state}`}>
                {content}
              </View>
            )}
          </View>
        );
      })}
    </View>
    {/* 步骤名放不大：系统字号很大时，下面单独用大字说一遍在哪一步 */}
    {fontScale >= 1.5 && currentIndex >= 0 && (
      <Text style={styles.big} accessible={false} importantForAccessibility="no">
        Step {currentIndex + 1} of {STEPS.length}: {STEPS[currentIndex].label}
      </Text>
    )}
    {showHint && hasSkipped && (
      <Text style={styles.hint} {...tidyText}>
        We skipped {skippedLabels.length === 1 ? skippedLabels[0] : `${skippedLabels.slice(0, -1).join(', ')} and ${skippedLabels[skippedLabels.length - 1]}`} this time.
        {' '}Tap {skippedLabels.length === 1 ? 'it' : 'one'} to look anyway.
      </Text>
    )}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', gap: 4 },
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
  big: { ...textStyle.subheadline, lineHeight: undefined, fontWeight: '600', color: ios.label, marginTop: spacing.xs },
  hint: { fontSize: 14, lineHeight: 20, color: ios.secondaryLabel, textAlign: 'center', marginTop: spacing.sm },
});
