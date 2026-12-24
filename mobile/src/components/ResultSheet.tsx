import type { ReactNode } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import Animated, { SlideInDown, ZoomIn } from 'react-native-reanimated';
import Icon from './Icon';
import SafeArea from './SafeArea';
import Text from './Text';
import { GUTTER, ios, textStyle, useScreenClass, zhFont } from '@/theme';

/**
 * 答完一题从底部升起的结果面板（同网页 ResultSheet）：代替 Screen 的 footer（传给 sheet）。绿底答对、红底答错，
 * 大勾或大叉和一句话，中间放正确的词或整条搭配（见 ResultLine），最下面是 Continue（和底栏的主按钮在同一处，不用挪手）。
 * 内容多时面板最高占屏幕的六成，自己滚，Continue 一直看得见
 */
export default function ResultSheet({ correct, title, badge, children, action }: {
  correct: boolean;
  title: string;
  /** 标题右边的（连对几题） */
  badge?: ReactNode;
  children?: ReactNode;
  action: ReactNode;
}) {
  const { short, height } = useScreenClass();
  return (
    <Animated.View entering={SlideInDown.duration(260)} style={[styles.sheet, { maxHeight: height * 0.62, backgroundColor: correct ? ios.greenBg : ios.redBg }]}>
      <ScrollView style={styles.scroll} contentContainerStyle={[styles.content, short && styles.contentShort]}>
        <View style={styles.head} accessible accessibilityRole="header" accessibilityLabel={title}>
          <Animated.View entering={ZoomIn.springify().delay(120)}>
            <Icon name={correct ? 'correct' : 'wrong'} size={short ? 32 : 36} maxScale={1.3} color={correct ? ios.green : ios.red} />
          </Animated.View>
          <Text style={[styles.title, short && styles.titleShort]}>{title}</Text>
          {badge}
        </View>
        {children}
      </ScrollView>
      <SafeArea edges={['bottom']} style={styles.action}>{action}</SafeArea>
    </Animated.View>
  );
}

/** 面板里的正确答案：整条搭配（词、句子）单独一行，再是拼音、意思，右边一个喇叭（AudioPlayer variant="onSheet"） */
export function ResultLine({ zh, pinyin, meaning, audio }: { zh: string; pinyin?: string | null; meaning?: string | null; audio?: ReactNode }) {
  return (
    <View style={styles.line}>
      <View style={styles.lineText}>
        <Text style={styles.zh} accessibilityLanguage="zh-CN">{zh}</Text>
        {pinyin ? <Text style={styles.pinyin}>{pinyin}</Text> : null}
        {meaning ? <Text style={textStyle.body}>{meaning}</Text> : null}
      </View>
      {audio}
    </View>
  );
}

const styles = StyleSheet.create({
  sheet: { borderTopLeftRadius: 28, borderTopRightRadius: 28 },
  scroll: { flexGrow: 0, flexShrink: 1 },
  content: { paddingHorizontal: GUTTER, paddingTop: 20, paddingBottom: 16, gap: 12 },
  contentShort: { paddingTop: 16, paddingBottom: 10, gap: 8 },
  head: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  title: { ...textStyle.headline, fontSize: 25, lineHeight: 31, flexShrink: 1 },
  titleShort: { fontSize: 22, lineHeight: 28 },
  line: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  lineText: { flex: 1, minWidth: 0 },
  zh: { ...zhFont(600), fontSize: 26, lineHeight: 33 },
  pinyin: { ...textStyle.lead, letterSpacing: 0, fontWeight: '500', color: ios.pinyin, marginTop: 4 },
  action: { paddingHorizontal: GUTTER, paddingTop: 4, paddingBottom: 8 },
});
