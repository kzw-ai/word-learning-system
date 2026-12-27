import { StyleSheet } from 'react-native';
import { Gloss } from './exercise/Gloss';
import Text from './Text';
import { withZh } from './Zh';
import { hasCharacterNotes } from '@/hooks/useLearningNavigation';
import { definitionSenses } from '@/lib/definition';
import type { WordCharacter } from '@/lib/types';
import { ios, textStyle, useBigText, useScreenClass } from '@/theme';

/** 画板下面提一下这个词的意思：从搭配、例句回想词义时不用翻回词页（同网页 WordBlocks）。几个词性的不写：上面用的不一定是第一条（「去过中国」下面写 to spend (time)） */
export default function WordReminder({ word }: { word: { hanzi: string; definition: string; characters?: WordCharacter[] } }) {
  const [sense, ...others] = definitionSenses(word.definition);
  // 系统字号调得很大时不截断
  const big = useBigText();
  const { narrow } = useScreenClass();
  if (!sense || others.length > 0) return null;
  // 一、二级有几个词的意思写得长（啊、地），窄屏上两行放不下
  const lines = narrow && word.characters?.some(hasCharacterNotes) ? 3 : 2;
  return (
    // 放不下时整条意思去掉（见 Gloss），不从括号中间截断
    <Gloss
      style={styles.line}
      lines={big ? undefined : lines}
      before={<><Text style={styles.word} accessibilityLanguage="zh-CN">{withZh(word.hanzi)}</Text>{'\u2002'}</>}
      text={sense.text}
    />
  );
}

const styles = StyleSheet.create({
  line: { ...textStyle.body, color: ios.secondary },
  word: { fontWeight: '600', color: ios.label },
});
