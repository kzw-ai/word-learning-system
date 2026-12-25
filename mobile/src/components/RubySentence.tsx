import { useLayoutEffect, useRef, useState, type ComponentRef } from 'react';
import { StyleSheet, View } from 'react-native';
import { TARGET } from './PhraseTiles';
import Text from './Text';
import { balancedWidth } from '@/lib/balanceLines';
import { keepParticles, splitMarks, type RubyWord } from '@/lib/rubyPinyin';
import { latinWidth } from '@/lib/textWidth';
import { GUTTER, ios, radius, useScreenClass, useTextScale } from '@/theme';

/** 汉字一个字宽，数字、字母大半个 */
const zhWidth = (zh: string) => Array.from(zh).reduce((sum, char) => sum + (/[!-~]/.test(char) ? 0.6 : 1), 0);

const GAP = 6; // 词和词之间
const PILL = 8; // 蓝圈两边

/**
 * 一句话，拼音标在每个词的正上方，正在学的词圈出来（同网页 WordBlocks 的 RubyText）。词和词之间才折行；
 * 「的、了、吗」跟着前一个词；标点跟在词后面，不算在词的宽度里，拼音才对得正。读屏器念整句。
 * room：有多宽可以用，默认是页面里一块左右留白 20 的画板
 */
export default function RubySentence({ words, sentence, size, pinyinSize, room }: { words: RubyWord[]; sentence: string; size: number; pinyinSize: number; room?: number }) {
  const { width } = useScreenClass();
  const scale = useTextScale(size);
  const pinyinScale = useTextScale(pinyinSize);
  const space = room ?? width - GUTTER * 4;
  const cores = words.map(word => ({ zh: zhWidth(word.zh), pinyin: latinWidth(word.pinyin) }));
  // 跟着系统字号变大，最长的一个词一行放得下为止
  const font = Math.min(size * scale, (space - PILL * 2) / Math.max(1, ...cores.map(core => core.zh)));
  const small = Math.min(pinyinSize * pinyinScale, (space - PILL * 2) / Math.max(1, ...cores.map(core => core.pinyin)));
  const roomFor = (run: RubyWord[]) => run.reduce((sum, word) => sum + Math.max(zhWidth(word.zh) * font, latinWidth(word.pinyin) * small) + (word.target ? PILL * 2 : 0) + GAP, 0) <= space;
  const runs = keepParticles(words, roomFor);

  // 量出每一块多宽，把整句收窄到每行差不多长。画到屏幕上以前就量好，看不到跳动
  const blocks = useRef<(ComponentRef<typeof View> | null)[]>([]);
  const key = `${sentence} ${font} ${small} ${space}`;
  const [balanced, setBalanced] = useState<{ key: string; width: number | null } | null>(null);
  const count = runs.length;
  useLayoutEffect(() => {
    const widths = blocks.current.slice(0, count).map(block => block?.getBoundingClientRect().width ?? 0);
    setBalanced({ key, width: balancedWidth(widths, space, GAP) });
  }, [key, count, space]);
  const maxWidth = balanced?.key === key && balanced.width !== null ? balanced.width + 1 : space;

  const hanzi = [styles.zh, { fontSize: font, lineHeight: Math.round(font * 1.25) }];
  const pinyin = [styles.pinyin, { fontSize: small, lineHeight: Math.round(small * 1.25) }];
  const draw = (word: RubyWord, i: number) => {
    const [before, core, after] = splitMarks(word.zh);
    // 拼音比词宽时（「上 shang」）词的两边有空：标点往回收，挨着字，不挨着拼音
    const hug = word.target ? 0 : Math.min(0, (zhWidth(core) * font - latinWidth(word.pinyin) * small) / 2);
    return (
      <View key={i} style={styles.word}>
        {before ? <Text style={[hanzi, { marginRight: hug }]} allowFontScaling={false}>{before}</Text> : null}
        <View style={[styles.core, word.target && styles.target]}>
          <Text style={[pinyin, word.target && styles.pinyinTarget]} allowFontScaling={false}>{word.pinyin || ' '}</Text>
          <Text style={hanzi} allowFontScaling={false}>{core}</Text>
        </View>
        {after ? <Text style={[hanzi, { marginLeft: hug }]} allowFontScaling={false}>{after}</Text> : null}
      </View>
    );
  };
  return (
    <View style={[styles.sentence, { maxWidth }]} accessible accessibilityLabel={sentence} accessibilityLanguage="zh-CN">
      {runs.map((run, i) => (
        <View key={i} ref={block => { blocks.current[i] = block; }} style={styles.run} collapsable={false}>{run.map(draw)}</View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  sentence: { flexDirection: 'row', flexWrap: 'wrap', columnGap: GAP, rowGap: 14 },
  run: { flexDirection: 'row', alignItems: 'flex-end', gap: GAP },
  word: { flexDirection: 'row', alignItems: 'flex-end' },
  core: { alignItems: 'center' },
  // 蓝圈往外多出来的 4 用负的外边距收回来，字和旁边的词在一条线上
  target: { ...TARGET, borderRadius: radius.chip, paddingHorizontal: PILL - TARGET.borderWidth, paddingVertical: 4 - TARGET.borderWidth, marginVertical: -4 },
  zh: { fontWeight: '500', letterSpacing: 0 },
  pinyin: { fontWeight: '500', letterSpacing: 0, color: ios.pinyin },
  pinyinTarget: { color: ios.tintPressed },
});
