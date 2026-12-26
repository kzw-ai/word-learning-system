import { StyleSheet, View } from 'react-native';
import { RIGHT, TARGET } from '@/components/PhraseTiles';
import RubySentence from '@/components/RubySentence';
import Text from '@/components/Text';
import type { stemWords } from '@/lib/exercise/reading';
import { ios, useScreenClass } from '@/theme';

/** 缺一个字的空位宽几个字、两边各空多少；缺整个词的空位宽几个字、填上以后词两边各留多少 */
const CHAR = 1.2;
const SIDE = 0.12;
const WHOLE = 2.4;
const PAD = 0.3;

/** 读屏器念的：整句，空位念 blank。叠字词（妈妈）缺两个字，念两次 */
export const spokenStem = (words: NonNullable<ReturnType<typeof stemWords>>['words'], missing: string): string =>
  words.map(item => (item.target ? item.zh.split(missing).join(' blank ') : item.zh)).join('');

/**
 * 一、二级的题干（同网页 QuestionCard 的 RubyStem）：每个词上面标着拼音，考的词里缺的那个字（搭配题是整个词）是空位。
 * 叠字词（哥哥）两个字一起空：只空一个的话，旁边那个就是答案。缺一个字的，空着和填上一样宽一样高，整句不重新折行、不往下挪
 */
export default function RubyStem({ stem: { text, words }, missing, filled, tone }: {
  stem: NonNullable<ReturnType<typeof stemWords>>;
  /** 缺的字，或者整个词 */
  missing: string;
  filled?: string | null;
  tone: 'right' | 'picked';
}) {
  const { short, narrow } = useScreenClass();
  const whole = missing.length > 1;
  const slot = (key: number, font: number) => {
    const box = { height: Math.round(font * 1.25), marginHorizontal: font * SIDE, borderRadius: 8 };
    // 两种框各有 key，换的时候重建：安卓上同一个框从虚线改成实线，画出来还是虚线
    return filled ? (
      <View key={`answer-${key}`} style={[styles.slot, box, whole ? { paddingHorizontal: font * PAD - 2 } : { width: font * CHAR }, tone === 'right' ? RIGHT : TARGET]}>
        <Text style={[styles.zh, { fontSize: font, lineHeight: font * 1.5, marginVertical: font * -0.25 }]} allowFontScaling={false}>{filled}</Text>
      </View>
    ) : <View key={`blank-${key}`} style={[styles.blank, box, { width: font * (whole ? WHOLE : CHAR) }, !whole && styles.blankChar]} />;
  };
  // 空位比字宽出多少个字
  const extra = whole ? (SIDE + PAD) * 2
    : (CHAR + SIDE * 2 - 1) * words.reduce((n, item) => (item.target ? item.zh.split(missing).length - 1 : n), 0);
  return (
    <RubySentence
      words={words}
      sentence={filled ? text : spokenStem(words, missing)}
      size={short || narrow ? 23 : 25}
      pinyinSize={narrow ? 15 : 16}
      gap={10}
      targetEms={extra}
      target={(word, font) => (whole ? slot(0, font) : (
        <View style={styles.word}>
          {Array.from(word).map((char, i) => (char === missing ? slot(i, font)
            : <Text key={i} style={[styles.zh, { fontSize: font, lineHeight: Math.round(font * 1.25) }]} allowFontScaling={false}>{char}</Text>))}
        </View>
      ))}
    />
  );
}

const styles = StyleSheet.create({
  word: { flexDirection: 'row', alignItems: 'flex-end' },
  zh: { fontWeight: '500', letterSpacing: 0, color: ios.label },
  slot: { alignItems: 'center', justifyContent: 'center' },
  blank: { borderWidth: 2, borderStyle: 'dashed', borderColor: ios.blank },
  blankChar: { borderColor: ios.tint, backgroundColor: ios.tintBg },
});
