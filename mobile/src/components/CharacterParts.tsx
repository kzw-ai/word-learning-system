import { useEffect, useState } from 'react';
import { Platform, StyleSheet, Text as NativeText, View } from 'react-native';
import Svg, { G, Path } from 'react-native-svg';
import Text from './Text';
import { curly, keepReading } from '@/lib/definition';
import { familyColumns, layoutParts, PART, partGap, partGlyph, partPadding, type PartText } from '@/lib/partsLayout';
import { loadCharacterData } from '@/lib/strokeData';
import type { CharacterPart, WordCharacter } from '@/lib/types';
import { glueWords } from '@/lib/zhText';
import { GUTTER, hanzi, ios, proseText, radius, textStyle, useBigText, useScale, useScreenClass, useTextScale, zhFont } from '@/theme';

// 部件是黑的，字的其余部分是浅灰，和笔顺动画里还没写到的笔画一个意思；比那个（ios.grid）深一点，小图里才看得出是同一个字（同网页）
const REST = '#c9d1e8';

/**
 * 部件旁边的两行字，接着部件念：「讠 means speech」「青 sounds like qīng」。不写 Meaning：像是在说整个字的意思。
 * 第二行是要看的，加粗；以前表音、现在只剩字形的不加粗，也没有白底，不和有用的部件抢
 */
export const describe = (part: CharacterPart): PartText => {
  switch (part.role) {
    case 'meaning': {
      // 「a person standing, in the old form」：古字形画的是它，现在看不出来了
      const [, old] = /^(.+), in the old form$/.exec(part.meaning ?? '') ?? [];
      return old ? { label: 'Once showed', value: curly(old) } : { label: 'Means', value: curly(part.meaning ?? '') };
    }
    case 'sound': return part.pinyin ? { label: 'Sounds like', value: part.pinyin } : { label: 'Gives', value: 'the sound' };
    case 'old sound': return { label: 'Old sound', value: part.pinyin, quiet: true };
    default: return { label: 'Only a shape', quiet: true };
  }
};

/** 楷体里没有的部件：笔画取不到时也不画，不然是一个方框 */
const NO_GLYPH = /[⺍⺮丂丩丷乂壴夬斿爫耂肰覀𠂇𠃓𢀖]/u;

/**
 * 部件在字里的样子：整个字都画出来，这个部件的几笔是黑的。不用另外比对，一眼看出它是字的哪一块、长什么样
 * （单独写出来的「⺍冖」是散的，「亻」不像一个字）。笔画没取到（strokes 是 null）、分不出是哪几笔时，单独写这个部件；
 * undefined 是还在取，先空着：一、二级的字都打包了，只有一瞬间
 */
function PartGlyph({ part, strokes, size }: { part: CharacterPart; strokes: string[] | null | undefined; size: number }) {
  if (strokes && part.strokes) {
    return (
      <Svg width={size} height={size} viewBox="0 0 1024 1024" accessible={false}>
        {/* 笔画数据的纵轴朝上 */}
        <G transform="translate(0, 900) scale(1, -1)">
          {strokes.map((path, i) => <Path key={i} d={path} fill={part.strokes!.includes(i) ? ios.label : REST} />)}
        </G>
      </Svg>
    );
  }
  if (strokes === undefined) return <View style={{ width: size, height: size }} />;
  if (NO_GLYPH.test(part.part)) return null;
  return (
    <View style={[styles.glyph, { minWidth: size, height: size }]}>
      <Text style={[hanzi, { fontSize: size * 0.8, lineHeight: size }]} allowFontScaling={false}>{part.part}</Text>
    </View>
  );
}

/**
 * 只在字的左边出现的部件，黑体只画在左半格里：夹在英文里时，右边空着的那半收回来，不和后面的字、标点隔开一大截。
 * 彳、犭 画得宽一些，少收一点。收的是字距，安卓上字距是两边各分一半、会把字往左推，所以那边不收；刂 要收左边，也不收
 */
const HALF: [RegExp, number][] = [[/^[讠氵亻扌忄饣纟钅礻衤冫]$/, 0.4], [/^[彳犭]$/, 0.2]];
const HAN_RUN = /([\u2e80-\u9fff\u2060]+)/;

/** 一句讲解：英文里夹着汉字，汉字粗一档（同样是 400，黑体比英文细，同网页）、几个字的不拆到两行；最后两个词连着，最后一行不只剩一个「土.」 */
export function Note({ text, large }: { text: string; large: boolean }) {
  const type = large ? textStyle.body : textStyle.note;
  const size = type.fontSize * useTextScale(type.fontSize);
  const whole = curly(text);
  const shown = glueWords(keepReading(whole).replace(/ ([^ ]{1,9}) ([^ ]{1,9})$/, ' $1\u00a0$2'), []);
  return (
    <Text style={type} accessibilityLabel={whole} {...proseText}>
      {shown.split(HAN_RUN).map((piece, i) => {
        if (i % 2 === 0) return piece;
        const tuck = Platform.OS === 'ios' ? HALF.find(([parts]) => parts.test(piece))?.[1] : undefined;
        return tuck === undefined
          ? <Text key={i} style={styles.han}>{piece}</Text>
          // 不用我们的 Text：它给汉字的字距定死是 0
          : <NativeText key={i} style={[zhFont(500), { letterSpacing: -tuck * size }]}>{piece}</NativeText>;
      })}
    </Text>
  );
}

/**
 * 字页上一个字的讲解（只有一、二级的字有，见 lib/types.ts，同网页 components/learning/CharacterParts.tsx）：
 * 由哪几部分组成、各管意思还是读音，一句话，同部件的字。large：单字词，一页只有这一个字，放大。inner：画板里面有多宽。
 * 几个部件都只剩字形的（这、些、它）不画部件：下面那句讲解已经说了，几块「Only a shape」没有给出新东西
 */
export default function CharacterParts({ item, large = false, inner }: { item: WordCharacter; large?: boolean; inner?: number }) {
  const { character, parts = [], note, family } = item;
  const screen = useScreenClass();
  const { short, roomy, narrow, width } = screen;
  const scale = useScale();
  const big = useBigText();
  const noteScale = useTextScale(15);
  const valueScale = useTextScale(large ? 17 : 15);
  // 连同是哪个字的一起记：换了字，旧的笔画不算
  const [loaded, setLoaded] = useState<{ character: string; strokes: string[] | null } | null>(null);
  const strokes = loaded?.character === character ? loaded.strokes : undefined;
  const drawn = parts.some(part => part.role !== 'shape');
  useEffect(() => {
    if (!drawn) return;
    let cancelled = false;
    const set = (next: string[] | null) => { if (!cancelled) setLoaded({ character, strokes: next }); };
    loadCharacterData(character).then(data => set(data.strokes), () => set(null));
    return () => { cancelled = true; };
  }, [character, drawn]);

  const room = inner ?? width - GUTTER * 2 - 32;
  const glyph = partGlyph(large, screen);
  const texts = parts.map(describe);
  const { style, widths } = layoutParts(texts, room, { large, short, narrow, glyph, scale: { label: noteScale, value: valueScale } });
  const pad = partPadding(large, narrow);
  const column = style === 'column';
  const inside = column
    ? { flexDirection: 'column', gap: PART.column.between, paddingHorizontal: PART.column.x, paddingVertical: PART.column.y } as const
    : { flexDirection: 'row', gap: pad.between, paddingLeft: pad.left, paddingRight: pad.right, paddingVertical: 6 } as const;

  const chars = family?.chars ?? [];
  const columns = large && chars.length > 0 ? familyColumns(chars, room, noteScale) : 0;
  return (
    <View style={{ gap: large ? (roomy ? 16 : 12) : 8 }}>
      {drawn && (
        <View style={[styles.parts, { gap: partGap(large) }]}>
          {parts.map((part, i) => {
            const { label, value, quiet } = texts[i];
            return (
              <View
                key={i}
                style={[styles.part, inside, quiet ? !column && styles.bare : styles.useful, { width: widths[i] }]}
                accessible
                accessibilityLabel={`${part.part} ${label.toLowerCase()}${value ? ` ${value}` : ''}`}
              >
                <PartGlyph part={part} strokes={strokes} size={glyph} />
                <View style={!column && styles.flex}>
                  <Text style={[styles.label, column && styles.center]}>{label}</Text>
                  {value ? <Text style={[large ? styles.valueLarge : styles.value, quiet && styles.quiet, column && styles.center]}>{value}</Text> : null}
                </View>
              </View>
            );
          })}
        </View>
      )}
      {note ? <Note text={note} large={large} /> : null}
      {family && chars.length > 0 && (
        // 同部件的字：多半还没学过，带上读音和意思。小的把「More with」放在最左边一列，只占两行；系统字号调大时也放到上面
        <View style={large || big ? styles.familyLarge : styles.family}>
          <Text style={[styles.more, !large && !big && styles.moreBeside]}>{large || big ? 'More with ' : 'More\nwith '}<Text style={styles.moreWith}>{family.part}</Text></Text>
          <View style={large ? styles.grid : [styles.list, !big && styles.flex]}>
            {chars.map(char => (
              <View
                key={char.character}
                style={large ? { width: Math.floor((room - 10 * (columns - 1)) / columns) } : styles.listed}
                accessible
                accessibilityLabel={`${char.character} ${char.pinyin}, ${curly(char.definition)}`}
              >
                <Text style={large ? styles.readingLarge : styles.reading}>
                  <Text style={large ? styles.charLarge : styles.char}>{char.character}</Text>{`\u00a0${char.pinyin}`}
                </Text>
                {/* 短的意思不拆开 */}
                <Text style={styles.meaning}>{scale <= 1.2 && char.definition.length <= 10 ? curly(char.definition).replace(/ /g, '\u00a0') : curly(char.definition)}</Text>
              </View>
            ))}
          </View>
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1, minWidth: 0 },
  center: { textAlign: 'center' },
  glyph: { alignItems: 'center', justifyContent: 'center' },
  han: { fontWeight: '500' },
  parts: { flexDirection: 'row', flexWrap: 'wrap' },
  part: { alignItems: 'center', borderRadius: radius.chip },
  useful: { backgroundColor: ios.surface },
  // 没有底色的两边不留空，少折一些行
  bare: { paddingLeft: 0, paddingRight: 0 },
  label: { ...textStyle.note, lineHeight: 19, color: ios.secondary },
  value: { ...textStyle.note, lineHeight: 19, marginTop: 2, fontWeight: '600' },
  valueLarge: { ...textStyle.body, lineHeight: 21, letterSpacing: 0, marginTop: 2, fontWeight: '600' },
  quiet: { fontWeight: '400', color: ios.secondary },
  family: { flexDirection: 'row', alignItems: 'flex-start', gap: 14 },
  familyLarge: { gap: 6 },
  more: { ...textStyle.note, lineHeight: 20, color: ios.secondary },
  moreBeside: { paddingTop: 4 },
  moreWith: { fontWeight: '500', color: ios.label },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  list: { flexDirection: 'row', flexWrap: 'wrap', columnGap: 14, rowGap: 6 },
  listed: { maxWidth: '100%' },
  reading: { ...textStyle.note, lineHeight: 26, color: ios.secondary },
  readingLarge: { ...textStyle.note, lineHeight: 32, color: ios.secondary },
  char: { fontSize: 19, fontWeight: '500', color: ios.label },
  charLarge: { fontSize: 24, fontWeight: '500', color: ios.label },
  meaning: { ...textStyle.note, lineHeight: 19, color: ios.secondary },
});
