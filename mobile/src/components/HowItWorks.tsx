import { useEffect, useRef, useState, type ComponentRef } from 'react';
import { Modal, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { SafeAreaProvider, initialWindowMetrics, useSafeAreaInsets } from 'react-native-safe-area-context';
import Animated, { SlideInDown } from 'react-native-reanimated';
import { ReviewArt, SelfCheckArt, StepsArt } from './HowItWorksArt';
import NavBar, { NavButton, NavIconButton } from './NavBar';
import PrimaryButton from './PrimaryButton';
import Text from './Text';
import { focusReader } from '@/hooks/useReaderFocus';
import { GUTTER, ios, textStyle, tidyText, useScreenClass } from '@/theme';

/** 怎么学，三步对应论文的学习流程（文字同网页的 Onboarding） */
const STEPS: { Art: () => React.JSX.Element; title: string; body: string }[] = [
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

/** 「How it works」打开的说明（同网页 Onboarding）：从底部升起的面板，一页说一步。点外面、安卓返回键、Skip 都是关掉 */
export default function HowItWorks({ open, onClose }: { open: boolean; onClose: () => void }) {
  // 窗口出来了没有：第一次打开慢，出来以前就移读屏焦点的话，系统随后又把它放到最上面的 Skip 上
  const [shown, setShown] = useState(false);
  const close = () => {
    setShown(false);
    onClose();
  };
  return (
    <Modal visible={open} transparent animationType="fade" statusBarTranslucent navigationBarTranslucent onShow={() => setShown(true)} onRequestClose={close}>
      {/* Modal 是另一个窗口，安卓上量不到外面的边距 */}
      <SafeAreaProvider initialMetrics={initialWindowMetrics}>
        <Sheet shown={shown} onClose={close} />
      </SafeAreaProvider>
    </Modal>
  );
}

function Sheet({ shown, onClose }: { shown: boolean; onClose: () => void }) {
  const { width, height, short } = useScreenClass();
  const insets = useSafeAreaInsets();
  const pages = useRef<ComponentRef<typeof ScrollView>>(null);
  const body = useRef<ComponentRef<typeof ScrollView>>(null);
  const titles = useRef<(ComponentRef<typeof View> | null)[]>([]);
  const [index, setIndex] = useState(0);
  const last = index === STEPS.length - 1;
  const page = width - GUTTER * 2;
  // 转到哪一页由 index 定，左右滑也只是改它：连点两下 Next 不会停在两页中间
  useEffect(() => {
    pages.current?.scrollTo({ x: index * width, animated: true });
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
        {/* 系统字号调大时文字多，可以往下滚 */}
        <ScrollView ref={body} style={styles.body} bounces={false}>
          {/* 三页排成一行，高度按最长的一页：翻页时面板不忽高忽低，按钮不动 */}
          <ScrollView
            ref={pages}
            horizontal
            pagingEnabled
            showsHorizontalScrollIndicator={false}
            onMomentumScrollEnd={event => setIndex(Math.round(event.nativeEvent.contentOffset.x / width))}
          >
            {STEPS.map(({ Art, title, body }, i) => (
              <View
                key={title}
                style={styles.page}
                accessibilityElementsHidden={i !== index}
                importantForAccessibility={i === index ? 'auto' : 'no-hide-descendants'}
              >
                <View style={{ width: page }} accessibilityElementsHidden importantForAccessibility="no-hide-descendants"><Art /></View>
                <Text ref={node => { titles.current[i] = node; }} style={[styles.title, { width: page }]} accessibilityRole="header" {...tidyText}>{title}</Text>
                <Text style={[styles.text, { width: page }]} {...tidyText}>{body}</Text>
              </View>
            ))}
          </ScrollView>
        </ScrollView>
        <View style={[styles.dots, short && styles.dotsShort]} accessible accessibilityLabel={`${index + 1} of ${STEPS.length}`}>
          {STEPS.map(({ title }, i) => <View key={title} style={[styles.dot, i === index && styles.dotOn]} />)}
        </View>
        <View style={styles.action}>
          <PrimaryButton title={last ? 'Get started' : 'Next'} onPress={() => (last ? onClose() : setIndex(index + 1))} />
        </View>
      </Animated.View>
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
  dots: { flexDirection: 'row', justifyContent: 'center', gap: 8, marginVertical: 20 },
  dotsShort: { marginVertical: 16 },
  dot: { width: 8, height: 8, borderRadius: 4, backgroundColor: ios.separator },
  dotOn: { width: 24, backgroundColor: ios.label },
  action: { paddingHorizontal: GUTTER },
});
