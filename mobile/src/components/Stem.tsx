import { Platform, StyleSheet, View } from 'react-native';
import Text from '@/components/Text';
import { glue } from '@/lib/zhText';
import { ios, useScale } from '@/theme';

const BLANK = /\s*\(\s*\)\s*/;
// 行内方块放在哪：iOS 本来就和字居中；安卓底边落在基线上，要往下挪一点（在 iOS 上也挪，格子偏低，底边还会被裁掉）
const DROP = Platform.OS === 'ios' ? 0 : 0.22;

/**
 * 题干：括号「( )」画成一个和字一样高的浅灰格子。答完以后正确的字（词）填进去，标成绿色，
 * 学习者看到的是一个完整、正确的句子。没有空位的题干照原样显示（同网页 Stem）。放在 Text 里面用。
 * size：题干的字号。word：正在练的词。空位是词里的一个字时（「发 ( ) 的事情」），这个词连同空位不拆到两行。
 * oneChar：填字题，缺的总是一个字（单字词也是），空位和填上的字一样宽
 */
export default function Stem({ text, answer, word, size: base, oneChar: fill = false }: { text: string; answer?: string | null; word?: string | null; size: number; oneChar?: boolean }) {
  // 格子跟着系统字号一起变大
  const size = base * useScale();
  const at = text.search(BLANK);
  if (at < 0) return <>{text}</>;
  let before = text.slice(0, at);
  let after = text.slice(at).replace(BLANK, '');
  // 缺的是词里的一个字：空位和填上的字一样宽，答完句子不重新折行、字不挪地方。缺整个词的不这么做：空位的宽窄会漏出是几个字
  let oneChar = fill;
  if (word && word.length > 1) {
    let left = 0;
    let right = 0;
    for (let n = word.length - 1; n > 0 && !left; n -= 1) if (before.endsWith(word.slice(0, n))) left = n;
    for (let n = word.length - 1; n > 0 && !right; n -= 1) if (after.startsWith(word.slice(-n))) right = n;
    if (left + right >= word.length) right = 0;
    oneChar = fill || left + right > 0;
    if (left) before = `${before.slice(0, before.length - left)}${glue(before.slice(before.length - left))}\u2060`;
    if (right) after = `\u2060${glue(after.slice(0, right))}${after.slice(right)}`;
  }
  // 紧跟着的标点也连在一起，不单独折到下一行
  if (/^[，。！？、；：”’）》…]/.test(after)) after = `\u2060${after}`;
  return (
    <>
      {before}
      {answer ? (
        <Text style={styles.answer}>{glue(answer)}</Text>
      ) : (
        <View style={[styles.blank, { width: size * (oneChar ? 0.9 : 1.6), height: size * 1.15, borderRadius: size * 0.3, marginHorizontal: size * (oneChar ? 0.05 : 0.14), transform: [{ translateY: size * DROP }] }]} />
      )}
      {after}
    </>
  );
}

/** 读屏器念的题干：空位念「blank」 */
export const stemLabel = (text: string, answer?: string | null) => text.replace(BLANK, answer ?? ' blank ');

const styles = StyleSheet.create({
  answer: { color: ios.green, fontWeight: '700' },
  blank: { backgroundColor: ios.surface, borderWidth: 2, borderStyle: 'dashed', borderColor: '#b3bac9' },
});
