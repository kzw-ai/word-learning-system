import { StyleSheet, Text, View } from 'react-native';
import { glue } from '@/lib/zhText';
import { hanzi, ios } from '@/theme';

/**
 * 「How it works」三步的小图（同网页 OnboardingArt，改动两边一起改）：用学习页真实的样子画（自评选项、字到句、复习日历），
 * 一眼看出接下来会碰到什么。只是配图：读屏器念旁边的标题和说明，字也不跟系统字号变大
 */
const fixed = { allowFontScaling: false } as const;

function Option({ selected = false, children }: { selected?: boolean; children: string }) {
  return (
    <View style={[styles.option, selected && styles.optionOn]}>
      <View style={[styles.radio, selected && styles.radioOn]} />
      <Text {...fixed} style={[styles.optionText, selected && styles.optionTextOn]}>{children}</Text>
    </View>
  );
}

/** 自评：左边是词，右边选熟悉程度 */
export const SelfCheckArt = () => (
  <View style={[styles.frame, styles.selfCheck]}>
    <View style={styles.word}><Text {...fixed} style={styles.wordText}>发生</Text></View>
    <View style={styles.options}>
      <Option>Never seen it</Option>
      <Option selected>I’ve seen it before</Option>
      <Option>I can use it</Option>
    </View>
  </View>
);

const Tile = ({ kai = false, children }: { kai?: boolean; children: React.ReactNode }) => (
  <View style={styles.tile}><Text {...fixed} style={kai ? styles.kai : styles.phrase}>{children}</Text></View>
);
const Mark = () => <Text style={styles.mark}>{glue('发生')}</Text>;

/** 学一个词：字 → 词 → 搭配 → 句子，一行比一行长 */
export const StepsArt = () => (
  <View style={[styles.frame, styles.steps]}>
    <View style={styles.characters}>
      <Tile kai>发</Tile>
      <Tile kai>生</Tile>
    </View>
    <Tile kai>发生</Tile>
    <Tile><Mark />变化</Tile>
    <Tile>这里<Mark />了很大的变化。</Tile>
  </View>
);

// 从周三开始学：第 1、3、5、8、11、14 天回来（同后端 LEARNING_PHASE_INTERVALS）
const FIRST = 10;
const LEARNED = FIRST + 2;
const REVIEWS = [1, 3, 5, 8, 11, 14].map(day => LEARNED + day);
const WEEKS = [0, 1, 2].map(week => Array.from({ length: 7 }, (_, i) => FIRST + week * 7 + i));

/** 复习：日历上标出这个词回来的日子 */
export const ReviewArt = () => (
  <View style={styles.frame}>
    <View style={styles.week}>
      {['M', 'T', 'W', 'T', 'F', 'S', 'S'].map((day, i) => <Text key={i} {...fixed} style={styles.weekday}>{day}</Text>)}
    </View>
    {WEEKS.map(days => (
      <View key={days[0]} style={styles.week}>
        {days.map(date => {
          const review = REVIEWS.includes(date);
          return (
            <View key={date} style={[styles.day, date === LEARNED && styles.dayLearned, review && styles.dayReview]}>
              <Text {...fixed} style={[styles.date, date === LEARNED && styles.dateLearned, review && styles.dateReview]}>{date}</Text>
            </View>
          );
        })}
      </View>
    ))}
  </View>
);

const styles = StyleSheet.create({
  frame: { height: 168, borderRadius: 16, backgroundColor: ios.surface, alignItems: 'center', justifyContent: 'center', overflow: 'hidden' },
  selfCheck: { flexDirection: 'row', gap: 12 },
  word: { width: 88, height: 88, borderRadius: 16, backgroundColor: ios.groupedBg, alignItems: 'center', justifyContent: 'center' },
  wordText: { fontSize: 36, color: ios.label, ...hanzi },
  options: { gap: 6 },
  option: { height: 34, paddingHorizontal: 10, borderRadius: 10, flexDirection: 'row', alignItems: 'center', gap: 8, backgroundColor: ios.groupedBg, borderWidth: 1.5, borderColor: ios.groupedBg },
  optionOn: { backgroundColor: ios.tintBg, borderColor: ios.tint },
  optionText: { fontSize: 13, fontWeight: '500', color: ios.secondaryLabel },
  optionTextOn: { color: ios.tint },
  radio: { width: 14, height: 14, borderRadius: 7, borderWidth: 1.5, borderColor: ios.tertiaryLabel },
  radioOn: { borderWidth: 4.5, borderColor: ios.tint, backgroundColor: ios.surface },
  steps: { gap: 6 },
  characters: { flexDirection: 'row', gap: 6 },
  tile: { height: 32, paddingHorizontal: 14, borderRadius: 10, backgroundColor: ios.groupedBg, alignItems: 'center', justifyContent: 'center' },
  kai: { fontSize: 20, color: ios.label, ...hanzi },
  phrase: { fontSize: 17, color: ios.label },
  mark: { backgroundColor: '#dcdce3' },
  week: { flexDirection: 'row', gap: 8, marginBottom: 3 },
  weekday: { width: 33, textAlign: 'center', fontSize: 12, fontWeight: '500', color: ios.secondaryLabel },
  day: { width: 33, height: 33, borderRadius: 17, alignItems: 'center', justifyContent: 'center' },
  dayLearned: { backgroundColor: ios.tint },
  dayReview: { backgroundColor: ios.tintBg, borderWidth: 1.5, borderColor: ios.tint },
  date: { fontSize: 15, fontWeight: '500', color: ios.secondaryLabel, fontVariant: ['tabular-nums'] },
  dateLearned: { color: '#fff', fontWeight: '600' },
  dateReview: { color: ios.tint, fontWeight: '600' },
});
