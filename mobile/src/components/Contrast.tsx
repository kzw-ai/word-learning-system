import { createContext, Fragment, useContext, type ComponentRef, type ReactNode, type Ref } from 'react';
import { Platform, StyleSheet, View, type StyleProp, type TextStyle, type ViewStyle } from 'react-native';
import AudioPlayer from './AudioPlayer';
import Icon from './Icon';
import Panel from './Panel';
import { TARGET } from './PhraseTiles';
import RubySentence from './RubySentence';
import Text from './Text';
import ZhFlow, { flowWidth, markWords } from './ZhFlow';
import { alignPhrases, ellipsis, pairRuby, parseMistake, splitPoint, type Example, type Mistake } from '@/lib/contrastLayout';
import type { MarkedLine } from '@/lib/contrastText';
import { ruleSentences } from '@/lib/contrastView';
import { definitionSenses } from '@/lib/definition';
import { latinWidth } from '@/lib/textWidth';
import type { ConfusableWord } from '@/lib/types';
import { glueWords } from '@/lib/zhText';
import { GUTTER, ios, pinyinStyle, proseText, radius, textStyle, tidyText, useScale, useScreenClass, useTextScale, zhFont } from '@/theme';

/**
 * 辨析页讲解的各块（同网页 pages/confusable-words.tsx，改动两边一起改）：说明和例子分开，错的和对的上下对照，两个词的搭配左右对照。
 */

/** 正在讲的两个词，和其中正在学的是第几个：讲解、搭配、例句里都标出来，正在学的那个在画板、表头、例句里有蓝圈。readings 是各句的拼音行（一、二级） */
export const PairWords = createContext<{ words: string[]; target: number; readings?: Record<string, string> }>({ words: [], target: 0 });

/** 系统字号调得很大时左右两栏改成上下排：并排的话一行只有一两个单词 */
export const useStacked = () => useScale() >= 1.5;

const HANZI_RUN = /([\u3400-\u9fff…\u2060]*[\u3400-\u9fff][\u3400-\u9fff…\u2060]*)/;

/** 给读屏器的原文：勾叉念成 right、wrong，没有显示用的零宽字符 */
const spokenMarks = (text: string) =>
  ellipsis(text).replace(/\s*([✓✔✗✘])/g, (_, mark: string) => (/[✓✔]/.test(mark) ? ' (right)' : ' (wrong)'));

/** 最后两个词连着：系统的折行（proseText）两个平台都会让最后一行只剩一个词 */
const keepLast = (text: string) => text.replace(/ ([^\s\u3400-\u9fff]{1,10})$/, '\u00a0$1');

/** 行内的对错图标。安卓上行内的方块底边落在基线上，要往下挪一点才和字居中（同 Stem） */
const InlineMark = ({ right }: { right: boolean }) => {
  const size = 16 * useScale(1.6);
  return (
    <View style={{ width: size, height: size, transform: [{ translateY: Platform.OS === 'ios' ? 0 : size * 0.15 }] }}>
      <Icon name={right ? 'correct' : 'wrong'} size={16} color={right ? ios.green : ios.red} />
    </View>
  );
};

/**
 * 英文讲解的一段，里面夹着中文：八个字以内的中文不拆到两行；单独出现的这两个词加粗，其余中文 500（同样是 400，黑体的汉字比英文细）；
 * 跟在词后面的 ✓、✗ 换成练习页的对错图标，和前面的词、后面的标点连着，不单独折到下一行（像在标后面的内容）
 */
export function Explained({ text, style }: { text: string; style?: StyleProp<TextStyle> }) {
  const { words } = useContext(PairWords);
  // 很短的括号不拆开：「(to / you)」
  const shown = glueWords(keepLast(ellipsis(text)).replace(/\([^()\u3400-\u9fff]{1,10}\)/g, note => note.replace(/ /g, '\u00a0'))
    // 「use 对」也不拆开：结论不能单独掉到下一行
    .replace(/\b(use) (?=[\u3400-\u9fff]{1,4}(?![\u3400-\u9fff…]))/gi, '$1\u00a0'), words);
  return (
    <Text style={style} accessibilityLabel={spokenMarks(text)} {...proseText}>
      {shown.split(/(\s*[✓✔✗✘])/).map((part, i) => {
        if (i % 2 === 1) return <Fragment key={i}>{/^\s/.test(part) ? '\u00a0' : '\u2060'}<InlineMark right={/[✓✔]/.test(part)} /></Fragment>;
        const lead = i > 0 && /^[，。；、,.;:)）]/.test(part) ? '\u2060' : '';
        return (
          <Fragment key={i}>
            {lead}
            {part.split(HANZI_RUN).map((piece, j) => (j % 2 === 0 ? piece : (
              <Text key={j} style={words.includes(piece.replace(/\u2060/g, '')) ? styles.pairWord : styles.hanzi}>{piece}</Text>
            )))}
          </Fragment>
        );
      })}
    </Text>
  );
}

/** 标题下面的规则（一、二级）：一句放得下就整句换行。iOS 的行内文字不能整段不断，一句一块自己换行；读屏器念整段 */
export function Rule({ text, style }: { text: string; style?: StyleProp<ViewStyle> }) {
  const scale = useTextScale(textStyle.body.fontSize);
  return (
    <View style={[styles.rule, { columnGap: 5 * scale }, style]} accessible accessibilityLabel={spokenMarks(text)}>
      {ruleSentences(text).map((sentence, i) => <View key={i} style={styles.ruleSentence}><Explained text={sentence} style={textStyle.body} /></View>)}
    </View>
  );
}

const MARK = 18;

/** 前面带对错图标的一条中文，两个词垫白底。ring：正在学的那个用蓝圈。room：连图标在内有多宽可以用 */
function MarkedChinese({ text: raw, right, ring = false, size = 19, lineHeight = 27, gap = 8, room }: {
  text: string; right?: boolean; ring?: boolean; size?: number; lineHeight?: number; gap?: number; room: number;
}) {
  const { words, target } = useContext(PairWords);
  const scale = useTextScale(size);
  const text = ellipsis(raw);
  const mark = MARK * useScale(1.6);
  const flow = (
    <ZhFlow
      groups={markWords(text, words, ring ? target : undefined)}
      size={size * scale}
      lineHeight={Math.round(lineHeight * scale)}
      room={room - (right === undefined ? 0 : mark + gap)}
      label={text}
    />
  );
  if (right === undefined) return flow;
  return (
    <View style={[styles.marked, { gap }]}>
      <View style={{ marginTop: (lineHeight * scale - mark) / 2 }} accessible accessibilityLabel={right ? 'Right' : 'Wrong'}>
        <Icon name={right ? 'correct' : 'wrong'} size={MARK} color={right ? ios.green : ios.red} />
      </View>
      {flow}
    </View>
  );
}

/** 标着拼音的一句里，汉字、拼音多大 */
const RUBY = { example: 22, mistake: 20, pinyin: 15 };
/** 圈、白底比字两边各多出几个字宽 */
const RUBY_PAD = 0.18;

/**
 * 例句、常见错误里的一句：一、二级每个词上面标拼音，正在学的词圈蓝圈（ring），两个词里另外的垫白底。
 * 没有拼音的（三、四级）是 plain。right：前面带对错图标，对着汉字，不对着拼音。room：连图标在内有多宽可以用
 */
function RubyLine({ text, ring = false, right, size, room, plain }: { text: string; ring?: boolean; right?: boolean; size: number; room: number; plain: ReactNode }) {
  const { words, target, readings } = useContext(PairWords);
  const scale = useTextScale(size);
  const pinyinScale = useTextScale(RUBY.pinyin);
  const mark = MARK * useScale(1.6);
  const ruby = pairRuby(text, readings?.[text], words);
  if (!ruby) return <>{plain}</>;
  const line = (
    <RubySentence
      words={ruby}
      sentence={text}
      size={size}
      pinyinSize={RUBY.pinyin}
      room={room - (right === undefined ? 0 : mark + 8)}
      gap={8}
      targetEms={ring ? RUBY_PAD * 2 : 0}
      target={(word, font) => {
        const ringed = ring && word === words[target];
        // 蓝圈占地方：后面跟着标点时别压在圈上；白底两边各探出一点，不占地方
        const look = ringed ? [styles.rubyTarget, { paddingHorizontal: font * RUBY_PAD - TARGET.borderWidth }]
          : [styles.rubyWord, { paddingHorizontal: font * RUBY_PAD, marginHorizontal: -font * RUBY_PAD }];
        return <View style={look}><Text style={[styles.rubyText, { fontSize: font, lineHeight: Math.round(font * 1.25) }]} allowFontScaling={false}>{word}</Text></View>;
      }}
    />
  );
  if (right === undefined) return line;
  const drop = Math.round(RUBY.pinyin * pinyinScale * 1.25) + (Math.round(size * scale * 1.25) - mark) / 2;
  return (
    <View style={[styles.marked, styles.rubyMarked]}>
      <View style={{ marginTop: drop }} accessible accessibilityLabel={right ? 'Right' : 'Wrong'}>
        <Icon name={right ? 'correct' : 'wrong'} size={MARK} color={right ? ios.green : ios.red} />
      </View>
      {line}
    </View>
  );
}

/** 例子左右排时中间空多少 */
const EXAMPLE_GAP = 16;

/** 说明后面的几个例子，中文在左、意思在右。有错的才放对错图标，都是对的就不放了 */
function Examples({ items }: { items: Example[] }) {
  const { words } = useContext(PairWords);
  const { width } = useScreenClass();
  const scale = useScale();
  const marked = items.some(item => item.right === false);
  const room = width - GUTTER * 2 - 32;
  // 左边一栏的宽度按最长的那条中文定
  const column = Math.ceil(Math.max(...items.map(({ chinese }) => flowWidth(markWords(ellipsis(chinese), words), 19 * scale))) + (marked ? MARK * scale + 8 : 0)) + 6;
  // 英文里最长的一段（最后两个词连着，见 keepLast）要排得下，不然单词会从中间断开
  const widest = Math.max(...items.map(({ english }) => Math.max(0, ...keepLast(english ?? '').split(' ').map(latinWidth)))) * (textStyle.note.fontSize ?? 15) * scale;
  // 中文太长时意思只剩一窄条，改成上下排
  const long = useStacked() || items.some(item => item.chinese.length > 7) || room - column - EXAMPLE_GAP < widest;
  return (
    <Panel style={[styles.examples, long && styles.examplesLong]}>
      {items.map((item, i) => {
        const chinese = <MarkedChinese text={item.chinese} right={marked ? item.right !== false : undefined} room={long ? room : column} />;
        const english = item.english ? <Explained text={item.english} style={styles.english} /> : null;
        return long ? <View key={i}>{chinese}{english}</View> : (
          <View key={i} style={styles.example}>
            <View style={{ width: column }}>{chinese}</View>
            <View style={styles.exampleEnglish}>{english}</View>
          </View>
        );
      })}
    </Panel>
  );
}

/** 讲解的正文：素材里一行一段，段里举的例子单独放一块画板；「·」「1.」开头的是列表，换行后和上一行的字对齐 */
export function Points({ lines }: { lines: string[] }) {
  return (
    <View style={styles.points}>
      {lines.map((line, i) => {
        const item = /^(·|\d+\.(?!\d))\s*(.+)$/.exec(line);
        if (item) {
          return (
            <View key={i} style={styles.item}>
              <Text style={styles.bullet}>{item[1] === '·' ? '•' : item[1]}</Text>
              <Explained text={item[2]} style={[textStyle.body, styles.flex]} />
            </View>
          );
        }
        return (
          <View key={i} style={styles.point}>
            {splitPoint(ellipsis(line)).map((part, j) => (
              typeof part === 'string' ? <Explained key={j} text={part} style={textStyle.body} /> : <Examples key={j} items={part} />
            ))}
          </View>
        );
      })}
    </View>
  );
}

/** 两个词各占一列，一行是意思对应的两条搭配。不是一边一个的（一行三条）占满一整行 */
export function PhraseTable({ rows }: { rows: MarkedLine[][] }) {
  const { words, target } = useContext(PairWords);
  const { width, narrow } = useScreenClass();
  const stacked = useStacked();
  const room = width - GUTTER * 2 - 32;
  // 一条搭配：中文在上，意思（错的写为什么不对）在下
  const draw = (phrase: MarkedLine, key: number, space: number) => (
    <View key={key} style={styles.phrase}>
      <MarkedChinese text={phrase.chinese} right={phrase.right} size={narrow ? 17 : 19} gap={6} room={space} />
      {phrase.english ? <Explained text={phrase.english} style={[styles.english, styles.tight]} /> : null}
    </View>
  );
  return (
    <Panel style={styles.table}>
      {!stacked && (
        <View style={styles.columns}>
          {words.map((word, i) => (
            <View key={i} style={styles.phrase}>
              <View style={i === target ? styles.headTarget : styles.head}><Text style={styles.headWord} accessibilityRole="header" accessibilityLanguage="zh-CN">{word}</Text></View>
            </View>
          ))}
        </View>
      )}
      {rows.map((row, i) => {
        const pair = stacked ? null : alignPhrases(row, words);
        return (
          <View key={i} style={[styles.tableRow, (i > 0 || !stacked) && styles.line, i === rows.length - 1 && styles.lastRow, pair ? styles.columns : styles.stack]}>
            {(pair ?? row).map((phrase, j) => draw(phrase, j, pair ? (room - 16) / 2 : room))}
          </View>
        );
      })}
    </Panel>
  );
}

/** 对的例句：正在学的词圈蓝圈，下面英文、说明 */
export function ExampleSentences({ examples }: { examples: { line: string; example: MarkedLine | null }[] }) {
  const { width } = useScreenClass();
  const room = width - GUTTER * 4;
  return (
    <Panel style={styles.sentences}>
      {examples.map(({ line, example }, i) => (
        <View key={i} style={[styles.sentence, i > 0 && styles.line]}>
          <RubyLine text={example?.chinese ?? line} ring size={RUBY.example} room={room} plain={<MarkedChinese text={example?.chinese ?? line} ring size={20} lineHeight={35} room={room} />} />
          {example?.english ? <Text style={[styles.english, styles.tight]} {...proseText}>{keepLast(example.english)}</Text> : null}
          {example?.note ? <Explained text={example.note} style={[textStyle.note, styles.note]} /> : null}
        </View>
      ))}
    </Panel>
  );
}

/** 一条常见错误：什么时候会错，红叉、绿勾上下对照，下面是意思和为什么 */
function MistakeRow({ when, wrong, right, note }: Mistake) {
  const { width } = useScreenClass();
  const { readings } = useContext(PairWords);
  const room = width - GUTTER * 4;
  const indent = { paddingLeft: MARK * useScale(1.6) + 8 };
  return (
    <View style={styles.mistake}>
      {when ? <Explained text={when} style={styles.english} /> : null}
      {[...wrong, ...right].map((item, i) => (
        // 标了拼音的一句有两层，折行时更高：两句之间比一句里的两行隔得开
        <View key={i} style={readings && i > 0 && styles.apart}>
          <RubyLine text={item.chinese} right={i >= wrong.length} size={RUBY.mistake} room={room} plain={<MarkedChinese text={item.chinese} right={i >= wrong.length} room={room} />} />
          {item.english ? <View style={indent}><Explained text={item.english} style={styles.english} /></View> : null}
        </View>
      ))}
      {note ? <View style={indent}><Explained text={note} style={textStyle.note} /></View> : null}
    </View>
  );
}

/** 常见错误和错的例句放在一起，都是上下对照 */
export function Mistakes({ lines, examples }: { lines: string[]; examples: MarkedLine[] }) {
  const rows: ReactNode[] = [
    ...lines.map((line, i) => {
      const mistake = parseMistake(ellipsis(line));
      return mistake ? <MistakeRow key={i} {...mistake} /> : <Explained key={i} text={line.replace(/^·\s*/, '')} style={textStyle.body} />;
    }),
    ...examples.map((example, i) => (
      <MistakeRow
        key={`example-${i}`}
        wrong={[example.fixed ? { chinese: example.chinese } : example]}
        right={example.fixed ? [{ chinese: example.fixed, english: example.english }] : []}
        note={example.note}
      />
    )),
  ];
  return (
    <Panel style={styles.mistakes}>
      {rows.map((row, i) => <View key={i} style={i > 0 && styles.mistakeLine}>{row}</View>)}
    </Panel>
  );
}

/** 白底的圆喇叭：浅灰、浅蓝、浅绿、浅红的底上都看得清 */
export const PlayWord = ({ word }: { word: ConfusableWord }) => (
  <AudioPlayer text={word.hanzi ?? word.pinyin} audioUrl={word.audio || undefined} language="zh-CN" variant="onSheet" label={`Play ${word.pinyin}`} />
);

/**
 * 两个词并排，正在学的那个浅蓝底加蓝圈。拼音、词性、意思都在同一条线上，长短不一也能横着比。
 * 字、拼音、意思按画板宽度缩小，不折行、不挤到喇叭；两边一样大。firstWord：换了一对以后把读屏焦点放到第一个词上
 */
export function WordPanels({ words, target, firstWord }: { words: ConfusableWord[]; target: number; firstWord: Ref<ComponentRef<typeof Text>> }) {
  const { width, short, narrow } = useScreenClass();
  const [hanziScale, pinyinScale, scale] = [useTextScale(36), useTextScale(19), useTextScale(17)];
  const stacked = useStacked();
  const pad = narrow ? 12 : 16;
  const inner = (stacked ? width - GUTTER * 2 : (width - GUTTER * 2 - 12) / 2) - pad * 2;
  const chars = Math.max(1, ...words.map(({ hanzi }) => Array.from(hanzi ?? '').length));
  const letters = Math.max(...words.map(({ pinyin }) => pinyin.length));
  // 意思里最长的一个单词（recommendation）：比一栏还宽时整段小一点，不从单词中间断开
  const longest = Math.max(...words.flatMap(({ definition }) => (definition ?? '').split(/[\s/]+/)).map(piece => piece.length));
  // 46 是喇叭，再空出 8：三个字的词不贴着它
  const hanziSize = Math.min(36 * hanziScale, (inner - 46 - 8) / chars);
  const pinyinSize = Math.min(19 * pinyinScale, inner / (letters * 0.62));
  const senseSize = Math.max(14 * scale, Math.min((narrow ? 15 : 17) * scale, inner / (longest * 0.59)));
  const pinyin = [styles.panelPinyin, { fontSize: pinyinSize, lineHeight: Math.round(19 * 1.4 * Math.max(1, pinyinSize / 19)) }];
  const sense = { fontSize: senseSize, lineHeight: Math.round(senseSize * 1.375) };
  // 一行放得下的一条意思整条不拆开，放不下的整条换到下一行；比一栏还长的那条才在里面折
  const meanings = (text: string) => glueWords(text, []).split('; ').map(meaning => meaning.replace(/[ \u00a0]/g, latinWidth(meaning) * senseSize < inner - 6 ? '\u00a0' : ' ')).join('; ');
  return (
    <View style={[styles.panels, short && styles.panelsShort, stacked && styles.panelsStacked]}>
      {words.map((word, i) => {
        const [first, ...rest] = definitionSenses(word.definition);
        return (
          <View key={i} style={[styles.panel, !stacked && styles.flex, i === target ? [TARGET, { padding: pad - TARGET.borderWidth }] : { padding: pad }]}>
            <View style={styles.panelHead}>
              {word.hanzi ? (
                <Text ref={i === 0 ? firstWord : undefined} style={[styles.panelHanzi, { fontSize: hanziSize, lineHeight: Math.round(hanziSize * 1.3) }]} allowFontScaling={false} accessibilityRole="header" accessibilityLanguage="zh-CN">{word.hanzi}</Text>
              ) : <Text ref={i === 0 ? firstWord : undefined} style={[pinyin, styles.panelNoHanzi]} allowFontScaling={false} accessibilityRole="header">{word.pinyin}</Text>}
              <PlayWord word={word} />
            </View>
            <Text style={pinyin} allowFontScaling={false}>{word.hanzi ? word.pinyin : ' '}</Text>
            <Text style={styles.panelPos}>{first?.pos ?? ' '}</Text>
            <Text style={[styles.panelSense, sense]} allowFontScaling={false} {...tidyText}>{meanings(first?.text ?? '')}</Text>
            {rest.map((other, j) => (
              <Fragment key={j}>
                {other.pos ? <Text style={[styles.panelPos, styles.panelMore]}>{other.pos}</Text> : null}
                <Text style={[styles.panelSense, sense]} allowFontScaling={false} {...tidyText}>{meanings(other.text)}</Text>
              </Fragment>
            ))}
          </View>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1, minWidth: 0 },
  hanzi: { fontWeight: '500' },
  pairWord: { fontWeight: '600' },
  english: { ...textStyle.note, color: ios.secondary },
  tight: { marginTop: 2 },
  note: { marginTop: 4 },
  line: { borderTopWidth: 1, borderTopColor: ios.separator },
  marked: { flexDirection: 'row', alignItems: 'flex-start' },
  rule: { flexDirection: 'row', flexWrap: 'wrap' },
  ruleSentence: { maxWidth: '100%' },
  rubyMarked: { gap: 8 },
  rubyText: { fontWeight: '600', letterSpacing: 0 },
  rubyWord: { borderRadius: 8, backgroundColor: ios.surface },
  // 圈的上下边不占地方，字和旁边的词在一条线上
  rubyTarget: { ...TARGET, borderRadius: 8, marginVertical: -TARGET.borderWidth },
  examples: { paddingHorizontal: 16, paddingVertical: 14, gap: 6 },
  examplesLong: { gap: 10 },
  example: { flexDirection: 'row', gap: EXAMPLE_GAP },
  // 意思的第一行和中文居中对齐
  exampleEnglish: { flex: 1, minWidth: 0, paddingTop: 3 },
  points: { gap: 20 },
  point: { gap: 10 },
  item: { flexDirection: 'row', gap: 8 },
  bullet: { ...textStyle.body, color: ios.secondary, fontVariant: ['tabular-nums'] },
  table: { paddingHorizontal: 16, paddingTop: 12, paddingBottom: 16 },
  columns: { flexDirection: 'row', columnGap: 16 },
  stack: { gap: 12 },
  phrase: { flex: 1, minWidth: 0, flexBasis: 'auto' },
  head: { alignSelf: 'flex-start', marginBottom: 12, paddingVertical: 2 },
  headTarget: { ...TARGET, alignSelf: 'flex-start', marginBottom: 12, paddingHorizontal: 6, borderRadius: 10 },
  headWord: { ...zhFont(600), fontSize: 20, lineHeight: 30 },
  tableRow: { paddingVertical: 12 },
  lastRow: { paddingBottom: 0 },
  sentences: { paddingHorizontal: GUTTER, paddingVertical: 4 },
  sentence: { paddingVertical: 16 },
  mistakes: { paddingHorizontal: GUTTER, paddingVertical: GUTTER },
  mistakeLine: { borderTopWidth: 1, borderTopColor: ios.separator, marginTop: 16, paddingTop: 16 },
  mistake: { gap: 6 },
  apart: { marginTop: 10 },
  panels: { flexDirection: 'row', gap: 12, marginTop: 20 },
  panelsShort: { marginTop: 16 },
  panelsStacked: { flexDirection: 'column' },
  panel: { backgroundColor: ios.bg, borderRadius: radius.panel },
  panelHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginRight: -6 },
  panelHanzi: zhFont(500),
  panelNoHanzi: { color: ios.label, fontWeight: '600', marginTop: 0 },
  panelPinyin: { ...pinyinStyle, marginTop: 4 },
  panelPos: { ...textStyle.note, color: ios.secondary, marginTop: 6 },
  panelMore: { marginTop: 8 },
  panelSense: { marginTop: 2, letterSpacing: -0.15 },
});
