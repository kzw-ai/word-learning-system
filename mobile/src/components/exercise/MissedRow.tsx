import { StyleSheet, View } from 'react-native';
import Text from '@/components/Text';
import type { WordData } from '@/hooks/useWordData';
import { curly } from '@/lib/definition';
import { answerPhrase, answerSentence } from '@/lib/exercise/questions';
import type { ExerciseQuestionPayload } from '@/lib/types';
import { keepWords } from '@/lib/zhText';
import { ios, textStyle, useBigText, useScale, zhFont } from '@/theme';

const KIND: Record<ExerciseQuestionPayload['type'], string> = { definition: 'Meaning', collocation: 'Phrase', choose_word: 'Sentence', fill_word: 'Writing' };

/** 小结里一道第一次就答错的题：中文、英文，和考的是什么。word 是词条，没有时搭配用题目自带的英文 */
export default function MissedRow({ question, word, wordLabel, definition, first }: { question: ExerciseQuestionPayload; word: WordData | null | undefined; wordLabel: string; definition: string; first: boolean }) {
  // 系统字号调大时不截断
  const big = useScale() > 1.2;
  // 再大，右边的「Sentence」占掉半行：换到下面
  const stacked = useBigText();
  const answer = answerPhrase(question, word) ?? answerSentence(question, word) ?? { text: wordLabel, translation: definition, segmented: undefined };
  return (
    <View style={[styles.row, stacked && styles.stacked, !first && styles.divider]} accessible>
      <View style={!stacked && styles.text}>
        <Text style={styles.zh} accessibilityLanguage="zh-CN">{keepWords(answer.text, answer.segmented)}</Text>
        {answer.translation ? <Text style={styles.meaning} numberOfLines={big ? undefined : 2}>{curly(answer.translation)}</Text> : null}
      </View>
      <Text style={styles.kind}>{KIND[question.type]}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  row: { marginLeft: 16, paddingRight: 16, minHeight: 56, paddingVertical: 10, flexDirection: 'row', alignItems: 'center', gap: 12 },
  stacked: { flexDirection: 'column', alignItems: 'stretch', gap: 2 },
  divider: { borderTopWidth: 1, borderTopColor: ios.separator },
  text: { flex: 1, minWidth: 0 },
  zh: { ...zhFont(500), fontSize: 18, lineHeight: 25 },
  meaning: { ...textStyle.note, color: ios.secondary },
  kind: { ...textStyle.note, color: ios.secondary },
});
