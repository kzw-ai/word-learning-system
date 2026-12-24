import { StyleSheet, View } from 'react-native';
import Animated from 'react-native-reanimated';
import { ios } from '@/theme';

/** again：正在重新答的那一题（第一次选错后再选一次、一轮最后再考） */
export type QuestionState = 'todo' | 'now' | 'again' | 'right' | 'wrong';

const COLOR: Record<QuestionState, string> = { todo: ios.fill, now: ios.tint, again: ios.amberBar, right: ios.greenBar, wrong: ios.amberBar };

/**
 * 练习的进度（放在 NavBar 的 center）：一题一段，正在答的宽一点（第一次答是蓝的，重新答是琥珀），答对绿，
 * 答错琥珀（之后会再考一遍）。和学习页的步骤条同一个位置、同一个样子
 */
export default function PracticeBar({ states, label }: { states: QuestionState[]; label: string }) {
  return (
    <View style={styles.row} accessible accessibilityLabel={label}>
      {states.map((state, i) => (
        <Animated.View key={i} style={[styles.bar, { flexGrow: state === 'now' || state === 'again' ? 1.8 : 1, backgroundColor: COLOR[state] }]} />
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: 6, height: 44 },
  bar: { height: 8, borderRadius: 4, flexBasis: 0, transitionProperty: ['flexGrow', 'backgroundColor'], transitionDuration: 300 },
});
