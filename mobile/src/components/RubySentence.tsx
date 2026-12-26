import { useLayoutEffect, useRef, useState, type ComponentRef, type ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';
import { TARGET } from './PhraseTiles';
import Text from './Text';
import { balancedWidth } from '@/lib/balanceLines';
import { blockWidth, clauseBlocks, closeQuote, groupClauses } from '@/lib/clauses';
import { keepParticles, splitMarks, type RubyWord } from '@/lib/rubyPinyin';
import { latinWidth } from '@/lib/textWidth';
import { GUTTER, ios, radius, useScreenClass, useTextScale } from '@/theme';

/** 汉字一个字宽，数字、字母大半个 */
const zhWidth = (zh: string) => Array.from(zh).reduce((sum, char) => sum + (/[!-~]/.test(char) ? 0.6 : 1), 0);

const GAP = 6; // 词和词之间
const PILL = 8; // 蓝圈两边

/**
 * 一句话，拼音标在每个词的正上方，正在学的词圈出来（同网页 WordBlocks 的 RubyText）。词和词之间才折行，一行放得下的小句不拆开；
 * 「的、了、吗」跟着前一个词；标点跟在词后面，不算在词的宽度里，拼音才对得正。读屏器念整句。
 */
export default function RubySentence({ words, sentence, size, pinyinSize, room, target, targetEms = 0, gap = 14 }: {
  words: RubyWord[];
  /** 读屏器念的 */
  sentence: string;
  size: number;
  pinyinSize: number;
  /** 有多宽可以用，默认是页面里一块左右留白 20 的画板 */
  room?: number;
  /** 练习题里正在考的词另外画（空位、填上的字），不圈。font：汉字现在的字号（已经跟着系统字号变过） */
  target?: (word: string, font: number) => ReactNode;
  /** 另外画的比字宽出几个字 */
  targetEms?: number;
  /** 行和行之间留多高 */
  gap?: number;
}) {
  const { width } = useScreenClass();
  const scale = useTextScale(size);
  const pinyinScale = useTextScale(pinyinSize);
  const space = room ?? width - GUTTER * 4;
  // 有拼音的位置留着（填字题缺的那个字），空着不标：宽度照留着的算，填上以后不挪
  const above = (word: RubyWord) => word.pinyin || word.reserved || '';
  const ems = (word: RubyWord, zh = word.zh) => zhWidth(zh) + (word.target ? targetEms : 0);
  const ring = (word: RubyWord) => word.target === true && !target;
  const cores = words.map(word => ({ zh: ems(word), pinyin: latinWidth(above(word)) }));
  // 跟着系统字号变大，最长的一个词一行放得下为止
  const font = Math.min(size * scale, (space - PILL * 2) / Math.max(1, ...cores.map(core => core.zh)));
  const small = Math.min(pinyinSize * pinyinScale, (space - PILL * 2) / Math.max(1, ...cores.map(core => core.pinyin)));
  const roomFor = (run: RubyWord[]) => run.reduce((sum, word) => sum + Math.max(ems(word) * font, latinWidth(above(word)) * small) + (ring(word) ? PILL * 2 : 0) + GAP, 0) <= space;
  const clauses = groupClauses(keepParticles(words, roomFor));

  // 量出每一块多宽，一行放得下的小句并成一块，再把整句收窄到每行差不多长。画到屏幕上以前就量好，看不到跳动
  const boxes = useRef<(ComponentRef<typeof View> | null)[]>([]);
  const key = `${sentence} ${font} ${small} ${space}`;
  const [measured, setMeasured] = useState<{ key: string; widths: number[] } | null>(null);
  const count = clauses.reduce((sum, runs) => sum + runs.length, 0);
  useLayoutEffect(() => {
    setMeasured({ key, widths: boxes.current.slice(0, count).map(box => box?.getBoundingClientRect().width ?? 0) });
  }, [key, count]);
  const widths = measured?.key === key ? measured.widths : null;
  let at = 0;
  const numbered = clauses.map(runs => runs.map(run => ({ run, at: at++ })));
  type Piece = (typeof numbered)[number][number];
  const blocks: Piece[][] = widths ? clauseBlocks(numbered, piece => widths[piece.at], space, GAP) : numbered.flat().map(piece => [piece]);
  const balanced = widths && balancedWidth(blocks.map(pieces => blockWidth(pieces.map(piece => widths[piece.at]), GAP)), space, GAP);
  // 每块四舍五入都可能多出一点：不够宽就会多折一行
  const maxWidth = balanced ? Math.min(space, balanced + 1) : space;

  const hanzi = [styles.zh, { fontSize: font, lineHeight: Math.round(font * 1.25) }];
  const pinyin = [styles.pinyin, { fontSize: small, lineHeight: Math.round(small * 1.25) }];
  const draw = (word: RubyWord, i: number) => {
    const [before, core, after] = splitMarks(word.zh);
    // 拼音比词宽时（「上 shang」）词的两边有空：标点往回收，挨着字，不挨着拼音
    const hug = ring(word) ? 0 : Math.min(0, (ems(word, core) * font - latinWidth(above(word)) * small) / 2);
    const [marks, quote] = closeQuote(after);
    return (
      <View key={i} style={styles.word}>
        {before ? <Text style={[hanzi, { marginRight: hug }]} allowFontScaling={false}>{before}</Text> : null}
        <View style={[styles.core, ring(word) && styles.target]}>
          <Text style={[pinyin, ring(word) && styles.pinyinTarget, !word.pinyin && styles.reserved]} allowFontScaling={false}>{above(word) || ' '}</Text>
          {word.target && target ? target(core, font) : <Text style={hanzi} allowFontScaling={false}>{core}</Text>}
        </View>
        {marks ? <Text style={[hanzi, { marginLeft: hug }]} allowFontScaling={false}>{marks}</Text> : null}
        {quote ? <Text style={[hanzi, { marginLeft: -0.45 * font }]} allowFontScaling={false}>{quote}</Text> : null}
      </View>
    );
  };
  return (
    <View style={[styles.sentence, { maxWidth, rowGap: gap }]} accessible accessibilityLabel={sentence} accessibilityLanguage="zh-CN">
      {blocks.map(pieces => (
        <View key={pieces[0].at} style={styles.run}>
          {pieces.map(piece => (
            <View key={piece.at} ref={box => { boxes.current[piece.at] = box; }} style={styles.run} collapsable={false}>{piece.run.map(draw)}</View>
          ))}
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  sentence: { flexDirection: 'row', flexWrap: 'wrap', columnGap: GAP },
  run: { flexDirection: 'row', alignItems: 'flex-end', gap: GAP },
  word: { flexDirection: 'row', alignItems: 'flex-end' },
  core: { alignItems: 'center' },
  // 蓝圈往外多出来的 4 用负的外边距收回来，字和旁边的词在一条线上
  target: { ...TARGET, borderRadius: radius.chip, paddingHorizontal: PILL - TARGET.borderWidth, paddingVertical: 4 - TARGET.borderWidth, marginVertical: -4 },
  zh: { fontWeight: '500', letterSpacing: 0 },
  pinyin: { fontWeight: '500', letterSpacing: 0, color: ios.pinyin },
  pinyinTarget: { color: ios.tintPressed },
  reserved: { opacity: 0 },
});
