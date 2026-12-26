import { StyleSheet, View } from 'react-native';
import PrimaryButton from '@/components/PrimaryButton';
import SecondaryButton from '@/components/SecondaryButton';
import { useScale, useScreenClass } from '@/theme';

/**
 * 填字题答错以后结果面板下面的两个按钮：先照着再写（打）一遍，也可以直接往下。上下排；
 * 很矮的（320×568，安卓的 360×640）左右排：上下排时意思被按钮挡住。系统字号调大时左右放不下，照旧上下排
 */
export default function AgainOrContinue({ typing, onAgain, onContinue, busy = false }: { typing: boolean; onAgain: () => void; onContinue: () => void; busy?: boolean }) {
  const { short, usable } = useScreenClass();
  const beside = useScale() <= 1.15 && usable < 620;
  return (
    <View style={beside ? styles.beside : { gap: short ? 8 : 10 }}>
      <PrimaryButton title={typing ? 'Type it again' : 'Write it again'} onPress={onAgain} disabled={busy} style={beside && styles.half} />
      <SecondaryButton title="Continue" onCard onPress={onContinue} loading={busy} style={beside && styles.half} />
    </View>
  );
}

const styles = StyleSheet.create({
  // 往下走的在右边，和平时的 Continue 一样顺手
  beside: { flexDirection: 'row-reverse', gap: 8 },
  half: { flex: 1, paddingHorizontal: 8 },
});
