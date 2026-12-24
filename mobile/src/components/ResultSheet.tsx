import type { ComponentRef, ReactNode, Ref } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import Animated, { SlideInDown, ZoomIn } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Icon from './Icon';
import Text from './Text';
import { Gloss } from './exercise/Gloss';
import { keepWords } from '@/lib/zhText';
import { GUTTER, ios, textStyle, tidyText, useScreenClass, zhFont } from '@/theme';

/**
 * 答完一题从底部升起的结果面板（同网页 ResultSheet）：代替 Screen 的 footer（传给 sheet）。绿底答对、红底答错，
 * 大勾或大叉和一句话，中间放正确的词或整条搭配（见 ResultLine），最下面是 Continue（和底栏的主按钮在同一处，不用挪手）。
 * 内容多时面板最高占屏幕的六成，自己滚，Continue 一直看得见
 */
export default function ResultSheet({ correct, title, badge, children, action, ref }: {
  correct: boolean;
  title: string;
  /** 标题右边的（连对几题） */
  badge?: ReactNode;
  children?: ReactNode;
  action: ReactNode;
  /** 整块面板（量它有多高，见 AnswerSheet） */
  ref?: Ref<ComponentRef<typeof View>>;
}) {
  const { short, height } = useScreenClass();
  // 不用 SafeArea：iOS 原生的那个晚一拍才把底部横条的高度加上，升起来时量到的面板会矮一截（见 AnswerSheet）
  const { bottom } = useSafeAreaInsets();
  return (
    <Animated.View ref={ref} entering={SlideInDown.duration(260)} style={[styles.sheet, { maxHeight: height * 0.62, backgroundColor: correct ? ios.greenBg : ios.redBg }]}>
      <ScrollView style={styles.scroll} contentContainerStyle={[styles.content, short && styles.contentShort]}>
        <View style={styles.head}>
          <View style={[styles.head, styles.verdict]} accessible accessibilityRole="header" accessibilityLabel={title}>
            <Animated.View entering={ZoomIn.springify().delay(120)}>
              <Icon name={correct ? 'correct' : 'wrong'} size={short ? 32 : 36} maxScale={1.3} color={correct ? ios.green : ios.red} />
            </Animated.View>
            <Text style={[styles.title, short && styles.titleShort]}>{title}</Text>
          </View>
          {badge}
        </View>
        {children}
      </ScrollView>
      <View style={[styles.action, { paddingBottom: 8 + bottom }]}>{action}</View>
    </Animated.View>
  );
}

/**
 * 面板里的正确答案：整条搭配（词、句子）单独一行，再是拼音、意思，右边一个喇叭（AudioPlayer variant="onSheet"）。
 * 整句比一条搭配长得多，字小一号。segmented：例句的拼音素材（带分词），折行时不拆开词。
 * meaningLines：意思最多几行（见 Gloss），整句的翻译不限
 */
export function ResultLine({ zh, segmented, pinyin, meaning, meaningLines, audio }: { zh: string; segmented?: string; pinyin?: string | null; meaning?: string | null; meaningLines?: number; audio?: ReactNode }) {
  const { short } = useScreenClass();
  return (
    <View style={styles.line}>
      <View style={styles.lineText}>
        <Text style={[styles.zh, Array.from(zh).length > 10 ? styles.zhLong : short && styles.zhShort]} accessibilityLanguage="zh-CN" accessibilityLabel={zh}>{keepWords(zh, segmented)}</Text>
        {pinyin ? <Text style={styles.pinyin} {...tidyText}>{pinyin}</Text> : null}
        {meaning ? (meaningLines ? <Gloss text={meaning} lines={meaningLines} style={styles.meaning} /> : <Text style={styles.meaning} {...tidyText}>{meaning}</Text>) : null}
      </View>
      {audio}
    </View>
  );
}

const styles = StyleSheet.create({
  sheet: { borderTopLeftRadius: 28, borderTopRightRadius: 28 },
  scroll: { flexGrow: 0, flexShrink: 1 },
  content: { paddingHorizontal: GUTTER, paddingTop: 20, paddingBottom: 16, gap: 12 },
  contentShort: { paddingTop: 16, paddingBottom: 8, gap: 8 },
  head: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  verdict: { flex: 1, minWidth: 0 },
  title: { ...textStyle.headline, fontSize: 25, lineHeight: 31, flexShrink: 1 },
  titleShort: { fontSize: 22, lineHeight: 28 },
  line: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  lineText: { flex: 1, minWidth: 0 },
  zh: { ...zhFont(600), fontSize: 26, lineHeight: 33 },
  zhShort: { fontSize: 24, lineHeight: 30 },
  zhLong: { fontSize: 20, lineHeight: 28 },
  pinyin: { ...textStyle.lead, lineHeight: 26, letterSpacing: 0, fontWeight: '500', color: ios.pinyin, marginTop: 2 },
  meaning: { ...textStyle.body, lineHeight: 24 },
  action: { paddingHorizontal: GUTTER, paddingTop: 4 },
});
