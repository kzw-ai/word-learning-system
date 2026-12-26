import { StyleSheet, View } from 'react-native';
import Text from '@/components/Text';
import type { WordData } from '@/hooks/useWordData';
import { keepClauses } from '@/lib/clauses';
import { curly } from '@/lib/definition';
import { asPractice } from '@/lib/exercise/kinds';
import { answerPhrase, answerSentence } from '@/lib/exercise/questions';
import { latinWidth } from '@/lib/textWidth';
import type { PracticeQuestion } from '@/lib/types';
import { GUTTER, ios, textStyle, useBigText, useScale, useScreenClass, useTextScale, zhFont } from '@/theme';

const NAMES: Record<PracticeQuestion['type'], string> = {
  definition: 'Meaning', meaning: 'Meaning', collocation: 'Phrase', choose_word: 'Sentence', fill_word: 'Writing', listen: 'Listening', part: 'Character', order: 'Word order',
};

/** 一道第一次就答错的题。word 是词条，没有时搭配用题目自带的英文 */
export interface Missed {
  question: PracticeQuestion;
  word: WordData | null | undefined;
  wordLabel: string;
  definition: string;
}

interface Row {
  text: string;
  translation: string;
  names: string[];
  /** 英文写全，不限几行 */
  whole: boolean;
  segmented?: string;
}

/** 小结里写的中文、英文 */
const answerOf = ({ question, word, wordLabel, definition }: Missed): Pick<Row, 'text' | 'translation' | 'segmented'> => {
  // 补部件的字形题考的不是那句话，和单独的补部件一样写整个词
  const practice = asPractice(question);
  return question.order ? { text: question.order.sentence, translation: question.order.translation, segmented: question.order.pinyin }
    : answerPhrase(practice, word) ?? answerSentence(practice, word) ?? { text: wordLabel, translation: definition };
};

/** 中文相同的几道（同一个词听错、意思选错、部件补错）合成一行，记下考过哪几样，不把同一个词写好几遍 */
export const missedRows = (items: Missed[], full: boolean, shown?: string): Row[] => {
  const rows: Row[] = [];
  items.forEach(item => {
    const { text, translation, segmented } = answerOf(item);
    const name = item.question.part ? NAMES.part : NAMES[item.question.type];
    const same = rows.find(row => row.text === text);
    // 连词成句的整句翻译总是写全
    if (!same) rows.push({ text, translation: text === shown ? '' : translation, names: [name], whole: full || Boolean(item.question.order), segmented });
    else if (!same.names.includes(name)) same.names.push(name);
  });
  return rows;
};

/**
 * 小结里第一次就答错的题（同网页 MissedRows）：中文、英文，和考的是什么。full：意思写全，不限几行（一、二级的语法词，意思是一整句用法）。
 * shown：意思在上面写全了的那个词，这里不再写一遍
 */
export default function MissedRows({ items, full = false, shown }: { items: Missed[]; full?: boolean; shown?: string }) {
  const { width } = useScreenClass();
  // 系统字号调大时不截断
  const big = useScale() > 1.2;
  // 再大，右边的「Sentence」占掉半行：换到下面
  const stacked = useBigText();
  const size = ZH * useTextScale(ZH);
  const note = textStyle.note.fontSize * useTextScale(textStyle.note.fontSize);
  return (
    <>
      {missedRows(items, full, shown).map(({ text, translation, names, whole, segmented }, i) => {
        const beside = names.length === 1 && !stacked;
        // 一行有多宽：画板里左右各 16，右边写着考什么的再减掉它
        const room = width - GUTTER * 2 - 32 - (beside ? latinWidth(names[0]) * note + 12 : 0);
        return (
          <View key={text} style={[styles.row, stacked && styles.stacked, i > 0 && styles.divider]} accessible>
            <View style={!stacked && styles.text}>
              <Text style={styles.zh} accessibilityLanguage="zh-CN">{keepClauses(text, room, size, segmented)}</Text>
              {translation ? <Text style={styles.meaning} numberOfLines={big || whole ? undefined : 2}>{curly(translation)}</Text> : null}
              {names.length > 1 && <Text style={[styles.meaning, styles.names]}>{names.join(' · ')}</Text>}
            </View>
            {names.length === 1 && <Text style={styles.meaning}>{names[0]}</Text>}
          </View>
        );
      })}
    </>
  );
}

const ZH = 18;
const styles = StyleSheet.create({
  row: { marginLeft: 16, paddingRight: 16, minHeight: 56, paddingVertical: 10, flexDirection: 'row', alignItems: 'center', gap: 12 },
  stacked: { flexDirection: 'column', alignItems: 'stretch', gap: 2 },
  divider: { borderTopWidth: 1, borderTopColor: ios.separator },
  text: { flex: 1, minWidth: 0 },
  zh: { ...zhFont(500), fontSize: ZH, lineHeight: 25 },
  meaning: { ...textStyle.note, color: ios.secondary },
  names: { marginTop: 2 },
});
