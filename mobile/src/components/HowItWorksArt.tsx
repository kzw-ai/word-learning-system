import type { ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';
import { TARGET } from './PhraseTiles';
import Text from './Text';
import WordTiles from './WordTiles';
import { ios, radius, useScreenClass, zhFont } from '@/theme';

/**
 * 「How it works」三页的小图（同网页 OnboardingArt，改动两边一起改）：用学习页真实的样子画（自评选项、字到句、复习日历），
 * 一眼看出接下来会碰到什么。只是配图：读屏器念下面的标题和说明，字也不跟系统字号变大
 */
const fixed = { allowFontScaling: false } as const;

/** 例子用一级的词，几级的人都看得懂：零基础的人先看到满屏生字，会以为走错了 */
const WORD = '学生';

function Frame({ gap = 0, row = false, children }: { gap?: number; row?: boolean; children: ReactNode }) {
  const { short } = useScreenClass();
  return <View style={[styles.frame, short && styles.frameShort, row && styles.row, { gap }]}>{children}</View>;
}

// 选项同 OptionTile：白底、描边、厚底边，选中的浅蓝底蓝圈，字都是黑的
function Option({ selected = false, children }: { selected?: boolean; children: string }) {
  const { short, narrow } = useScreenClass();
  const shape = { height: short ? 31 : 42, borderRadius: short ? 11 : 14 };
  return (
    <View>
      {!selected && <View style={[styles.edge, { borderRadius: shape.borderRadius }]} />}
      <View style={[styles.option, shape, narrow && styles.optionNarrow, selected && TARGET]}>
        <Text {...fixed} numberOfLines={1} style={[styles.optionText, short && styles.optionTextShort]}>{children}</Text>
      </View>
    </View>
  );
}

/** 自评：左边深蓝画板上的词，右边选熟悉程度 */
export function SelfCheckArt() {
  const { short, narrow } = useScreenClass();
  const width = short || narrow ? 104 : 132;
  return (
    <Frame row gap={narrow ? 8 : 12}>
      <View style={[styles.word, { width, height: short ? 105 : 142 }]}><WordTiles word={WORD} max={56} room={width - 20} /></View>
      <View style={{ gap: short ? 6 : 8 }}>
        <Option>Never seen it</Option>
        <Option selected>I’ve seen it before</Option>
        <Option>I can use it</Option>
      </View>
    </Frame>
  );
}

/** 学一个词：字（田字格）→ 词 → 搭配 → 句子，一行比一行长；正在学的词一直是蓝圈 */
export function StepsArt() {
  const { short } = useScreenClass();
  const box = short ? styles.tileShort : styles.tile;
  const text = [styles.tileText, short && styles.tileTextShort];
  const sentence = [styles.sentence, short && styles.sentenceShort];
  const target = <View style={[box, TARGET]}><Text {...fixed} style={text}>{WORD}</Text></View>;
  return (
    <Frame gap={short ? 4 : 6}>
      <WordTiles word={WORD} max={short ? 30 : 45} />
      {target}
      <View style={styles.phrase}>
        <View style={box}><Text {...fixed} style={text}>好</Text></View>
        {target}
      </View>
      <View style={[box, styles.row]}>
        <Text {...fixed} style={sentence}>他是</Text>
        <View style={[styles.mark, TARGET]}><Text {...fixed} style={sentence}>{WORD}</Text></View>
        <Text {...fixed} style={sentence}>。</Text>
      </View>
    </Frame>
  );
}

// 从周三开始学：第 1、3、5、8、11、14 天回来（同后端 LEARNING_PHASE_INTERVALS）
const FIRST = 10;
const LEARNED = FIRST + 2;
const REVIEWS = [1, 3, 5, 8, 11, 14].map(day => LEARNED + day);
const WEEKS = [0, 1, 2].map(week => Array.from({ length: 7 }, (_, i) => FIRST + week * 7 + i));

/** 复习：日历上标出这个词回来的日子 */
export function ReviewArt() {
  const { short, narrow } = useScreenClass();
  const size = short ? 28 : 36;
  const circle = { width: size, height: size, borderRadius: size / 2 };
  const columnGap = narrow ? 4 : 8;
  return (
    <Frame gap={short ? 2 : 4}>
      <View style={[styles.row, { gap: columnGap }]}>
        {['M', 'T', 'W', 'T', 'F', 'S', 'S'].map((day, i) => <Text key={i} {...fixed} style={[styles.weekday, short && styles.weekdayShort, { width: size }]}>{day}</Text>)}
      </View>
      {WEEKS.map(days => (
        <View key={days[0]} style={[styles.row, { gap: columnGap }]}>
          {days.map(date => {
            const review = REVIEWS.includes(date);
            return (
              <View key={date} style={[styles.day, circle, date === LEARNED && styles.dayLearned, review && styles.dayReview]}>
                <Text {...fixed} style={[styles.date, short && styles.dateShort, date === LEARNED && styles.dateLearned, review && styles.dateReview]}>{date}</Text>
              </View>
            );
          })}
        </View>
      ))}
    </Frame>
  );
}

const styles = StyleSheet.create({
  frame: { height: 196, borderRadius: radius.panel, backgroundColor: ios.bg, alignItems: 'center', justifyContent: 'center', overflow: 'hidden', paddingHorizontal: 16, marginBottom: 20 },
  frameShort: { height: 140, marginBottom: 14 },
  row: { flexDirection: 'row', alignItems: 'center' },
  word: { borderRadius: radius.tile, backgroundColor: ios.tint, alignItems: 'center', justifyContent: 'center' },
  edge: { position: 'absolute', left: 0, right: 0, top: 10, bottom: -2, backgroundColor: ios.edge },
  option: { paddingHorizontal: 14, justifyContent: 'center', backgroundColor: ios.surface, borderWidth: 1.5, borderColor: ios.edge },
  optionNarrow: { paddingHorizontal: 11 },
  optionText: { fontSize: 14, lineHeight: 18, fontWeight: '500' },
  optionTextShort: { fontSize: 12, lineHeight: 16 },
  phrase: { flexDirection: 'row', gap: 6 },
  tile: { height: 35, paddingHorizontal: 14, borderRadius: 12, backgroundColor: ios.surface, alignItems: 'center', justifyContent: 'center' },
  tileShort: { height: 26, paddingHorizontal: 14, borderRadius: 9, backgroundColor: ios.surface, alignItems: 'center', justifyContent: 'center' },
  tileText: { ...zhFont(500), fontSize: 21, lineHeight: 27 },
  tileTextShort: { fontSize: 15, lineHeight: 20 },
  sentence: { ...zhFont(500), fontSize: 17, lineHeight: 22 },
  sentenceShort: { fontSize: 14, lineHeight: 18 },
  mark: { marginHorizontal: 2, paddingHorizontal: 5, borderRadius: 8 },
  weekday: { fontSize: 12, lineHeight: 20, textAlign: 'center', fontWeight: '500', color: ios.secondary },
  weekdayShort: { lineHeight: 16 },
  day: { alignItems: 'center', justifyContent: 'center' },
  dayLearned: { backgroundColor: ios.tint },
  dayReview: { backgroundColor: ios.surface, borderWidth: 1.5, borderColor: ios.tint },
  date: { fontSize: 15, lineHeight: 20, fontWeight: '500', color: ios.secondary, fontVariant: ['tabular-nums'] },
  dateShort: { fontSize: 13, lineHeight: 17 },
  dateLearned: { color: ios.surface, fontWeight: '600' },
  dateReview: { color: ios.tint, fontWeight: '600' },
});
