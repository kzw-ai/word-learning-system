import type { ReactNode } from 'react';
import { StyleSheet } from 'react-native';
import Text from './Text';
import { hasCharacterNotes } from '@/hooks/useLearningNavigation';
import type { WordData } from '@/hooks/useWordData';
import { ios, proseText, textStyle } from '@/theme';

/** 句子里的拼音：粗一点，不从中间断开 */
const Py = ({ children }: { children: string }) => <Text style={styles.pinyin}>{children.replace(/ /g, '\u00a0')}</Text>;

/**
 * 词页释义下面的一行小字（同网页 components/learning/WordNote.tsx）：零基础的人只看释义会糊涂的地方，说一句。
 * 只给一、二级的词；要加别的词，在这里加一条。
 * 变调：「一」的词页上 yī、yíxià、yìxiē 三种声调挨在一起，不说的话像印错了，或者以为要背三个读音。
 * 两个三声连着：拼音照规矩不改（nǐ hǎo），录音里第一个字却是往上的，照着标的读就不对
 */
const NOTES: Record<string, ReactNode> = {
  一: <>On its own and in dates it’s <Py>yī</Py>. When the next word has a falling tone (<Py>à</Py>), it’s said <Py>yí</Py>: <Py>yí gè</Py>. With any other tone, <Py>yì</Py>: <Py>yì tiān</Py>. The meaning stays the{'\u00a0'}same.</>,
  不: <>When the next word has a falling tone (<Py>à</Py>), it’s said <Py>bú</Py>: <Py>bú qù</Py>, not <Py>bù qù</Py>. The meaning stays the{'\u00a0'}same.</>,
};

/** 两个三声连着的词：念起来是什么样 */
const TWO_DIPS: Record<string, string> = {
  你好: 'ní hǎo', 可以: 'kéyǐ', 有点儿: 'yóudiǎnr', 水果: 'shuíguǒ', 哪里: 'nálǐ', 所以: 'suóyǐ', 手表: 'shóubiǎo', 洗手间: 'xíshǒujiān',
};
const twoDips = (word: WordData) => TWO_DIPS[word.hanzi] && (
  <>When two dipping tones (<Py>ǎ</Py>) come together, the first one rises (<Py>á</Py>). It’s written <Py>{word.pinyin}</Py> but said{'\u00a0'}<Py>{TWO_DIPS[word.hanzi]}</Py>.</>
);

const MEASURE_WORD = <>A measure word goes between a number and a noun, like “cups” in “two cups of tea”. Chinese uses one for almost everything you{'\u00a0'}count.</>;

export default function WordNote({ word }: { word: WordData }) {
  if (!word.characters.some(hasCharacterNotes)) return null;
  const note = (NOTES[word.hanzi] ?? twoDips(word)) || (word.definition.includes('measure word') ? MEASURE_WORD : null);
  return note ? <Text style={styles.note} {...proseText}>{note}</Text> : null;
}

const styles = StyleSheet.create({
  note: { ...textStyle.note, color: ios.secondary },
  pinyin: { fontWeight: '600', letterSpacing: 0, color: ios.label },
});
