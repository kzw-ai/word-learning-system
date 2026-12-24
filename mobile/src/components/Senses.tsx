import { Fragment } from 'react';
import type { StyleProp, TextStyle } from 'react-native';
import Text from '@/components/Text';
import { definitionSenses } from '@/lib/definition';
import { ios } from '@/theme';

/** 给读屏器念的释义：词性写进文字里 */
export const spokenSenses = (definition: string): string =>
  definitionSenses(definition).map(({ pos, text }) => (pos ? `${pos}: ${text}` : text)).join('; ');

/** 释义排成一段：每个词性用灰色粗一点的字写在它那几条意思前面（同网页 Senses） */
export function Senses({ definition, style }: { definition: string; style?: StyleProp<TextStyle> }) {
  return (
    <Text style={style} accessibilityLabel={spokenSenses(definition)}>
      {definitionSenses(definition).map((sense, i) => (
        <Fragment key={i}>
          {i > 0 && '; '}
          {sense.pos && <Text style={{ color: ios.secondary, fontWeight: '600' }}>{sense.pos} </Text>}
          {sense.text}
        </Fragment>
      ))}
    </Text>
  );
}
