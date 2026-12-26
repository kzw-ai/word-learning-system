// 源文件：components/learning/StepProgress.tsx（网页版）。RN 版：Tailwind → StyleSheet + theme。
import { useEffect, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import Text from './Text';
import { ios, textStyle, tidyText } from '@/theme';
import { hapticSelection } from '@/lib/haptics';
import { getLocal, setLocal } from '@/lib/storage';

const STEPS = [
  { key: 'character', label: 'Characters' },
  { key: 'word', label: 'Word' },
  { key: 'collocation', label: 'Phrases' },
  { key: 'sentence', label: 'Sentences' },
  { key: 'exercise', label: 'Practice' },
] as const;

// 第一次见到自评或复习跳过的步骤时，标题上面说一句怎么回事，给一个去看的按钮；只说一次，之后不再占注意力（同网页）
const HINT_SEEN_KEY = 'learningSystem.skippedStepsHintSeen';
let hintSeenInMemory = false;

interface StepProgressProps {
  /** 当前所在步骤 */
  current: string;
  /** 本轮从哪一步进入，之前的步骤显示为「跳过」 */
  entry?: string | null;
  /** 没有字页的（没有讲解的单字词、字全学过的词，见 skipsCharacterPage） */
  skipCharacter?: boolean;
  /** 没有搭配的词跳过搭配页 */
  skipCollocation?: boolean;
  /** 点一格跳到那一步 */
  onSelect?: (key: string) => void;
  /** 词的数据到了没有。没到时还不知道有没有字页，会把「Characters」误算成跳过：提示要等数据到了再决定 */
  ready?: boolean;
}

/** 本轮跳过了哪几步。没有字页的词的「Characters」、没有搭配的词的「Phrases」不算：那是没有这一页，不是跳过，也点不开 */
const skippedSteps = ({ current, entry, skipCharacter = false, skipCollocation = false }: StepProgressProps) => {
  const absent = (key: string) => (skipCharacter && key === 'character') || (skipCollocation && key === 'collocation');
  const currentIndex = STEPS.findIndex(step => step.key === current);
  const entryIndex = Math.max(0, STEPS.findIndex(step => step.key === entry));
  const startIndex = Math.min(entryIndex, Math.max(currentIndex, 0));
  return { absent, currentIndex, startIndex, skipped: STEPS.slice(0, startIndex).filter(step => !absent(step.key)) };
};

/**
 * 学习的五步（放在 NavBar 的 center，和退出按钮一行）：五段横条，当前一段宽一点、实心蓝，做过的浅蓝，没到的、跳过的灰。
 * 这一页叫什么由内容开头的大标题说，横条上不写字。每一段都能点（横条只有 8 高，能点的有 44），直接跳到那一步
 */
export default function StepProgress(props: StepProgressProps) {
  const { onSelect } = props;
  const { absent, currentIndex, startIndex } = skippedSteps(props);
  return (
    <View style={styles.row}>
      {STEPS.map((step, index) => {
        const skipped = index < startIndex || absent(step.key);
        const done = !skipped && index < currentIndex;
        const active = index === currentIndex;
        const state = active ? 'current' : done ? 'done' : skipped ? 'skipped' : 'not started';
        const bar = <View style={[styles.bar, active ? styles.active : done ? styles.done : null]} />;
        return onSelect && !active && !absent(step.key) ? (
          <Pressable
            key={step.key}
            style={({ pressed }) => [styles.step, pressed && styles.pressed]}
            onPress={() => {
              hapticSelection();
              onSelect(step.key);
            }}
            accessibilityRole="button"
            accessibilityLabel={`${step.label}: ${state}. Go to this step`}
          >
            {bar}
          </Pressable>
        ) : (
          <View key={step.key} style={[styles.step, active && styles.stepActive]} accessible accessibilityState={{ selected: active }} accessibilityLabel={`${step.label}: ${state}`}>{bar}</View>
        );
      })}
    </View>
  );
}

/** 第一次跳过前面几步时说一句，能回去看（内容最上面，标题之前） */
export function SkippedStepsNote(props: StepProgressProps) {
  const { onSelect, ready = true } = props;
  const { skipped } = skippedSteps(props);
  const hasSkipped = skipped.length > 0 && Boolean(onSelect);
  const [show, setShow] = useState(false);
  useEffect(() => {
    if (!ready || !hasSkipped || hintSeenInMemory) return;
    let alive = true;
    void getLocal(HINT_SEEN_KEY).then(seen => {
      if (!alive || seen === '1' || hintSeenInMemory) return;
      hintSeenInMemory = true;
      void setLocal(HINT_SEEN_KEY, '1');
      setShow(true);
    });
    return () => {
      alive = false;
    };
  }, [ready, hasSkipped]);
  if (!show || !hasSkipped) return null;
  const labels = skipped.map(step => step.label);
  return (
    <View style={styles.note}>
      <Text style={styles.noteText} {...tidyText}>
        We skipped {labels.length === 1 ? labels[0] : `${labels.slice(0, -1).join(', ')} and ${labels[labels.length - 1]}`} this time.
      </Text>
      {/* 单独一个按钮：嵌在句子里的可点文字，安卓读屏器选不中，也只有一行字高 */}
      <Pressable
        onPress={() => onSelect?.(skipped[0].key)}
        hitSlop={{ top: 12, bottom: 12, left: 8, right: 8 }}
        accessibilityRole="button"
        style={({ pressed }) => pressed && styles.pressed}
      >
        <Text style={styles.noteLink}>Look anyway</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', gap: 6 },
  step: { flexGrow: 1, flexBasis: 0, height: 44, justifyContent: 'center' },
  stepActive: { flexGrow: 2.2 },
  pressed: { opacity: 0.5 },
  bar: { height: 8, borderRadius: 4, backgroundColor: ios.fill },
  active: { backgroundColor: ios.tint },
  done: { backgroundColor: ios.tintSoft },
  note: { flexDirection: 'row', flexWrap: 'wrap', columnGap: 6, marginBottom: 12 },
  noteText: { ...textStyle.note, color: ios.secondary },
  noteLink: { ...textStyle.note, fontWeight: '600', color: ios.tint },
});
