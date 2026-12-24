import { StyleSheet, View } from 'react-native';
import Animated, { ZoomIn } from 'react-native-reanimated';
import Text from './Text';
import { ios, textStyle, useScale, useScreenClass } from '@/theme';

/**
 * 日历上的圆圈：全站表示「哪天学、哪天复习」的同一套记号，图例也用它，颜色不会对不上（同网页 Calendar）。
 * today 实心蓝；studied 浅蓝实底（那天学过）；next 空心蓝圈（要复习，还没到）。做过的是实的、没到的是空的，不看图例也分得开
 */
const dayKey = (d: Date) => `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
const LETTERS = ['M', 'T', 'W', 'T', 'F', 'S', 'S'];
/** 这一天所在那一周的周一 */
const monday = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate() - ((d.getDay() + 6) % 7));

/** 从这一周画起，画几周才看得到这一天。按天数四舍五入：夏令时换钟的那一周差一小时 */
export const weeksTo = (day: Date, today: Date): number => Math.round((monday(day).getTime() - monday(today).getTime()) / 604_800_000) + 1;

/** 图例，放在小标题右边（Section 的 action）。只写图上有的记号；读屏器听日历自己的那句话，不念这个 */
export function CalendarLegend({ studied, next }: { studied: boolean; next: boolean }) {
  const { narrow } = useScreenClass();
  const text = [styles.legendText, narrow && styles.legendNarrow];
  return (
    <View style={[styles.legend, narrow && styles.legendTight]} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      {studied && <View style={styles.legendItem}><View style={[styles.mark, styles.studied]} /><Text style={text} maxFontSizeMultiplier={1.15}>Studied</Text></View>}
      {next && <View style={styles.legendItem}><View style={[styles.mark, styles.next]} /><Text style={text} maxFontSizeMultiplier={1.15}>To review</Text></View>}
    </View>
  );
}

/** weeks=1：首页的这一周；weeks=3：小结、复习页，看得到两个多星期 */
export default function Calendar({ today, next = [], studied = [], weeks = 1, label }: {
  today: Date;
  next?: Date[];
  studied?: Date[];
  weeks?: number;
  /** 给读屏器的一句话，说清图上标了什么；图本身不逐格念 */
  label: string;
}) {
  const { short, narrow } = useScreenClass();
  // 系统字号调大时圆圈跟着大一点；七个一行，最多放得下这么大
  const scale = useScale(1.15);
  const size = Math.round((narrow ? 34 : short && weeks > 1 ? 32 : 40) * scale);
  const start = monday(today);
  const nextKeys = new Set(next.map(dayKey));
  const studiedKeys = new Set(studied.map(dayKey));
  return (
    <View style={[styles.weeks, short && styles.weeksShort]} accessible accessibilityRole="image" accessibilityLabel={label}>
      <View style={styles.week}>
        {LETTERS.map((letter, i) => <Text key={i} style={styles.letter} maxFontSizeMultiplier={1.3}>{letter}</Text>)}
      </View>
      {Array.from({ length: weeks }, (_, week) => (
        <View key={week} style={styles.week}>
          {LETTERS.map((_, i) => {
            const day = new Date(start.getFullYear(), start.getMonth(), start.getDate() + week * 7 + i);
            const key = dayKey(day);
            const isToday = key === dayKey(today);
            const isNext = !isToday && nextKeys.has(key);
            const on = isNext || (!isToday && studiedKeys.has(key));
            const circle = [styles.circle, { width: size, height: size, borderRadius: size / 2 }, isToday && styles.today, isNext ? styles.next : on && styles.studied];
            const date = (
              <Text style={[styles.date, on && styles.dateOn, isToday && styles.dateToday]} maxFontSizeMultiplier={1.15}>{day.getDate()}</Text>
            );
            return (
              <View key={key} style={styles.cell}>
                {/* key：日历数据晚到、这一天变成学过的时重新画。只改底色的话，安卓上圆圈会变成方块 */}
                {isNext ? <Animated.View entering={ZoomIn.springify()} style={circle}>{date}</Animated.View> : <View key={on ? 'on' : 'off'} style={circle}>{date}</View>}
              </View>
            );
          })}
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  legend: { flexDirection: 'row', flexShrink: 0, gap: 16 },
  legendTight: { gap: 12 },
  legendItem: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  legendText: { ...textStyle.note, color: ios.secondary },
  legendNarrow: { ...textStyle.cap },
  mark: { width: 14, height: 14, borderRadius: 7 },
  weeks: { gap: 6 },
  weeksShort: { gap: 4 },
  week: { flexDirection: 'row' },
  letter: { ...textStyle.cap, lineHeight: 20, flex: 1, textAlign: 'center', fontWeight: '500', color: ios.secondary },
  cell: { flex: 1, alignItems: 'center' },
  circle: { alignItems: 'center', justifyContent: 'center' },
  today: { backgroundColor: ios.tint },
  studied: { backgroundColor: ios.tintBg },
  next: { backgroundColor: ios.surface, borderWidth: 1.5, borderColor: ios.tint },
  date: { fontSize: 16, lineHeight: 20, fontWeight: '500', color: ios.secondary, textAlign: 'center' },
  dateOn: { color: ios.tint, fontWeight: '600' },
  dateToday: { color: ios.surface, fontWeight: '600' },
});
