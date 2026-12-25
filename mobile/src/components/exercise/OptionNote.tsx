import type { ReactNode } from 'react';
import { Platform, StyleSheet, View, type StyleProp, type TextStyle } from 'react-native';
import Icon from '@/components/Icon';
import Text from '@/components/Text';
import { Gloss } from '@/components/exercise/Gloss';
import { curly } from '@/lib/definition';
import { plainOption } from '@/lib/exercise/questions';
import type { ExerciseQuestionPayload } from '@/lib/types';
import { ios, textStyle, useTextScale } from '@/theme';

/** 选错的那一项：它是哪个词、什么意思。byMeaning：选项本来就是英文意思（看词选意思），要说的是它是哪个词的 */
export interface WrongOption {
  word: string;
  meaning: string;
  byMeaning: boolean;
}

/** 只说「不对」学不到东西，还要说选的是什么。没选错、素材里没有的为 null */
export const wrongOption = (question: ExerciseQuestionPayload, option: string | undefined): WrongOption | null => {
  if (!option || option === question.correctAnswer) return null;
  const word = question.optionWord?.[option];
  if (word) return { word, meaning: option, byMeaning: true };
  const meaning = question.optionMeaning?.[option];
  return meaning ? { word: plainOption(option), meaning, byMeaning: false } : null;
};

/** 给读屏器念的一整句 */
export const spokenNote = ({ word, meaning, byMeaning }: WrongOption): string => (byMeaning ? `${word} means “${curly(meaning)}”.` : `${word}: ${curly(meaning)}`);

const Hanzi = ({ children }: { children: string }) => <Text style={styles.word} accessibilityLanguage="zh-CN">{children}</Text>;

/** 「重要: important」；选的是意思时「重要 means “important”.」 */
export function OptionNote({ option: { word, meaning, byMeaning }, style }: { option: WrongOption; style?: StyleProp<TextStyle> }) {
  return byMeaning
    ? <Text style={[styles.note, style]}><Hanzi>{word}</Hanzi> means “{curly(meaning)}”.</Text>
    : <Gloss style={[styles.note, style]} lines={2} before={<><Hanzi>{word}</Hanzi>: </>} text={meaning} />;
}

/** 结果面板里「哪个词是什么意思」的一行，行首的小勾小叉说清是对的那个还是选错的那个。spoken：给读屏器念的这一行 */
export function MarkedLine({ correct, spoken, children }: { correct: boolean; spoken: string; children: ReactNode }) {
  const scale = useTextScale(textStyle.note.fontSize);
  return (
    <View style={styles.line} accessible accessibilityLabel={`${correct ? 'Correct answer' : 'You picked'}: ${spoken}`}>
      <View style={[styles.mark, { minHeight: NOTE_LINE * scale }]}>
        <Icon name={correct ? 'correct' : 'wrong'} size={16} maxScale={1.3} color={correct ? ios.green : ios.red} />
      </View>
      <View style={styles.text}>{children}</View>
    </View>
  );
}

/** 夹了汉字的灰字一行。安卓上行高要更高：不够时上下各收一截，g、y 的尾巴会被切掉，系统字号调大时最明显 */
export const NOTE_LINE = textStyle.note.lineHeight + (Platform.OS === 'android' ? 4 : 0);

const styles = StyleSheet.create({
  note: { ...textStyle.note, lineHeight: NOTE_LINE, color: ios.secondary },
  word: { color: ios.label, fontWeight: '500' },
  line: { flexDirection: 'row', alignItems: 'flex-start', gap: 6 },
  // 和第一行字对齐
  mark: { justifyContent: 'center' },
  text: { flex: 1, minWidth: 0 },
});
