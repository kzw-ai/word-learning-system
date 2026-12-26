// 源文件：pages/confusable-words.tsx（网页版）。讲解部分的各块在 components/Contrast.tsx
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type ComponentRef, type ReactNode, type Ref } from 'react';
import { AccessibilityInfo, Alert, Animated, Pressable, StyleSheet, useAnimatedValue, View, type ScrollView } from 'react-native';
import Reanimated, { useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import * as Crypto from 'expo-crypto';
import { authenticatedFetch } from '@/lib/authClient';
import { getActiveAuthUserId, getAuthEpoch, isAuthTransitioning } from '@/lib/authHeaders';
import { hapticError, hapticSuccess } from '@/lib/haptics';
import { spokenOption } from '@/lib/spokenOption';
import type { ConfusablePair, ConfusableWord, ContrastQuestion } from '@/lib/types';
import { useLearningSession } from '@/context/LearningSessionContext';
import { useLearningContext } from '@/context/LearningContext';
import { focusReader } from '@/hooks/useReaderFocus';
import { useTapSettle } from '@/hooks/useTapSettle';
import { useTimeTracking } from '@/hooks/useTimeTracking';
import { Explained, ExampleSentences, Mistakes, PairWords, PhraseTable, PlayWord, Points, Rule, WordPanels } from '@/components/Contrast';
import Icon from '@/components/Icon';
import { LoadError, Loading } from '@/components/LoadState';
import MessageCard from '@/components/MessageCard';
import NavBar, { NavButton, NavIconButton, NavNote } from '@/components/NavBar';
import OptionTile from '@/components/OptionTile';
import PageButton from '@/components/PageButton';
import PageTitle from '@/components/PageTitle';
import { withZh } from '@/components/Zh';
import Panel, { Section } from '@/components/Panel';
import { RIGHT } from '@/components/PhraseTiles';
import PrimaryButton from '@/components/PrimaryButton';
import ResultSheet from '@/components/ResultSheet';
import RubySentence from '@/components/RubySentence';
import SafeArea from '@/components/SafeArea';
import Screen from '@/components/Screen';
import Text from '@/components/Text';
import ZhFlow, { flowPieces, type ZhPiece } from '@/components/ZhFlow';
import { activeNow } from '@/lib/activeClock';
import { announce, resultText } from '@/lib/announce';
import { splitReason, stemRuby } from '@/lib/contrastLayout';
import { screenReaderOn } from '@/lib/screenReader';
import { parseExamples, splitDifference } from '@/lib/contrastText';
import { answeredScroll, BLANK as SLOT, blankEms, joinStem, optionSize, type Span } from '@/lib/contrastView';
import { curly } from '@/lib/definition';
import { GUTTER, ios, pinyinStyle, proseText, spacing, textStyle, useScale, useScreenClass, useTextScale, warm, zhFont } from '@/theme';
import { addBackListener } from '@/lib/expiredPrompt';

// 辨析页的英文讲解比学习页长，两次操作之间最多算 180 秒有效时长
const CONTRAST_IDLE_CAP_SECONDS = 180;

// locked：两个词还没分别学到位（直接打开了辨析页），后端判了对错但不记这次作答（同网页）
type SaveState = 'saving' | 'saved' | 'failed' | 'stale' | 'locked';

// 每次作答一个编号，重试沿用同一个，后端据此去重
const newAttemptId = () => Crypto.randomUUID();

/** 离内容顶端多远：a 在 b 里面 */
const topIn = (inside: ComponentRef<typeof View> | null, content: ComponentRef<typeof View> | null): Span | null => {
  if (!inside || !content) return null;
  const box = inside.getBoundingClientRect();
  const top = box.top - content.getBoundingClientRect().top;
  return { top, bottom: top + box.height };
};

/** 这道题没存上（或题目改过）的说明，右边一个按钮就能处理。onSheet：放在结果面板（浅绿、浅红底）里，按钮用白底 */
function QuizNotice({ text, action, onAction, onSheet = false }: { text: string; action: string; onAction: () => void; onSheet?: boolean }) {
  return (
    <View style={styles.notice}>
      <Text style={[textStyle.note, styles.flex]} accessibilityRole="alert">{text}</Text>
      <Pressable style={({ pressed }) => [styles.noticeButton, onSheet && styles.noticeOnSheet, pressed && styles.noticePressed]} onPress={onAction} accessibilityRole="button">
        <Text style={styles.noticeText}>{action}</Text>
      </Pressable>
    </View>
  );
}

const BLANK = /\s*\(\s*\)\s*/;
const HANZI = /[\u3400-\u9fff]/;

/**
 * 小测的题干。选哪个词要看空位前后是什么（「更 ( ) 你」），所以空位和前后紧挨着的字、后面的标点不拆到两行；
 * 空位和填上的词一样宽：答完句子不重新折行，也不会从空位的宽窄看出是几个字
 */
function QuizStem({ text, answer, letters, ref }: { text: string; answer: string | null; /** 两个词里长的那个有几个字 */ letters: number; ref?: Ref<ComponentRef<typeof View>> }) {
  const { width, short } = useScreenClass();
  const base = short ? 22 : 24;
  const room = width - GUTTER * 4;
  const wanted = base * useTextScale(base);
  const [before, after = null] = text.split(BLANK);
  // 空位和前后紧挨着的字最多几个字宽（前两个、后一个、一个标点）：不折行，一行要放得下，不然后面的字跑到屏幕外
  const size = after === null ? wanted : Math.min(wanted, room / (letters + 0.84 + 4));
  const box = { width: size * (letters + 0.6), marginHorizontal: size * 0.12, borderRadius: 8 };
  const groups = flowPieces(before);
  if (after !== null) {
    const rest = flowPieces(after);
    const blank: ZhPiece = answer
      ? { text: answer, look: [box, RIGHT, styles.filled], extra: size * (letters + 0.84 - Array.from(answer).length) }
      : { text: '', look: [box, styles.blank, { height: size * 1.2 }], extra: size * (letters + 0.84) };
    // 前面连两个字（多数词是两个字，App 里没有分词）
    const left: ZhPiece[] = [];
    for (let n = 0; n < 2 && HANZI.test(groups[groups.length - 1]?.at(-1)?.text ?? ''); n += 1) left.unshift(...(groups.pop() ?? []));
    // 紧跟着的是标点：标点和空位连着，后面的字照常折行
    const right = rest.shift() ?? [];
    groups.push([...left, blank, ...right], ...rest);
  }
  return <ZhFlow ref={ref} groups={groups} size={size} lineHeight={Math.round(size * 1.6)} room={room} label={after === null ? before : `${before}${answer ?? ' blank '}${after}`} />;
}

/**
 * 一、二级的题干：每个词上面标着拼音，空位的答完才标（同网页 RubyStem）。空位的宽窄由藏在里面的两个词撑开，按宽的那个定：
 * 答完句子不重新折行，也不会从空位看出是哪个词。没有拼音的（三、四级）照旧是 children
 */
function RubyStem({ question, words, answer, children, ref }: { question: ContrastQuestion; words: ConfusableWord[]; answer: string | null; children: ReactNode; ref?: Ref<ComponentRef<typeof View>> }) {
  const { width, short, narrow } = useScreenClass();
  // 矮屏上比练习页再小一点：题目、选项和结果面板要在一屏里
  const [size, pinyinSize] = short ? [21, 15] : narrow ? [23, 15] : [25, 16];
  const [font, small] = [size * useTextScale(size), pinyinSize * useTextScale(pinyinSize)];
  const room = width - GUTTER * 4;
  const filled = stemRuby(question.stem, question.correct_answer, question.reading, true);
  if (!filled) return <>{children}</>;
  const blank = blankEms(words, small / font);
  const joined = joinStem(filled.words, question.correct_answer, { font, small, room, blank });
  const label = `${filled.before}${answer ?? ' blank '}${filled.after}`;
  // 藏在空位里的两个词和它们的拼音，只撑宽度
  const sizers = (at: number) => words.map(word => (
    <View key={word.id} style={styles.sizer}>
      <Text style={[styles.slotText, { fontSize: at, paddingHorizontal: at * SLOT.pad }]} allowFontScaling={false}>{word.hanzi}</Text>
      <Text style={[styles.slotText, { fontSize: small }]} allowFontScaling={false}>{word.pinyin}</Text>
    </View>
  ));
  return (
    // 读屏器念整句，下一题的焦点落在这里
    <View ref={ref} accessible accessibilityLabel={label} accessibilityLanguage="zh-CN">
      <View importantForAccessibility="no-hide-descendants">
        <RubySentence
          words={answer ? joined : joined.map(word => (word.target ? { ...word, pinyin: '' } : word))}
          sentence={label}
          size={size}
          pinyinSize={pinyinSize}
          room={room}
          gap={short ? 6 : 10}
          targetEms={blank - Array.from(question.correct_answer).length}
          target={(_, at) => (
            <View style={{ minWidth: at * SLOT.min, marginHorizontal: at * SLOT.side }}>
              {/* 两种框各有 key，换的时候重建：安卓上同一个框从虚线改成实线，画出来还是虚线 */}
              {answer ? (
                <View key="answer" style={[styles.slot, RIGHT, { height: at * 1.3 }]}>
                  {/* 行高不小于黑体自己的 1.4，再小的话 iOS 上字会往下沉（同 Stem） */}
                  <Text style={[styles.slotText, { fontSize: at, lineHeight: at * 1.5, marginVertical: at * -0.25 }]} allowFontScaling={false}>{answer}</Text>
                </View>
              ) : <View key="blank" style={[styles.slot, styles.blank, { height: at * 1.3 }]} />}
              {sizers(at)}
            </View>
          )}
        />
      </View>
    </View>
  );
}

/** 刚答的那道题的结果：放进底部升起来的面板里 */
interface QuizResult {
  index: number;
  right: boolean;
  answer: string;
  /** 标题右边的喇叭 */
  badge?: ReactNode;
  /** 正确的词、说明、没存上时怎么办、都答完以后的总数 */
  body: ReactNode;
}

interface QuizHandle {
  /** 去下一道没答的：返回它在内容里的位置，和读屏焦点放在哪 */
  next: () => { y: number; node: ComponentRef<typeof View> | null } | null;
  /** 第 index 道和它的选项的位置；下一道没答的那道的选项在哪 */
  question: (index: number) => { question: Span; options: Span | null } | null;
  options: () => Span | null;
}

/**
 * 辨析题：每题选一次，选完即把题号和所选答案交给后端判分记录（不计入论文表 4.2 的复习次数）。
 * 刚答的那道，结果从屏幕底部升起来（同练习页），去下一道以后收进题目下面
 */
function ContrastQuiz({ ref, pair, content, hasSheet, shown, onShow, onResult, onReload, onUnsavedChange, onAnswered }: {
  ref: Ref<QuizHandle>;
  pair: ConfusablePair;
  /** 滚动内容最外面那层：题目的位置都相对它量 */
  content: React.RefObject<ComponentRef<typeof View> | null>;
  /** 结果从底部升起来；不升的写在题目下面 */
  hasSheet: boolean;
  /** 哪一道题的结果显示在底部的面板里；没有就是空，结果写在题目下面 */
  shown: number | null;
  /** 刚答了一道 */
  onShow: (index: number | null) => void;
  /** 面板里显示什么。shown 是空时不用 */
  onResult: (result: QuizResult | null) => void;
  onReload: () => void;
  /** 有作答正在保存或没存上时为 true：外层离开前据此弹确认（同练习页） */
  onUnsavedChange: (unsaved: boolean) => void;
  /** 答了几道：没答完时外层的主按钮先带到下一道 */
  onAnswered: (count: number) => void;
}) {
  const questions: ContrastQuestion[] = pair.questions ?? [];
  // 这组题属于哪个身份（外层按身份给了 key，身份一换就重建）
  const { userId: ownerUserId } = useLearningContext();
  const [picked, setPicked] = useState<Record<number, string>>({});
  const [saved, setSaved] = useState<Record<number, SaveState>>({});
  // 后端判分结果（对错与正确答案），以它为准；没返回之前先按本地答案显示
  const [judged, setJudged] = useState<Record<number, { ok: boolean; answer: string }>>({});
  // 用时只算 App 在前台的时间（见 activeClock）
  const shownAt = useRef(activeNow());
  const elapsed = useRef<Record<number, number>>({});
  const attempts = useRef<Record<number, string>>({});
  // 各题保存状态的同步副本：改状态时当场告诉外层有没有没存上的（等渲染后再告诉的话，刚选完马上离开会漏掉确认）
  const savedRef = useRef<Record<number, SaveState>>({});
  const mountedRef = useRef(true);
  const { short, width } = useScreenClass();
  const fontScale = useScale();

  const setSaveState = (index: number, state: SaveState) => {
    // 这组题已经卸载（换了一对、离开了）：迟到的保存结果不再报给外层，免得外层以为现在这对有没存上的
    if (!mountedRef.current) return;
    savedRef.current = { ...savedRef.current, [index]: state };
    onUnsavedChange(Object.values(savedRef.current).some(s => s === 'saving' || s === 'failed'));
    setSaved(prev => ({ ...prev, [index]: state }));
  };

  useEffect(() => {
    setPicked({});
    setSaved({});
    setJudged({});
    savedRef.current = {};
    onUnsavedChange(false);
    elapsed.current = {};
    attempts.current = {};
    shownAt.current = activeNow();
  }, [pair.id, onUnsavedChange]);

  // 这组题卸载（换一对、换身份、离开）时不再算没存上
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      onUnsavedChange(false);
      onAnswered(0);
      onShow(null);
      onResult(null);
    };
  }, [onUnsavedChange, onAnswered, onShow, onResult]);
  const answeredCount = Object.keys(picked).length;
  useEffect(() => onAnswered(answeredCount), [answeredCount, onAnswered]);

  const section = useRef<ComponentRef<typeof View>>(null);
  const rows = useRef<Record<number, ComponentRef<typeof View> | null>>({});
  const optionRows = useRef<Record<number, ComponentRef<typeof View> | null>>({});
  const stems = useRef<Record<number, ComponentRef<typeof View> | null>>({});
  // 主按钮带到这一题：本来就在屏幕里时页面不会动，选项闪一下，看得出是在这里作答，不像按钮没反应
  const flash = useAnimatedValue(1);
  const [flashing, setFlashing] = useState(-1);
  const upcoming = questions.findIndex((_, index) => !picked[index]);
  useImperativeHandle(ref, () => ({
    next: () => {
      if (upcoming < 0) return null;
      void AccessibilityInfo.isReduceMotionEnabled().catch(() => false).then(reduce => {
        if (reduce || !mountedRef.current) return;
        setFlashing(upcoming);
        Animated.sequence([
          Animated.timing(flash, { toValue: 0.3, duration: 220, delay: 150, useNativeDriver: true }),
          Animated.timing(flash, { toValue: 1, duration: 220, useNativeDriver: true }),
        ]).start();
      });
      // 第一道连同上面的「Quick check」小标题一起露出来
      const at = topIn(upcoming === 0 ? section.current : rows.current[upcoming], content.current);
      return at && { y: at.top, node: stems.current[upcoming] };
    },
    question: index => {
      const question = topIn(rows.current[index], content.current);
      return question && { question, options: topIn(optionRows.current[index], content.current) };
    },
    options: () => (upcoming < 0 ? null : topIn(optionRows.current[upcoming], content.current)),
  }), [upcoming, content, flash]);

  const save = async (index: number, option: string) => {
    setSaveState(index, 'saving');
    try {
      // 只以这组题的主人身份发：退出、登录失效清理的那一小段里，凭证已删、新身份还没生效，
      // 这时请求头会退成访客，账号的作答就写进了访客名下。身份不对或正在切换就不发，
      // 发之前认证代次一变也不发（authenticatedFetch 会再核一次）
      if (isAuthTransitioning() || getActiveAuthUserId() !== ownerUserId) {
        setSaveState(index, 'failed');
        return;
      }
      const resp = await authenticatedFetch('/api/confusable/exercise/record', {
        method: 'POST',
        expectedAuthEpoch: getAuthEpoch(),
        body: JSON.stringify({
          pair_id: pair.id,
          question_index: index,
          question_version: questions[index].version,
          user_answer: option,
          response_time: elapsed.current[index],
          attempt_id: attempts.current[index],
        }),
      });
      const result = await resp.json().catch(() => null);
      if (resp.status === 409) {
        setSaveState(index, 'stale');
        // 题目改过，这次的对错不算数：收起结果，说明写在题目下面
        if (mountedRef.current) onShow(null);
        return;
      }
      const locked = resp.status === 403 && result?.code === 'CONTRAST_LOCKED';
      const ok = resp.ok && result?.success;
      setSaveState(index, locked ? 'locked' : ok ? 'saved' : 'failed');
      if ((ok || locked) && typeof result.is_correct === 'boolean') {
        const answer = typeof result.correct_answer === 'string' ? result.correct_answer : questions[index].correct_answer;
        setJudged(prev => ({ ...prev, [index]: { ok: result.is_correct, answer } }));
      }
    } catch {
      setSaveState(index, 'failed');
    }
  };

  const choose = (index: number, option: string) => {
    if (picked[index]) return;
    const answer = questions[index].correct_answer;
    if (option === answer) {
      hapticSuccess();
    } else {
      hapticError();
    }
    if (!hasSheet) announce(resultText(option === answer, answer));
    setPicked(prev => ({ ...prev, [index]: option }));
    onShow(index);
    // 后端拒收负用时，拒了重试也是同一个数：钳到不小于 0
    elapsed.current[index] = Math.max(0, (activeNow() - shownAt.current) / 1000);
    attempts.current[index] = newAttemptId();
    shownAt.current = activeNow();
    void save(index, option);
  };

  const answerOf = (i: number) => judged[i]?.answer ?? questions[i].correct_answer;
  const isRight = (i: number) => judged[i]?.ok ?? picked[i] === answerOf(i);
  // locked：后端判了、没记。都答完再说这次不算，答完第一题就说的话，后面几道就不想做了
  const allJudged = questions.every((_, i) => saved[i] === 'saved' || saved[i] === 'locked');
  const anyLocked = questions.some((_, i) => saved[i] === 'locked');
  const correct = questions.filter((_, i) => isRight(i)).length;
  const letters = Math.max(...questions.flatMap(q => q.options).map(option => Array.from(option).length), 2);

  /** 系统字号调大时选项里的词小一点，不碰勾叉。平常的字号不变（字号同 OptionTile） */
  const fitted = (q: ContrastQuestion) => {
    const base = letters > 2 ? (width >= 390 ? 26 : width >= 360 ? 23 : 20) : short ? 26 : 30;
    const chars = Math.max(...q.options.map(option => Array.from(option).length));
    const size = optionSize(base, chars, (width - GUTTER * 2 - 12) / 2, fontScale);
    return size < base ? { fontSize: size, lineHeight: size * 1.3 } : undefined;
  };

  /** 答完一道题以后的说明：整句的英文、为什么用这个词、没存上时怎么办 */
  const outcome = (i: number, onSheet = false) => (
    <>
      {questions[i].translation ? <Text style={styles.small} {...proseText}>{curly(questions[i].translation ?? '')}</Text> : null}
      {questions[i].explanation ? <Explained text={questions[i].explanation ?? ''} style={textStyle.body} /> : null}
      {saved[i] === 'failed' && <QuizNotice text="Your answer wasn’t saved." action="Try again" onAction={() => save(i, picked[i])} onSheet={onSheet} />}
    </>
  );
  const summary = allJudged ? (
    <View style={styles.summary}>
      {correct === questions.length && !anyLocked && <Icon name="done" size={20} color={warm.icon} />}
      <Text style={[textStyle.note, styles.flex]} {...proseText}>
        <Text style={styles.bold}>{correct} of {questions.length} correct.</Text>
        {anyLocked ? ' Just for practice: your answers count once you’ve finished reviewing both\u00a0words.'
          : correct < questions.length ? ' This pair will come back next time you practice these\u00a0words.' : ' Well done!'}
      </Text>
    </View>
  ) : null;

  // 面板由外层画（它代替底栏）：这道题的内容变了就再交一次。照状态判断，外层重画时不再交
  const draw = useRef<() => QuizResult | null>(() => null);
  draw.current = () => {
    if (shown === null || !picked[shown] || saved[shown] === 'stale') return null;
    const word = [pair.word1, pair.word2].find(({ hanzi }) => hanzi === answerOf(shown));
    // 矮屏上，题干里已经标着拼音的（一、二级）不再写一遍这个词，只留喇叭，放到「Correct」右边：少占一行，不盖住题目
    const brief = short && Boolean(questions[shown].reading);
    return {
      index: shown,
      right: isRight(shown),
      answer: answerOf(shown),
      badge: brief && word ? <View style={styles.badge}><PlayWord word={word} /></View> : undefined,
      body: (
        <View style={styles.result}>
          {/* 正确的词：大字、拼音、发音，和练习页的结果面板一样。矮屏上拼音跟在字后面，少占一行 */}
          {word && !brief && (
            <View style={styles.answer}>
              <View style={[styles.flex, short && styles.answerShort]}>
                <Text style={[styles.answerWord, short && styles.answerWordShort]} accessibilityLanguage="zh-CN">{word.hanzi}</Text>
                <Text style={[textStyle.lead, pinyinStyle, !short && styles.answerPinyin]}>{word.pinyin}</Text>
              </View>
              <PlayWord word={word} />
            </View>
          )}
          {outcome(shown, true)}
          {summary}
        </View>
      ),
    };
  };
  useEffect(() => onResult(draw.current()), [onResult, shown, picked, saved, judged, short]);

  if (questions.length === 0) return null;
  return (
    // 看完讲解换成动手做：标题和页面开头的大标题一样大，滚过来以后就是这一屏的标题
    <View ref={section} collapsable={false} style={[styles.quiz, short && styles.quizShort]}>
      <PageTitle sub="Choose the word that fits each sentence.">Quick check</PageTitle>
      <View style={[styles.questions, short && styles.questionsShort]}>
        {questions.map((q, i) => {
          const choice = picked[i];
          const answered = !!choice && saved[i] !== 'stale';
          return (
            <View key={i} ref={node => { rows.current[i] = node; }} collapsable={false} style={styles.question}>
              <Panel style={[styles.stem, short && q.reading ? styles.stemShort : null]}>
                <RubyStem ref={node => { stems.current[i] = node; }} question={q} words={[pair.word1, pair.word2]} answer={answered ? answerOf(i) : null}>
                  <QuizStem ref={node => { stems.current[i] = node; }} text={q.stem} answer={answered ? answerOf(i) : null} letters={letters} />
                </RubyStem>
              </Panel>
              <View ref={node => { optionRows.current[i] = node; }} collapsable={false}>
                <Animated.View style={[styles.options, flashing === i && { opacity: flash }]} accessibilityRole="radiogroup">
                  {q.options.map(option => {
                    const state = !answered ? 'idle' : option === answerOf(i) ? 'right' : option === choice ? 'wrong' : 'dimmed';
                    return (
                      <OptionTile
                        key={option}
                        tight={letters > 2}
                        textStyle={fitted(q)}
                        // 题目改过的那道答不了了，也变浅
                        state={state === 'idle' && choice ? 'dimmed' : state}
                        selected={option === choice}
                        disabled={!!choice}
                        style={styles.flex}
                        onPress={() => choose(i, option)}
                        {...spokenOption(option, state === 'right' ? 'correct answer' : state === 'wrong' ? 'your answer, wrong' : undefined, 'zh-CN')}
                      >
                        {option}
                      </OptionTile>
                    );
                  })}
                </Animated.View>
              </View>
              {answered && shown !== i && (
                <View style={styles.below}>
                  <View style={styles.verdict}>
                    <Icon name={isRight(i) ? 'correct' : 'wrong'} size={22} color={isRight(i) ? ios.green : ios.red} />
                    <Text style={styles.verdictText}>{isRight(i) ? 'Correct' : 'Not quite'}</Text>
                  </View>
                  {!isRight(i) && <Text style={[textStyle.body, styles.bold]}>The answer is {answerOf(i)}.</Text>}
                  {outcome(i)}
                </View>
              )}
              {saved[i] === 'stale' && <QuizNotice text="This question was updated." action="Reload" onAction={onReload} />}
            </View>
          );
        })}
      </View>
      {shown === null && summary}
    </View>
  );
}

/**
 * 底栏：主按钮和翻页箭头，位置同 Screen 的 footer。tucked：滚到小测里了，主按钮要带去的那道题就在眼前，整条收起来，地方让给题目
 */
function BottomBar({ tucked, children }: { tucked: boolean; children: ReactNode }) {
  const [height, setHeight] = useState<number | null>(null);
  const open = useSharedValue(1);
  useEffect(() => {
    open.value = withTiming(tucked ? 0 : 1, { duration: 200 });
  }, [tucked, open]);
  const style = useAnimatedStyle(() => (height === null ? {} : { height: height * open.value }));
  return (
    <Reanimated.View
      style={[styles.bar, style]}
      pointerEvents={tucked ? 'none' : 'auto'}
      accessibilityElementsHidden={tucked}
      importantForAccessibility={tucked ? 'no-hide-descendants' : 'auto'}
    >
      <View style={height !== null && styles.barFloating} onLayout={event => setHeight(event.nativeEvent.layout.height)}>
        <SafeArea edges={['bottom']} style={styles.barInside}>{children}</SafeArea>
      </View>
    </Reanimated.View>
  );
}

// 点主按钮去下一道时，页面最多滚这么久
const SCROLL_MS = 1200;

export default function ConfusableWordsPage() {
  const { session, updateSession } = useLearningSession();
  const { userId } = useLearningContext();
  const { pair: pairParam, from: fromParam, revisit: revisitParam } = useLocalSearchParams<{ pair?: string; from?: string; revisit?: string }>();
  const [pairs, setPairs] = useState<ConfusablePair[]>([]);
  const [loadedFor, setLoadedFor] = useState<string | null>(null);
  const [currentIndex, setCurrentIndex] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [showAnswer, setShowAnswer] = useState(false);
  const fromExercise = fromParam === 'exercise';
  // 从混合复习的小结进来：看完回小结
  const fromReview = fromParam === 'review';
  // 两种都只看带来的这一对
  const single = fromExercise || fromReview;
  const revisit = revisitParam === '1';
  const loadSeq = useRef(0);

  /** keepPairId：题目更新后重取，仍停在这一对、讲解照样展开。没取成、点 Retry 时照样回到这一对（同网页） */
  const keepPairRef = useRef<number | undefined>(undefined);
  const loadConfusablePairs = useCallback(async (keepPairId?: number) => {
    if (!userId) return;
    keepPairRef.current = keepPairId;
    const requestUser = userId;
    const seq = ++loadSeq.current;
    const stale = () => seq !== loadSeq.current;
    try {
      setLoading(true);
      setLoadedFor(null);
      const response = await authenticatedFetch('/api/confusable/pairs?limit=20');
      const data = await response.json();
      if (stale()) return;

      if (data.success) {
        // 从练习带入的那一对不一定在列表的前 20 对里：单独取来放在最前面
        const pairId = keepPairId ?? Number(pairParam);
        let list: ConfusablePair[] = data.pairs;
        if (pairId && !list.some(p => p.id === pairId)) {
          const resp = await authenticatedFetch(`/api/confusable/pair/${pairId}`);
          const found = await resp.json().catch(() => null);
          if (stale()) return;
          if (!resp.ok || !found?.success) {
            setError('Couldn’t load this word pair');
            return;
          }
          list = [found.pair, ...list];
        }
        setError(null);
        // 列表和定位一起设（同一次渲染）：先渲染列表首项的话，停留时长会给没看的那一对记一个会话
        const idx = pairId ? list.findIndex(p => p.id === pairId) : -1;
        setPairs(list);
        setLoadedFor(requestUser);
        setCurrentIndex(Math.max(idx, 0));
        setShowAnswer(idx >= 0 && (revisit || keepPairId !== undefined));
      } else {
        setError('Couldn’t load the word pairs');
      }
    } catch {
      if (stale()) return;
      setError('Couldn’t load the word pairs');
    } finally {
      if (!stale()) setLoading(false);
    }
  }, [pairParam, revisit, userId]);

  useEffect(() => {
    loadConfusablePairs();
  }, [loadConfusablePairs]);

  const currentPair = pairs[currentIndex];

  // 换了一对：从头看。画出来之前就滚上去，不先闪一下新讲解的中间
  const scrollRef = useRef<ComponentRef<typeof ScrollView>>(null);
  useLayoutEffect(() => {
    scrollRef.current?.scrollTo({ y: 0, animated: false });
  }, [currentIndex]);
  // 刚点的按钮还在原处，读屏焦点交给新的内容，从新的两个词读起
  const firstWordRef = useRef<ComponentRef<typeof Text>>(null);
  const turnedRef = useRef(false);
  useEffect(() => {
    if (!turnedRef.current) return;
    turnedRef.current = false;
    return focusReader(() => firstWordRef.current);
  }, [currentIndex]);

  // 主按钮一处换几次：看对比、去小测、下一道、做完了。刚换上的不收连点的第二下
  const settle = useTapSettle(showAnswer);
  // 小测答了几道。没答完时主按钮先带到下一道没答的：展开后主按钮马上就是「Continue」的话，下面的讲解、小测没看就过去了
  const quizRef = useRef<QuizHandle>(null);
  const [answered, setAnswered] = useState(0);
  const quizLeft = showAnswer && answered < (currentPair?.questions?.length ?? 0);
  const finished = useTapSettle(showAnswer && !quizLeft);
  // 刚答的那道题的结果，从底部升起来的面板代替底栏。去下一道时先收起来，等题目的位置定下来再滚过去
  const [resultFor, setResultFor] = useState<number | null>(null);
  const [result, setResult] = useState<QuizResult | null>(null);
  const [wantsQuestion, setWantsQuestion] = useState(false);
  // 下一道没答的已经露出来（或者在上面）：底栏收起，滚回讲解再出现
  const [atQuiz, setAtQuiz] = useState(false);
  const headingUntil = useRef(0);
  const contentRef = useRef<ComponentRef<typeof View>>(null);
  // 滚到哪、能看见多高
  const view = useRef({ y: 0, height: 0 });
  const goToQuestion = () => {
    // 正往那边滚：马上收起，路上不冒出来又缩回去
    headingUntil.current = performance.now() + SCROLL_MS;
    setAtQuiz(true);
    setResultFor(null);
    setWantsQuestion(true);
  };
  // 滚过去、把读屏焦点也移过去。读屏开着时一下子滚到：还在屏幕外的东西，焦点移不上去
  const cancelFocus = useRef<() => void>(undefined);
  useEffect(() => () => cancelFocus.current?.(), []);
  const goTo = useCallback((y: number, node: ComponentRef<typeof View> | null) => {
    scrollRef.current?.scrollTo({ y: Math.max(0, y), animated: !screenReaderOn() });
    cancelFocus.current?.();
    cancelFocus.current = focusReader(() => node);
  }, []);
  useEffect(() => {
    if (!wantsQuestion) return;
    setWantsQuestion(false);
    const next = quizRef.current?.next();
    if (next) goTo(next.y, next.node);
  }, [wantsQuestion, goTo]);
  /** 下一道的选项露出一半就算到了；滚过头也算 */
  const lookForQuiz = useCallback(() => {
    const options = quizRef.current?.options();
    const { y, height } = view.current;
    const reached = !!options && height > 0 && (options.top + options.bottom) / 2 + spacing.md <= y + height;
    if (reached || performance.now() > headingUntil.current) setAtQuiz(reached);
  }, []);
  useEffect(() => {
    if (!quizLeft) setAtQuiz(false);
    else if (resultFor === null) lookForQuiz();
  }, [quizLeft, answered, resultFor, lookForQuiz]);
  // 结果升起来、又长高（没存上的说明、最后的总数）以后内容区矮了一截：刚答的那道别被挡住。
  // 等原生的滚动视图也变矮了再滚（安卓上马上滚的话，跟着来的排版会把它停下）
  const keepTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(keepTimer.current), []);
  const keepInView = useCallback(() => {
    clearTimeout(keepTimer.current);
    if (resultFor === null) return;
    keepTimer.current = setTimeout(() => {
      const at = quizRef.current?.question(resultFor);
      const { y, height } = view.current;
      const to = at && height > 0 ? answeredScroll({ ...at, y, height, margin: spacing.lg }) : null;
      if (to !== null) scrollRef.current?.scrollTo({ y: to, animated: true });
    }, 120);
  }, [resultFor]);
  // 上一题的结果还升着就接着答下一题：两题的面板一样高时（系统字号调大，都到了最高）内容区没变，不会再报尺寸。
  // 只有这一对、没有底栏的，结果写在题目下面，不用滚
  const rises = single || pairs.length > 1;
  useEffect(() => {
    if (rises) keepInView();
  }, [rises, keepInView]);

  // 停留时长：每对按目标词（word1）记一个学习会话，模块记作 contrast；不计入论文表 4.2 的复习。
  // 换到另一对时结束上一个会话，目标词相同的两对也分开记（sessionKey）。
  const { trackEvent } = useTimeTracking({
    userId,
    wordId: currentPair?.word1.id ?? 0,
    sessionKey: currentPair?.id,
    moduleType: 'contrast',
    sessionType: session.reviewMode || fromReview ? 'review' : 'learning',
    idleCapSeconds: CONTRAST_IDLE_CAP_SECONDS,
    ready: !!currentPair && !loading && !error && loadedFor === userId,
  });

  useEffect(() => {
    if (currentPair) trackEvent('contrast_pair', String(currentPair.id), { revisit });
  }, [currentPair, trackEvent, revisit]);

  // 辨析题有作答正在保存或没存上：离开（回主页、Done、Skip、换一对）前先确认，同练习页
  const quizUnsavedRef = useRef(false);
  const noteQuizUnsaved = useCallback((unsaved: boolean) => {
    quizUnsavedRef.current = unsaved;
  }, []);
  const confirmLeave = useCallback((leave: () => void) => {
    if (!quizUnsavedRef.current) {
      leave();
      return;
    }
    Alert.alert(
      'Unsaved answers',
      'Some answers are still saving or haven’t been saved yet. If you leave now, they may be lost.',
      [
        { text: 'Stay', style: 'cancel' },
        { text: 'Leave anyway', style: 'destructive', onPress: leave },
      ]
    );
  }, []);

  // 只跳一次：连点两下的话下一页会打开两遍
  const leftRef = useRef(false);
  useFocusEffect(
    useCallback(() => {
      leftRef.current = false;
    }, [])
  );
  const leaveToHome = useCallback(() => {
    confirmLeave(() => {
      if (leftRef.current) return;
      leftRef.current = true;
      if (session.reviewMode) updateSession({ reviewMode: null });
      router.replace('/');
    });
  }, [confirmLeave, session.reviewMode, updateSession]);

  // 混合复习回小结。逐词复习中：接着复习，都复习完了停在那一页（同练习页的小结）
  const leaveToNextStep = useCallback(() => {
    confirmLeave(() => {
      if (leftRef.current) return;
      leftRef.current = true;
      if (fromReview) router.replace({ pathname: '/review', params: { summary: '1' } });
      else router.replace(session.reviewMode ? '/review' : '/learning-dashboard');
    });
  }, [confirmLeave, fromReview, session.reviewMode]);
  const leave = fromReview ? leaveToNextStep : leaveToHome;

  // 安卓返回键同左上角：回主页并清掉复习态；从混合复习的小结进来的回小结
  useFocusEffect(
    useCallback(() => {
      const sub = addBackListener(() => {
        leave();
        return true;
      });
      return () => sub.remove();
    }, [leave])
  );

  // 展开以后滚到「The difference」：不滚的话展开的内容在屏幕下面，看着像没反应。读屏焦点也移过去
  const [justExpanded, setJustExpanded] = useState(false);
  const differenceBox = useRef<ComponentRef<typeof View>>(null);
  const differenceRef = useRef<ComponentRef<typeof Text>>(null);
  useEffect(() => {
    if (!justExpanded) return;
    setJustExpanded(false);
    const at = topIn(differenceBox.current, contentRef.current);
    if (at) goTo(at.top, differenceRef.current);
  }, [justExpanded, goTo]);
  const { short } = useScreenClass();
  const insets = useSafeAreaInsets();

  const showComparison = () => {
    setJustExpanded(true);
    setShowAnswer(true);
    if (currentPair) trackEvent('contrast_expand', String(currentPair.id));
  };

  const handleNext = () => {
    if (currentIndex < pairs.length - 1) {
      const next = currentIndex + 1;
      confirmLeave(() => {
        turnedRef.current = true;
        setCurrentIndex(next);
        setShowAnswer(false);
      });
    }
  };

  const handlePrevious = () => {
    if (currentIndex > 0) {
      const previous = currentIndex - 1;
      confirmLeave(() => {
        turnedRef.current = true;
        setCurrentIndex(previous);
        setShowAnswer(false);
      });
    }
  };

  const home = <NavIconButton kind="close" label={fromReview ? 'Back to your results' : 'Back to home'} onPress={leave} />;
  const done = showAnswer && !quizLeft && !loading && !error;
  // 从练习、复习进来时只专注当前这一对，不显示上一对、下一对，免得把学习者带离主线
  const browsing = !single && pairs.length > 1;
  const isLast = currentIndex === pairs.length - 1;
  // Skip 放在右上角：放在主按钮下面的话，做完以后它一消失，主按钮就往下跳一截。加载中、没取到时也要能跳过，不然走不下去
  const skip = fromExercise && !done ? (
    <NavButton
      label="Skip"
      onPress={leaveToNextStep}
      accessibilityLabel={session.reviewMode ? 'Skip and continue reviewing' : 'Skip and see my progress'}
    />
  ) : null;
  const nav = (
    <NavBar
      // 弱网下可能要等很久：加载中也能离开（iOS 关了边缘右滑返回）
      left={home}
      right={skip ?? (browsing && !loading && !error ? (
        <NavNote accessibilityLabel={`Pair ${currentIndex + 1} of ${pairs.length}`}>{currentIndex + 1} of {pairs.length}</NavNote>
      ) : null)}
    />
  );
  if (loading) return <Screen nav={nav} style={styles.fill}><Loading>Loading the word pairs…</Loading></Screen>;
  if (error) return <Screen nav={nav}><LoadError title={error} onRetry={() => void loadConfusablePairs(keepPairRef.current)} /></Screen>;
  if (!currentPair) {
    return (
      <Screen nav={nav} footer={<PrimaryButton title="Back to home" onPress={leaveToHome} />}>
        <MessageCard icon={<Icon name="difference" size={34} color={ios.secondary} />} title="No word pairs yet">
          They appear after you’ve studied both words.
        </MessageCard>
      </Screen>
    );
  }

  const words = [currentPair.word1, currentPair.word2];
  const names = words.map(word => word.hanzi ?? word.pinyin);
  // 正在学的是哪一个：从练习进来的看刚练的是哪一个，平时是这一对的目标词（第一个）
  const target = fromExercise && session.wordId === currentPair.word2.id ? 1 : 0;
  const { why, mistakes } = splitReason(currentPair.reason);
  const { points, phrases } = splitDifference(currentPair.difference);
  // 对的例句单独一组；错的和常见错误放在一起，都是上下对照
  const examples = parseExamples(currentPair.examples);
  const wrongExamples = examples.flatMap(({ example }) => (example && !example.right ? [example] : []));
  const rightExamples = examples.filter(({ example }) => !example || example.right);

  // 主按钮和各页在同一处。没展开时看两个词的区别；展开后带去小测、一道道往下；做完了接着看下一对，看完最后一对回首页，
  // 从练习进来的接着学。一对对看的时候，两边的圆形箭头换一对；主按钮就是「下一对」时右边的箭头收起来。
  // key 带上词对编号：换了一对就是新按钮，连点「Next pair」的第二下不会落在上面
  const actions = (!showAnswer || single || browsing) ? (
    <View style={styles.actions}>
      {browsing && currentIndex > 0 && <PageButton direction="back" label="Previous pair" onPress={handlePrevious} />}
      {!showAnswer ? (
        <PrimaryButton key={`expand-${currentPair.id}`} title="See the difference" onPress={showComparison} style={styles.flex} />
      ) : quizLeft ? (
        <PrimaryButton key={`quiz-${currentPair.id}`} title={answered === 0 ? 'Quick check' : 'Next question'} onPress={settle(goToQuestion)} style={styles.flex} />
      ) : single ? (
        <PrimaryButton key="done" title={fromReview ? 'Back to your results' : session.reviewMode ? 'Continue reviewing' : 'See my progress'} onPress={finished(leaveToNextStep)} style={styles.flex} />
      ) : isLast ? (
        <PrimaryButton key="home" title="Back to home" onPress={finished(leaveToHome)} style={styles.flex} />
      ) : (
        <PrimaryButton key={`next-${currentPair.id}`} title="Next pair" onPress={finished(handleNext)} style={styles.flex} />
      )}
      {browsing && !done && !isLast && <PageButton direction="forward" label="Next pair" onPress={handleNext} />}
    </View>
  ) : null;
  // 没有按钮可放的时候（只有这一对）结果不升起来，直接写在题目下面；换了一对、讲解收起来以后也不留着
  const sheet = showAnswer && actions && resultFor !== null && result?.index === resultFor ? result : null;
  const gap = short ? styles.sectionShort : styles.section;

  return (
    <PairWords value={{ words: names, target, readings: currentPair.readings }}>
      <Screen
        nav={nav}
        scrollRef={scrollRef}
        scroll={{
          onLayout: event => {
            view.current.height = event.nativeEvent.layout.height;
            keepInView();
            lookForQuiz();
          },
          onScroll: event => {
            view.current.y = event.nativeEvent.contentOffset.y;
            lookForQuiz();
          },
        }}
        // 底栏收起时内容一直排到屏幕最下边：最后一题别压在底部的横条上
        style={quizLeft && { paddingBottom: GUTTER + insets.bottom }}
        sheet={sheet ? (
          <ResultSheet key={sheet.index} correct={sheet.right} answer={sheet.answer} title={sheet.right ? 'Correct' : 'Not quite'} badge={sheet.badge} action={actions}>{sheet.body}</ResultSheet>
        ) : actions && <BottomBar tucked={quizLeft && atQuiz}>{actions}</BottomBar>}
      >
        <View ref={contentRef} collapsable={false}>
          <PageTitle>{withZh(`${names[0]} or ${names[1]}?`)}</PageTitle>
          {currentPair.tips ? (currentPair.readings ? <Rule text={currentPair.tips} style={styles.tips} /> : <Explained text={currentPair.tips} style={[textStyle.body, styles.tips]} />) : null}

          <WordPanels key={currentPair.id} words={words} target={target} firstWord={firstWordRef} />

          <Section title="Why they get mixed up" style={styles.why}>
            <Points lines={why.slice(0, 1)} />
            {why.slice(1).map((line, i) => <Explained key={i} text={line} style={styles.small} />)}
            {currentPair.reason_source ? <Text style={styles.small} {...proseText}>Source: {currentPair.reason_source}</Text> : null}
          </Section>

          {showAnswer && (
            <>
              <View ref={differenceBox} collapsable={false} style={gap}>
                <Section ref={differenceRef} title="The difference"><Points lines={points} /></Section>
              </View>
              {phrases.length > 0 && <Section title="Phrases" style={gap}><PhraseTable rows={phrases} /></Section>}
              {rightExamples.length > 0 && <Section title="Example sentences" style={gap}><ExampleSentences examples={rightExamples} /></Section>}
              {mistakes.length + wrongExamples.length > 0 && <Section title="Common mistakes" style={gap}><Mistakes lines={mistakes} examples={wrongExamples} /></Section>}
              <ContrastQuiz
                key={`${userId}-${currentPair.id}`}
                ref={quizRef}
                pair={currentPair}
                content={contentRef}
                hasSheet={Boolean(actions)}
                shown={actions ? resultFor : null}
                onShow={setResultFor}
                onResult={setResult}
                onAnswered={setAnswered}
                onReload={() => confirmLeave(() => void loadConfusablePairs(currentPair.id))}
                onUnsavedChange={noteQuizUnsaved}
              />
            </>
          )}
        </View>
      </Screen>
    </PairWords>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1, minWidth: 0 },
  fill: { flexGrow: 1 },
  bold: { fontWeight: '600' },
  tips: { marginTop: 6 },
  small: { ...textStyle.note, color: ios.secondary },
  why: { marginTop: 28 },
  section: { marginTop: 36 },
  sectionShort: { marginTop: 32 },
  actions: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  bar: { overflow: 'hidden', backgroundColor: ios.surface },
  barFloating: { position: 'absolute', left: 0, right: 0, top: 0 },
  barInside: { paddingHorizontal: GUTTER, paddingTop: 4, paddingBottom: 8 },
  notice: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  noticeButton: { minHeight: 44, paddingHorizontal: 16, borderRadius: 22, backgroundColor: ios.tintBg, alignItems: 'center', justifyContent: 'center' },
  noticeOnSheet: { backgroundColor: ios.surface },
  noticePressed: { backgroundColor: ios.fill },
  noticeText: { ...textStyle.note, fontWeight: '600', color: ios.tint },
  blank: { borderWidth: 2, borderStyle: 'dashed', borderColor: ios.blank },
  // 空位换成填上的词时安卓不会自己把虚线改回实线
  filled: { borderStyle: 'solid', alignItems: 'center' },
  slot: { borderRadius: 8, alignItems: 'center', justifyContent: 'center' },
  slotText: { fontWeight: '500', letterSpacing: 0 },
  sizer: { height: 0, opacity: 0, overflow: 'hidden' },
  quiz: { marginTop: 36, paddingTop: 12 },
  quizShort: { marginTop: 28 },
  questions: { marginTop: 20, gap: 40 },
  questionsShort: { marginTop: 16, gap: 32 },
  question: { gap: 12 },
  stem: { padding: GUTTER },
  stemShort: { paddingVertical: 14 },
  options: { flexDirection: 'row', gap: 12 },
  below: { gap: 6, marginTop: 4 },
  verdict: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  verdictText: { ...textStyle.lead, fontWeight: '700' },
  summary: { flexDirection: 'row', alignItems: 'flex-start', gap: 6, marginTop: 4 },
  result: { gap: 8 },
  // 喇叭比标题高一截，不把标题那行撑高
  badge: { marginVertical: -4 },
  answer: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  answerShort: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'baseline', columnGap: 10 },
  answerWord: { ...zhFont(600), fontSize: 26, lineHeight: 33 },
  answerWordShort: { fontSize: 24, lineHeight: 30 },
  answerPinyin: { marginTop: 2 },
});
