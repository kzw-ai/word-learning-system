import { StyleSheet, View } from 'react-native';
import Animated from 'react-native-reanimated';
import { ios } from '@/theme';

/** again：正在重新答的那一题（第一次选错后再选一次、一轮最后再考） */
export type QuestionState = 'todo' | 'now' | 'again' | 'right' | 'wrong';

const COLOR: Record<QuestionState, string> = { todo: ios.fill, now: ios.tint, again: ios.amberBar, right: ios.greenBar, wrong: ios.amberBar };

const isCurrent = (state: QuestionState) => state === 'now' || state === 'again';

/** 一个词的练习最多七八题。混合复习一轮最多 28 题，一题一段会细得像条形码：连成一条，相邻颜色一样的看着就是一段；正在答的宽一点，两边各留 2 的白缝 */
const MAX_SEGMENTS = 10;

/**
 * 练习的进度（放在 NavBar 的 center）：一题一段，正在答的宽一点（第一次答是蓝的，重新答是琥珀），答对绿，
 * 答错琥珀（之后会再考一遍）。和学习页的步骤条同一个位置、同一个样子
 */
export default function PracticeBar({ states, label }: { states: QuestionState[]; label: string }) {
  const joined = states.length > MAX_SEGMENTS;
  return (
    <View style={styles.box} accessible accessibilityLabel={label}>
      <View style={joined ? styles.joined : styles.row}>
        {states.map((state, i) => (
          <Animated.View
            key={i}
            style={[
              styles.bar,
              !joined && styles.apart,
              { flexGrow: isCurrent(state) ? 1.8 : 1, backgroundColor: COLOR[state] },
              joined && isCurrent(state) && { marginLeft: i > 0 ? 2 : 0, marginRight: i < states.length - 1 ? 2 : 0 },
            ]}
          />
        ))}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  box: { height: 44, justifyContent: 'center' },
  row: { flexDirection: 'row', gap: 6 },
  joined: { flexDirection: 'row', borderRadius: 4, overflow: 'hidden' },
  bar: { height: 8, flexBasis: 0, transitionProperty: ['flexGrow', 'backgroundColor'], transitionDuration: 300 },
  apart: { borderRadius: 4 },
});
