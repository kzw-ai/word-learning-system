import { Fragment } from 'react';
import { View, type StyleProp, type TextStyle } from 'react-native';
import Text from '@/components/Text';
import { definitionSenses } from '@/lib/definition';
import { ios, tidyText } from '@/theme';

/** 给读屏器念的释义：词性写进文字里 */
export const spokenSenses = (definition: string): string =>
  definitionSenses(definition).map(({ pos, text }) => (pos ? `${pos}: ${text}` : text)).join('; ');

// 窄栏里只有十二个字母以内的意思整条不拆开（definition.ts 粘的是十八个以内）：再长的一行放不下，会从单词或括号中间断开
const loosen = (text: string) =>
  text.split('; ').map(meaning => (meaning.replace(/[\u3400-\u9fff]/g, 'xx').length > 12 ? meaning.replace(/\u00a0/g, ' ') : meaning)).join('; ');

/** 释义排成一段：每个词性用灰色粗一点的字写在它那几条意思前面（同网页 Senses）。narrow：放在一百多宽的窄栏里 */
export function Senses({ definition, narrow = false, style }: { definition: string; narrow?: boolean; style?: StyleProp<TextStyle> }) {
  return (
    <Text style={style} accessibilityLabel={spokenSenses(definition)} {...tidyText}>
      {definitionSenses(definition).map((sense, i) => (
        <Fragment key={i}>
          {i > 0 && '; '}
          {sense.pos && <Text style={{ color: ios.secondary, fontWeight: '600' }}>{sense.pos} </Text>}
          {narrow ? loosen(sense.text) : sense.text}
        </Fragment>
      ))}
    </Text>
  );
}

/** 窄栏里的另一种排法：词性单独占一行，意思写在它下面（单字页） */
export function StackedSenses({ definition, style }: { definition: string; style?: StyleProp<TextStyle> }) {
  return (
    <View accessible accessibilityLabel={spokenSenses(definition)}>
      {definitionSenses(definition).map((sense, i) => (
        <Fragment key={i}>
          {sense.pos && <Text style={[style, { color: ios.secondary, fontWeight: '600' }]}>{sense.pos}</Text>}
          <Text style={style} {...tidyText}>{loosen(sense.text)}</Text>
        </Fragment>
      ))}
    </View>
  );
}
