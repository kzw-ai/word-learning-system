import { useEffect, useRef, useState, type ComponentRef } from 'react';
import { Modal, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { SafeAreaProvider, initialWindowMetrics, useSafeAreaInsets } from 'react-native-safe-area-context';
import Animated, { SlideInDown } from 'react-native-reanimated';
import { ReviewArt, SelfCheckArt, StepsArt } from './HowItWorksArt';
import NavBar, { NavButton, NavIconButton } from './NavBar';
import OptionTile from './OptionTile';
import PrimaryButton from './PrimaryButton';
import Text from './Text';
import Tones from './Tones';
import { focusReader } from '@/hooks/useReaderFocus';
import type { DashboardData, Level } from '@/lib/types';
import { GUTTER, ios, textStyle, tidyText, useScreenClass } from '@/theme';

/** 各级有几个词（统计里的 levels） */
type Levels = DashboardData['overallProgress']['levels'];

type Page = { title: string; body: string } & ({ Art: () => React.JSX.Element } | { shows: 'levels' | 'tones' });

const HOW_MUCH: Page = {
  shows: 'levels',
  title: 'How much Chinese do you know?',
  body: 'This sets your first words. You can change it\u00a0any\u00a0time.',
};

/** 按会做什么选，不按词数：多数人不知道自己认识几个词。知道自己是 HSK 几的看下面那行小字 */
const ANSWERS: { level: Level; text: string }[] = [
  { level: 1, text: 'I’m new to Chinese' },
  { level: 2, text: 'I know the basics' },
  { level: 3, text: 'I can have a simple chat' },
  { level: 4, text: 'I can talk about daily life' },
];

const TONES: Page = {
  shows: 'tones',
  title: 'The tone changes the word',
  body: 'This is pinyin: Chinese sounds in letters. The mark is the tone, how your voice moves. Tap each one to hear\u00a0it.',
};

/** 怎么学，三步对应论文的学习流程（文字同网页的 Onboarding） */
const STEPS: Page[] = [
  {
    Art: SelfCheckArt,
    title: 'Start with a quick self\u2011check',
    body: 'Each new word begins with one question: how well do you know it? Your answer decides where you start, so you never redo what you already know.',
  },
  {
    Art: StepsArt,
    title: 'Learn it step by step',
    body: 'Characters\u00a0→ word\u00a0→ phrases\u00a0→ example\u00a0sentences\u00a0→ practice. You see the parts first, then use the whole word.',
  },
  {
    Art: ReviewArt,
    title: 'Come back to review',
    body: 'Each word comes back a few times over the next two weeks, then less often. The Review tab shows what’s\u00a0due.',
  },
];

/** 几页、什么顺序：问题放在最前面，中途 Skip 的人也问到了；零基础的接着多看一页声调。不问的（自己点开的）声调放在最后 */
export const introPages = (asking: boolean, answer: Level | null): Page[] =>
  (!asking ? [...STEPS, TONES] : answer === 1 ? [HOW_MUCH, TONES, ...STEPS] : [HOW_MUCH, ...STEPS]);

/** 第一次来的人先问会多少中文：各级有几个词；一选就交给 onAnswer，不等翻页 */
export interface Ask {
  levels: Levels;
  onAnswer: (level: Level) => void;
}

/**
 * 开头说明（同网页 Onboarding）：从底部升起的面板，一页说一步。第一次来的人自动弹出、先问会多少中文（ask，见 hooks/useIntro）；
 * 从「How it works」打开的不问。点外面、安卓返回键、Skip、Get started 都是关掉。
 * 收起的动画里内容还在（iOS）：ask 收起以后也要照旧传，不然会闪一下别的页
 */
export default function HowItWorks({ open, ask, onClose }: { open: boolean; ask?: Ask; onClose: () => void }) {
  // 窗口出来了没有：第一次打开慢，出来以前就移读屏焦点的话，系统随后又把它放到最上面的 Skip 上
  const [shown, setShown] = useState(false);
  // 收起了才算没出来：关掉时接着问的（见 useIntro），窗口一直在，不会再来一次 onShow
  if (!open && shown) setShown(false);
  return (
    <Modal visible={open} transparent animationType="fade" statusBarTranslucent navigationBarTranslucent onShow={() => setShown(true)} onRequestClose={onClose}>
      {/* Modal 是另一个窗口，安卓上量不到外面的边距 */}
      <SafeAreaProvider initialMetrics={initialWindowMetrics}>
        {/* 自己点开的看完、接着问会多少中文时：换成新的一份，从第一页开始 */}
        <Sheet key={ask ? 'ask' : 'how'} shown={shown} ask={ask} onClose={onClose} />
      </SafeAreaProvider>
    </Modal>
  );
}

function Sheet({ shown, ask, onClose }: { shown: boolean; ask?: Ask; onClose: () => void }) {
  const { width, height, short } = useScreenClass();
  const insets = useSafeAreaInsets();
  const pager = useRef<ComponentRef<typeof ScrollView>>(null);
  const body = useRef<ComponentRef<typeof ScrollView>>(null);
  const titles = useRef<(ComponentRef<typeof View> | null)[]>([]);
  const [index, setIndex] = useState(0);
  const [answer, setAnswer] = useState<Level | null>(null);
  const pages = introPages(ask !== undefined, answer);
  const last = index === pages.length - 1;
  const page = width - GUTTER * 2;
  // 转到哪一页由 index 定，左右滑也只是改它：连点两下 Next 不会停在两页中间。答案会多出、去掉一页，都在第一页后面，那时停在第一页
  useEffect(() => {
    pager.current?.scrollTo({ x: index * width, animated: true });
    // 字号很大时上一页滚下去过：新的一页从头看，它可能没那么长，不回顶就是一片空白
    body.current?.scrollTo({ y: 0, animated: false });
  }, [index, width]);
  useEffect(() => (shown ? focusReader(() => titles.current[index]) : undefined), [shown, index]);
  return (
    <View style={styles.root} accessibilityViewIsModal>
      <Pressable style={styles.outside} onPress={onClose} accessible={false} importantForAccessibility="no" />
      <Animated.View entering={SlideInDown.duration(260)} style={[styles.sheet, { maxHeight: height - insets.top - 12, paddingBottom: insets.bottom + 8 }]}>
        <NavBar
          // 第一页没有上一页；右边的 Skip 不动
          left={index > 0 ? <NavIconButton kind="back" label="Back" onPress={() => setIndex(index - 1)} /> : null}
          right={<NavButton label="Skip" onPress={onClose} />}
        />
        {/* 矮屏、系统字号调大时一屏放不下，可以往下滚；下面的按钮一直看得见 */}
        <ScrollView ref={body} style={styles.body} bounces={false}>
          {/* 几页排成一行，高度按最长的一页：翻页时面板不忽高忽低，按钮不动 */}
          <ScrollView
            ref={pager}
            horizontal
            pagingEnabled
            showsHorizontalScrollIndicator={false}
            onMomentumScrollEnd={event => setIndex(Math.min(Math.round(event.nativeEvent.contentOffset.x / width), pages.length - 1))}
          >
            {pages.map((item, i) => (
              <View
                key={item.title}
                style={[styles.page, { width }]}
                accessibilityElementsHidden={i !== index}
                importantForAccessibility={i === index ? 'auto' : 'no-hide-descendants'}
              >
                {'Art' in item && <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants"><item.Art /></View>}
                <Text ref={node => { titles.current[i] = node; }} style={[styles.title, { width: page }]} accessibilityRole="header" {...tidyText}>{item.title}</Text>
                <Text style={[styles.text, { width: page }]} {...tidyText}>{item.body}</Text>
                {'shows' in item && (
                  <View style={[styles.shows, short && styles.showsShort]}>
                    {item.shows === 'tones' ? <Tones /> : (
                      <Answers label={item.title} levels={ask?.levels} answer={answer} onAnswer={level => { setAnswer(level); ask?.onAnswer(level); }} />
                    )}
                  </View>
                )}
              </View>
            ))}
          </ScrollView>
        </ScrollView>
        <View style={[styles.dots, short && styles.dotsShort]} accessible accessibilityLabel={`${index + 1} of ${pages.length}`}>
          {pages.map(({ title }, i) => <View key={title} style={[styles.dot, i === index && styles.dotOn]} />)}
        </View>
        <View style={styles.action}>
          <PrimaryButton
            title={last ? 'Get started' : 'Next'}
            // 没答的不能点 Next；直接滑过去、Skip 的按一级（见 lib/startLevel）
            disabled={ask !== undefined && index === 0 && answer === null}
            onPress={() => (last ? onClose() : setIndex(index + 1))}
          />
        </View>
      </Animated.View>
    </View>
  );
}

/** 会多少中文：四个长条，上面是会做什么，下面小字是 HSK 几、有几个词 */
function Answers({ label, levels, answer, onAnswer }: { label: string; levels: Levels; answer: Level | null; onAnswer: (level: Level) => void }) {
  const { short } = useScreenClass();
  return (
    <View style={[styles.answers, short && styles.answersShort]} accessibilityRole="radiogroup" accessibilityLabel={label}>
      {ANSWERS.map(({ level, text }) => {
        const words = levels?.[String(level)]?.words;
        return (
          <OptionTile
            key={level}
            long
            state={answer === level ? 'picked' : 'idle'}
            onPress={() => onAnswer(level)}
            accessibilityLabel={`${text}, HSK ${level}${words ? `, ${words} words` : ''}`}
            faceStyle={styles.answer}
            textStyle={styles.answerText}
            trailing={<Text style={styles.answerNote}>{`HSK\u00a0${level}${words ? ` · ${words}\u00a0words` : ''}`}</Text>}
          >
            {text}
          </OptionTile>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, justifyContent: 'flex-end', backgroundColor: ios.scrim },
  outside: { ...StyleSheet.absoluteFill },
  sheet: { backgroundColor: ios.surface, borderTopLeftRadius: 28, borderTopRightRadius: 28, paddingTop: 8 },
  body: { flexGrow: 0, flexShrink: 1, marginTop: 4 },
  page: { paddingHorizontal: GUTTER },
  title: textStyle.headline,
  text: { ...textStyle.body, color: ios.secondary, marginTop: 6 },
  shows: { marginTop: 16 },
  showsShort: { marginTop: 12 },
  // 厚底边画在外面：最下面一条要给它留位置，不然被滚动区切掉
  answers: { gap: 12, paddingBottom: 4 },
  answersShort: { gap: 10 },
  answer: { flexDirection: 'column', alignItems: 'stretch', justifyContent: 'center', gap: 0, paddingRight: 16, paddingVertical: 8 },
  answerText: { flex: 0 },
  answerNote: { ...textStyle.note, color: ios.secondary },
  dots: { flexDirection: 'row', justifyContent: 'center', gap: 8, marginVertical: 20 },
  dotsShort: { marginVertical: 16 },
  dot: { width: 8, height: 8, borderRadius: 4, backgroundColor: ios.separator },
  dotOn: { width: 24, backgroundColor: ios.label },
  action: { paddingHorizontal: GUTTER },
});
