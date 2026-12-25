import { StyleSheet } from 'react-native';
import Text from './Text';
import { definitionSenses } from '@/lib/definition';
import { ios, textStyle, tidyText, useBigText } from '@/theme';

/** 画板下面提一下这个词的意思：从搭配、例句回想词义时不用翻回词页（同网页 WordBlocks） */
export default function WordReminder({ word }: { word: { hanzi: string; definition: string } }) {
  const [sense] = definitionSenses(word.definition);
  // 系统字号调得很大时不截断
  const big = useBigText();
  if (!sense) return null;
  return (
    <Text style={styles.line} numberOfLines={big ? undefined : 2} {...tidyText}>
      <Text style={styles.word} accessibilityLanguage="zh-CN">{word.hanzi}</Text>
      {`\u2002${sense.text}`}
    </Text>
  );
}

const styles = StyleSheet.create({
  line: { ...textStyle.body, color: ios.secondary },
  word: { fontWeight: '600', color: ios.label },
});
