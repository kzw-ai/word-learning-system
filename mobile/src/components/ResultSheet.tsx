import type { ComponentRef, ReactNode, Ref } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import Animated, { SlideInDown, ZoomIn } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Icon from './Icon';
import Text from './Text';
import { Gloss } from './exercise/Gloss';
import { useReaderFocus } from '@/hooks/useReaderFocus';
import { resultText } from '@/lib/announce';
import { glue, keepWords } from '@/lib/zhText';
import { GUTTER, ios, textStyle, tidyText, useBigText, useScreenClass, zhFont } from '@/theme';

/**
 * 答完一题从底部升起的结果面板（同网页 ResultSheet）：代替 Screen 的 footer（传给 sheet）。绿底答对、红底答错，
 * 大勾或大叉和一句话，中间放正确的词或整条搭配（见 ResultLine），最下面是 Continue（和底栏的主按钮在同一处，不用挪手）。
 * 内容多时面板最高占屏幕的六成，自己滚，Continue 一直看得见
 */
export default function ResultSheet({ correct, title, answer, badge, children, action, ref }: {
  correct: boolean;
  title: string;
  /** 正确答案：答错时读屏器在标题这里连它一起念 */
  answer: string;
  /** 标题右边的（连对几题） */
  badge?: ReactNode;
  children?: ReactNode;
  action: ReactNode;
  /** 整块面板（量它有多高，见 AnswerSheet） */
  ref?: Ref<ComponentRef<typeof View>>;
}) {
  const { short, height } = useScreenClass();
  const big = useBigText();
  // 升起来就把读屏焦点放到标题上，标题念的就是对错和答案。另外念一遍（announce）的话，焦点一动，后半句就被打断；
  // 不移的话，底栏的按钮撤掉以后系统自己找地方落，安卓上落在左上角的关闭，再点两下就退出了练习
  const verdict = useReaderFocus('result');
  const spoken = resultText(correct, answer);
  // 不用 SafeArea：iOS 原生的那个晚一拍才把底部横条的高度加上，升起来时量到的面板会矮一截（见 AnswerSheet）
  const { bottom } = useSafeAreaInsets();
  return (
    <Animated.View ref={ref} entering={SlideInDown.duration(260)} style={[styles.sheet, { maxHeight: height * 0.62, backgroundColor: correct ? ios.greenBg : ios.redBg }]}>
      <ScrollView style={styles.scroll} contentContainerStyle={[styles.content, short && styles.contentShort]}>
        {/* 系统字号调得很大时「9 in a row」换到下一行，不把标题挤断 */}
        <View style={[styles.head, big && styles.headBig]}>
          <View ref={verdict} style={[styles.head, big ? styles.verdictBig : styles.verdict]} accessible accessibilityRole="header" accessibilityLabel={correct && title !== 'Correct' ? `${spoken} ${title}` : spoken}>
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
 * 整句比一条搭配长得多，字小一号。segmented：例句的拼音素材（带分词），折行时不拆开词；pieces：折行时不拆开的几块（连词成句的词块）。
 * meaningLines：意思最多几行（见 Gloss），整句的翻译不限
 */
export function ResultLine({ zh, segmented, pieces, pinyin, meaning, meaningLines, audio }: { zh: string; segmented?: string; pieces?: string[]; pinyin?: string | null; meaning?: string | null; meaningLines?: number; audio?: ReactNode }) {
  const { short } = useScreenClass();
  return (
    <View style={styles.line}>
      <View style={styles.lineText}>
        <Text style={[styles.zh, Array.from(zh).length > 10 ? styles.zhLong : short && styles.zhShort]} accessibilityLanguage="zh-CN" accessibilityLabel={zh}>{pieces ? pieces.map(glue).join('') : keepWords(zh, segmented)}</Text>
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
  headBig: { flexWrap: 'wrap', justifyContent: 'space-between', rowGap: 4 },
  verdict: { flex: 1, minWidth: 0 },
  // 不写 flexGrow：又伸又缩的只有它一个时，排版从 0 宽算起，永远不换行
  verdictBig: { flexShrink: 1 },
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
