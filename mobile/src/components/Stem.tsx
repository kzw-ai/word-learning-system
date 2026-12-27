import { Platform, StyleSheet, View } from 'react-native';
import { RIGHT, TARGET } from '@/components/PhraseTiles';
import Text from '@/components/Text';
import { glue, keepWords } from '@/lib/zhText';
import { ios, textLimit, useTextScale } from '@/theme';

const BLANK = /\s*\(\s*\)\s*/;
const JOINER = '\u2060';
const HANZI = /[\u3400-\u9fff]/;
// 行内方块放在哪：iOS 本来就和字居中；安卓底边落在基线上，要往下挪一点（在 iOS 上也挪，格子偏低，底边还会被裁掉）
const DROP = Platform.OS === 'ios' ? 0 : 0.24;

/** 分好词的整句（词里插了零宽字符）按空位的位置切回两半。chars：空位前有几个字；skip：空位里的字有几个 */
const cut = (glued: string, chars: number, skip: number): [string, string] => {
  let seen = 0;
  let from = glued.length;
  let to = glued.length;
  for (let i = 0; i < glued.length; i += 1) {
    if (glued[i] === JOINER) continue;
    if (seen === chars) from = i;
    if (seen === chars + skip) {
      to = i;
      break;
    }
    seen += 1;
  }
  return [glued.slice(0, from), glued.slice(to)];
};

/**
 * 题干按空位切成两半。叠字词（爷爷、常常）的填字题只空一个字的话，旁边那个就是答案：两个字一起空、一起填（twin），同一、二级的 RubyStem
 */
const split = (text: string, at: number, fill: boolean, word?: string | null) => {
  let before = text.slice(0, at);
  let after = text.slice(at).replace(BLANK, '');
  const twin = Boolean(fill && word && word.length === 2 && word[0] === word[1] && (before.endsWith(word[0]) || after.startsWith(word[0])));
  if (twin && before.endsWith(word![0])) before = before.slice(0, -1);
  else if (twin) after = after.slice(1);
  return { before, after, twin };
};

/**
 * 题干：括号「( )」画成虚线框。填进去的字词（answer）就放在框原来的地方，学习者看到的是一个完整的句子。没有空位的题干照原样显示。
 * 放在 Text 里面用（同网页 Stem）。size：题干的字号。
 * tone：填的是选中还没交的（picked，和「正在学的词」一样是蓝圈）还是正确答案（right，绿圈），不写就是正确答案。字都是黑的。
 * 没有「答错」的样子：揭晓以后空位里放的总是正确答案，错的只在选项上标红。
 * word：正在练的词。空位是词里的一个字时（「发 ( ) 的事情」），这个词连同空位不拆到两行。
 * oneChar：填字题，缺的总是一个字（单字词也是），空位和填上的字一样宽；是蓝框，和下面正在写的格子是一回事。空位和前后的字不拆到两行。
 * chars：缺的是整个词时空位留几个字宽，按最长的选项传：选哪一项、揭晓前后都一样宽，句子不重新折行，下面的选项不挪动。
 * full、segmented：填好的整句和它的拼音素材（带分词），有的话折行时不拆开句子里的词（见 zhText）
 */
export default function Stem({ text, answer, tone = 'right', word, size: base, oneChar: fill = false, chars = 2, full, segmented }: {
  text: string;
  answer?: string | null;
  tone?: 'picked' | 'right';
  word?: string | null;
  size: number;
  oneChar?: boolean;
  chars?: number;
  full?: string;
  segmented?: string;
}) {
  // 格子跟着系统字号一起变大
  const size = base * useTextScale(base);
  const at = text.search(BLANK);
  if (at < 0) return <>{text}</>;
  const parts = split(text, at, fill, word);
  let { before, after } = parts;
  // 空位两边属于同一个词的字
  let left = 0;
  let right = 0;
  if (word && word.length > 1 && !parts.twin) {
    for (let n = word.length - 1; n > 0 && !left; n -= 1) if (before.endsWith(word.slice(0, n))) left = n;
    for (let n = word.length - 1; n > 0 && !right; n -= 1) if (after.startsWith(word.slice(-n))) right = n;
    if (left + right >= word.length) right = 0;
  }
  // 缺的是词里的一个字：空位和填上的字一样宽，答完句子不重新折行、字不挪地方。缺整个词的不这么做：空位的宽窄会漏出是几个字
  const oneChar = fill || left + right > 0;
  const stickBefore = left > 0 || (fill && HANZI.test(before.slice(-1)));
  // 紧跟着的标点也连在一起，不单独折到下一行
  const stickAfter = right > 0 || (fill && HANZI.test(after.slice(0, 1))) || /^[，。！？、；：”’）》…]/.test(after);
  if (full && segmented && full.startsWith(before) && full.endsWith(after)) {
    [before, after] = cut(keepWords(full, segmented), before.length, full.length - before.length - after.length);
  } else {
    if (left) before = `${before.slice(0, before.length - left)}${glue(before.slice(before.length - left))}`;
    if (right) after = `${glue(after.slice(0, right))}${after.slice(right)}`;
  }
  const width = size * (oneChar ? 1.2 : Math.max(2, chars, Array.from(answer ?? '').length) + 0.6);
  const box = { width, height: size * 1.3, borderRadius: Math.min(8, size * 0.35) };
  // 外面这层宽出来的是框两边的空：写在行内方块上的外边距不起作用
  const slot = (
    <View style={[styles.box, { width: width + size * 0.24, height: size * 1.3, transform: [{ translateY: size * DROP }] }]}>
      {/* 两种框各有 key，换的时候重建：安卓上同一个框从虚线改成实线，画出来还是虚线 */}
      {answer ? (
        <View key="answer" style={[styles.box, box, tone === 'right' ? RIGHT : TARGET]}>
          {/* 行高不小于黑体自己的 1.4，再小的话 iOS 上字会往下沉；比框高出来的用负边距收掉，不然排不到正中间 */}
          <Text style={[styles.answer, { fontSize: base, lineHeight: base * 1.5, marginVertical: size * -0.25 }]} maxFontSizeMultiplier={textLimit(base)}>{answer}</Text>
        </View>
      ) : <View key="blank" style={[box, styles.blank, fill && styles.blankFill]} />}
    </View>
  );
  return (
    <>
      {before}
      {stickBefore && JOINER}
      {slot}
      {parts.twin && <>{JOINER}{slot}</>}
      {stickAfter && JOINER}
      {after}
    </>
  );
}

/** 读屏器念的题干：空位念「blank」。填字题给 word：叠字词的两个字都念 blank，不把旁边那个念出来 */
export const stemLabel = (text: string, answer?: string | null, word?: string | null) => {
  const at = text.search(BLANK);
  if (at < 0) return text;
  const { before, after, twin } = split(text, at, Boolean(word), word);
  const said = answer ?? ' blank ';
  return `${before}${said}${twin ? said : ''}${after}`;
};

const styles = StyleSheet.create({
  box: { alignItems: 'center', justifyContent: 'center' },
  answer: { color: ios.label, fontWeight: '500', textAlign: 'center' },
  blank: { borderWidth: 2, borderStyle: 'dashed', borderColor: ios.blank },
  blankFill: { borderColor: ios.tint, backgroundColor: ios.tintBg },
});
