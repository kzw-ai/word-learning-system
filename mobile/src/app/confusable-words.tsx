// 源文件：pages/confusable-words.tsx（网页版）。RN 版：跳转用 router.replace，音频 M8 补。
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type ComponentRef, type Ref } from 'react';
import { AccessibilityInfo, Alert, Animated, Pressable, StyleSheet, Text, useAnimatedValue, useWindowDimensions, View, type ScrollView } from 'react-native';
import * as Crypto from 'expo-crypto';
import { authenticatedFetch } from '@/lib/authClient';
import { getActiveAuthUserId, getAuthEpoch, isAuthTransitioning } from '@/lib/authHeaders';
import { hapticError, hapticSuccess } from '@/lib/haptics';
import { spokenOption } from '@/lib/spokenOption';
import type { ConfusablePair, ContrastQuestion } from '@/lib/types';
import { useLearningSession } from '@/context/LearningSessionContext';
import { useLearningContext } from '@/context/LearningContext';
import { useTapSettle } from '@/hooks/useTapSettle';
import { useTimeTracking } from '@/hooks/useTimeTracking';
import AudioPlayer from '@/components/AudioPlayer';
import Icon from '@/components/Icon';
import { LoadError, Loading } from '@/components/LoadState';
import MessageCard from '@/components/MessageCard';
import NavBar, { NavButton, NavNote } from '@/components/NavBar';
import PageButton from '@/components/PageButton';
import PrimaryButton from '@/components/PrimaryButton';
import Screen from '@/components/Screen';
import ScrollArea from '@/components/ScrollArea';
import SectionHeader from '@/components/SectionHeader';
import Stem, { stemLabel } from '@/components/Stem';
import { activeNow } from '@/lib/activeClock';
import { announce } from '@/lib/announce';
import { parseExamples, splitDifference, type MarkedLine } from '@/lib/contrastText';
import { definitionPlain } from '@/lib/definition';
import { glueWords } from '@/lib/zhText';
import { hanzi, ios, pinyinColor, spacing, textStyle, tidyText, warm } from '@/theme';
import { addBackListener } from '@/lib/expiredPrompt';

// 辨析页的英文讲解比学习页长，两次操作之间最多算 180 秒有效时长
const CONTRAST_IDLE_CAP_SECONDS = 180;

// locked：两个词还没分别学到位（直接打开了辨析页），后端判了对错但不记这次作答（同网页）
type SaveState = 'saving' | 'saved' | 'failed' | 'stale' | 'locked';

// 每次作答一个编号，重试沿用同一个，后端据此去重
const newAttemptId = () => Crypto.randomUUID();

/** 这道题没存上（或题目改过）的说明，右边一个按钮就能处理 */
function QuizNotice({ text, action, onAction }: { text: string; action: string; onAction: () => void }) {
  return (
    <View style={styles.notice}>
      <Text style={[styles.quizHint, styles.flex]} accessibilityRole="alert">{text}</Text>
      <Pressable
        style={({ pressed }) => [styles.noticeBtn, pressed && styles.pressed]}
        hitSlop={{ top: 4, bottom: 4 }}
        onPress={onAction}
        accessibilityRole="button"
      >
        <Text style={styles.noticeBtnText}>{action}</Text>
      </Pressable>
    </View>
  );
}

/** 下一道还没答的题在哪：离内容顶端多远、读屏焦点放在哪 */
interface NextQuestion {
  y: number;
  node: ComponentRef<typeof Text> | null;
}

/** 辨析题：每题选一次，选完即把题号和所选答案交给后端判分记录（不计入论文表 4.2 的复习次数）。 */
function ContrastQuiz({
  ref,
  pair,
  onReload,
  onUnsavedChange,
  onAnswered,
}: {
  ref: Ref<{ next: () => NextQuestion | null }>;
  /** 答了几道：没答完时外层的主按钮先带到下一道 */
  onAnswered: (count: number) => void;
  pair: ConfusablePair;
  onReload: () => void;
  /** 有作答正在保存或没存上时为 true：外层离开前据此弹确认（同练习页） */
  onUnsavedChange: (unsaved: boolean) => void;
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
    };
  }, [onUnsavedChange, onAnswered]);
  const answeredCount = Object.keys(picked).length;
  useEffect(() => onAnswered(answeredCount), [answeredCount, onAnswered]);

  // 各题在内容里的位置：这一块、白卡、题三层各自相对上一层的 y
  const layout = useRef<{ section: number; card: number; questions: Record<number, number> }>({ section: 0, card: 0, questions: {} });
  const stems = useRef<Record<number, ComponentRef<typeof Text> | null>>({});
  // 主按钮带到这一题：本来就在屏幕里时页面不会动，选项闪一下，看得出是在这里作答，不像按钮没反应
  const flash = useAnimatedValue(1);
  const [flashing, setFlashing] = useState(-1);
  useImperativeHandle(ref, () => ({
    next: () => {
      const i = questions.findIndex((_, index) => !picked[index]);
      if (i < 0) return null;
      const { section, card, questions: rows } = layout.current;
      void AccessibilityInfo.isReduceMotionEnabled().catch(() => false).then(reduce => {
        if (reduce || !mountedRef.current) return;
        setFlashing(i);
        Animated.sequence([
          Animated.timing(flash, { toValue: 0.3, duration: 220, delay: 150, useNativeDriver: true }),
          Animated.timing(flash, { toValue: 1, duration: 220, useNativeDriver: true }),
        ]).start();
      });
      // 第一道连同上面的「Quick check」小标题一起露出来
      return { y: i === 0 ? section : section + card + (rows[i] ?? 0), node: stems.current[i] ?? null };
    },
  }), [questions, picked, flash]);

  if (questions.length === 0) return null;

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
    announce(option === answer ? 'Correct.' : `Not quite. The answer is ${answer}.`);
    setPicked(prev => ({ ...prev, [index]: option }));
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
  const pairWords = [pair.word1.hanzi, pair.word2.hanzi];

  return (
    <View style={styles.section} onLayout={event => { layout.current.section = event.nativeEvent.layout.y; }}>
      <SectionHeader title="Quick check" icon="quiz" />
      <View style={styles.card} onLayout={event => { layout.current.card = event.nativeEvent.layout.y; }}>
        <Text style={styles.quizHint}>Choose the word that fits each sentence.</Text>
        {questions.map((q, i) => {
          const choice = picked[i];
          const answered = !!choice && saved[i] !== 'stale';
          return (
            <View key={i} style={[styles.quizQuestion, i > 0 && styles.quizDivider]} onLayout={event => { layout.current.questions[i] = event.nativeEvent.layout.y; }}>
              <Text
                ref={node => { stems.current[i] = node; }}
                style={styles.quizStem}
                {...tidyText}
                accessibilityLanguage="zh-CN"
                accessibilityLabel={stemLabel(q.stem, answered ? answerOf(i) : null)}
              >
                <Stem text={q.stem} answer={answered ? answerOf(i) : null} size={19} />
              </Text>
              <Animated.View style={[styles.quizOptions, flashing === i && { opacity: flash }]}>
                {q.options.map(option => {
                  const state = !answered ? 'idle' : option === answerOf(i) ? 'right' : option === choice ? 'wrong' : 'idle';
                  return (
                    <Pressable
                      key={option}
                      style={({ pressed }) => [
                        styles.quizOption,
                        pressed && styles.quizOptionPressed,
                        state === 'right' && styles.quizOptionRight,
                        state === 'wrong' && styles.quizOptionWrong,
                      ]}
                      disabled={!!choice}
                      onPress={() => choose(i, option)}
                      accessibilityRole="button"
                      {...spokenOption(option, state === 'right' ? 'correct answer' : state === 'wrong' ? 'your answer, wrong' : undefined, 'zh-CN')}
                      accessibilityState={{ disabled: !!choice, selected: option === choice }}
                    >
                      <Text style={[styles.quizOptionText, answered && state === 'idle' && styles.quizOptionTextIdle]}>{option}</Text>
                      {state === 'right' && <Icon name="correct" size={18} color={ios.green} />}
                      {state === 'wrong' && <Icon name="wrong" size={18} color={ios.red} />}
                    </Pressable>
                  );
                })}
              </Animated.View>
              {/* 结果同练习页：颜色只在图标上，字是黑色 */}
              {answered && (
                <View style={styles.quizResultRow}>
                  <Icon name={isRight(i) ? 'correct' : 'wrong'} size={18} color={isRight(i) ? ios.green : ios.red} />
                  <Text style={styles.quizResult}>{isRight(i) ? 'Correct' : `Not quite. The answer is ${answerOf(i)}.`}</Text>
                </View>
              )}
              {answered && q.explanation ? <Text style={styles.quizHint} {...tidyText} accessibilityLabel={spokenMarks(q.explanation)}>{withMarks(q.explanation, pairWords)}</Text> : null}
              {saved[i] === 'stale' && <QuizNotice text="This question was updated." action="Reload" onAction={onReload} />}
              {saved[i] === 'failed' && <QuizNotice text="Your answer wasn’t saved." action="Try again" onAction={() => save(i, choice)} />}
            </View>
          );
        })}
        {allJudged && (
          <View style={[styles.quizResultRow, styles.quizScore]}>
            {correct === questions.length && !anyLocked && <Icon name="done" size={20} color={warm.icon} />}
            <Text style={styles.quizResult} {...tidyText}>
              {correct} of {questions.length} correct.
              {anyLocked ? ' Just for practice: your answers count once you’ve finished reviewing both words.'
                : correct < questions.length ? ' This pair will come back next time you practice these words.' : ' Well done!'}
            </Text>
          </View>
        )}
      </View>
    </View>
  );
}

/** 中文中间的省略写成「…」：素材里有的是三个英文句点，贴在字的底边上 */
const tidyDots = (text: string) => text.replace(/([\u3400-\u9fff])\.{3}(?=[\u3400-\u9fff])/g, '$1…');

/** 给读屏器的原文：勾叉念成 right、wrong，没有显示用的零宽字符 */
const spokenMarks = (text: string) =>
  tidyDots(text).replace(/\s*([✓✔✗✘])/g, (_, mark: string) => (/[✓✔]/.test(mark) ? ' (right)' : ' (wrong)'));

/**
 * 讲解的一段：八个字以内的中文不拆到两行（见 glueWords）；跟在词后面的 ✓、✗ 是绿、红色，和前一个字、后面的标点连着，
 * 不单独折到下一行（像在标后面的内容）
 */
const withMarks = (raw: string, words: (string | null)[]) =>
  glueWords(tidyDots(raw), words).split(/(\s*[✓✔✗✘])/).map((piece, i) => {
    if (i % 2 === 0) return i > 0 && /^[，。；、,.;:)）]/.test(piece) ? `\u2060${piece}` : piece;
    const right = /[✓✔]/.test(piece);
    return (
      <Text key={i} style={right ? styles.markRight : styles.markWrong}>
        {`${/^\s/.test(piece) ? '\u00a0' : '\u2060'}${right ? '✓' : '✗'}`}
      </Text>
    );
  });

/** 讲解的正文：素材里一行一段；「·」「1.」开头的是列表，折行后和上一行的字对齐；「Common mistakes:」这类单独一行的是小标题（同网页） */
function BodyText({ lines, words }: { lines: string[]; words: (string | null)[] }) {
  return (
    <View style={styles.body}>
      {lines
        .map(line => line.trim())
        .filter(Boolean)
        .map((line, i) => {
          const item = /^(·|\d+\.(?!\d))\s*(.+)$/.exec(line);
          if (item) {
            return (
              <View key={i} style={styles.bodyItem}>
                <Text style={[styles.bodyText, item[1] === '·' && styles.bodyBullet]}>{item[1] === '·' ? '•' : item[1]}</Text>
                <Text style={[styles.bodyText, styles.flex]} {...tidyText} accessibilityLabel={spokenMarks(item[2])}>{withMarks(item[2], words)}</Text>
              </View>
            );
          }
          const heading = line.length <= 30 && /[:：]$/.test(line);
          return (
            <Text key={i} style={[styles.bodyText, heading && styles.bodyHeading]} accessibilityRole={heading ? 'header' : undefined} accessibilityLabel={spokenMarks(line)} {...tidyText}>
              {withMarks(line, words)}
            </Text>
          );
        })}
    </View>
  );
}

/** 一条带对错号的中文，英文和说明各占一行。错句后面跟着改对以后的句子（同网页） */
function MarkedText({ line, words }: { line: MarkedLine; words: (string | null)[] }) {
  return (
    <View style={styles.marked}>
      <View style={styles.markedIcon} accessible accessibilityLabel={line.right ? 'Right' : 'Wrong'}>
        <Icon name={line.right ? 'correct' : 'wrong'} size={18} color={line.right ? ios.green : ios.red} />
      </View>
      <View style={styles.flex}>
        <Text style={styles.chinese} accessibilityLanguage="zh-CN" accessibilityLabel={line.chinese}>{glueWords(line.chinese, words)}</Text>
        {line.fixed ? (
          <Text style={styles.chinese} accessibilityLanguage="zh-CN" accessibilityLabel={line.fixed}>
            <Text style={styles.arrow}>→ </Text>
            {glueWords(line.fixed, words)}
          </Text>
        ) : null}
        {line.english ? <Text style={styles.english} {...tidyText}>{line.english}</Text> : null}
        {line.note ? <Text style={styles.markedNote} {...tidyText} accessibilityLabel={spokenMarks(line.note)}>{withMarks(line.note, words)}</Text> : null}
      </View>
    </View>
  );
}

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
          const single = await resp.json().catch(() => null);
          if (stale()) return;
          if (!resp.ok || !single?.success) {
            setError('Couldn’t load this word pair');
            return;
          }
          list = [single.pair, ...list];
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
    if (firstWordRef.current) AccessibilityInfo.sendAccessibilityEvent(firstWordRef.current, 'focus');
  }, [currentIndex]);

  // 主按钮一处换几次：看对比、去小测、下一道、做完了。刚换上的不收连点的第二下
  const settle = useTapSettle(showAnswer);
  // 小测答了几道。没答完时主按钮先带到下一道没答的：展开后主按钮马上就是「Continue」的话，下面的讲解、小测没看就过去了
  const quizRef = useRef<{ next: () => NextQuestion | null }>(null);
  const [answered, setAnswered] = useState(0);
  const quizLeft = showAnswer && answered < (currentPair?.questions?.length ?? 0);
  const finished = useTapSettle(showAnswer && !quizLeft);
  const goToQuestion = () => {
    const next = quizRef.current?.next();
    if (!next) return;
    scrollRef.current?.scrollTo({ y: Math.max(0, next.y - spacing.lg), animated: true });
    if (next.node) AccessibilityInfo.sendAccessibilityEvent(next.node, 'focus');
  };

  // 停留时长：每对按目标词（word1）记一个学习会话，模块记作 contrast；不计入论文表 4.2 的复习。
  // 换到另一对时结束上一个会话，目标词相同的两对也分开记（sessionKey）。
  const { trackEvent } = useTimeTracking({
    userId,
    wordId: currentPair?.word1.id ?? 0,
    sessionKey: currentPair?.id,
    moduleType: 'contrast',
    sessionType: session.reviewMode ? 'review' : 'learning',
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

  // 复习中：直接开始下一个到期的词，都复习完了停在那一页（同小结）
  const leaveToNextStep = useCallback(() => {
    confirmLeave(() => {
      if (leftRef.current) return;
      leftRef.current = true;
      router.replace(session.reviewMode ? { pathname: '/today-review', params: { next: '1' } } : '/learning-dashboard');
    });
  }, [confirmLeave, session.reviewMode]);

  // 安卓返回键回上一页（学习流程中回主页并清掉复习态）
  useFocusEffect(
    useCallback(() => {
      const sub = addBackListener(() => {
        leaveToHome();
        return true;
      });
      return () => sub.remove();
    }, [leaveToHome])
  );

  // 展开以后滚到「The difference」：不滚的话展开的内容在屏幕下面，看着像没反应。读屏焦点也移过去
  const expandedRef = useRef(false);
  const differenceRef = useRef<ComponentRef<typeof Text>>(null);
  const scrollToDifference = (y: number) => {
    if (!expandedRef.current) return;
    expandedRef.current = false;
    scrollRef.current?.scrollTo({ y: Math.max(0, y - spacing.lg), animated: true });
    if (differenceRef.current) AccessibilityInfo.sendAccessibilityEvent(differenceRef.current, 'focus');
  };
  // 系统字号调得很大时两张词卡上下排：并排的话释义一行只有一两个单词
  const { width, fontScale } = useWindowDimensions();
  const stacked = fontScale >= 1.5;

  const showComparison = () => {
    expandedRef.current = true;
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

  const home = <NavButton label="Home" direction="back" onPress={leaveToHome} accessibilityLabel="Back to home" />;
  const title = width < 360 ? 'Similar words' : 'Easily confused words';
  const done = showAnswer && !quizLeft && !loading && !error;
  // Skip 放在右上角：放在主按钮下面的话，做完以后它一消失，主按钮就往下跳一截。加载中、没取到时也要能跳过，不然走不下去
  const skip = fromExercise && !done ? (
    <NavButton
      label="Skip"
      onPress={leaveToNextStep}
      accessibilityLabel={session.reviewMode ? 'Skip and continue reviewing' : 'Skip and see my progress'}
    />
  ) : null;
  if (loading || error || !currentPair) {
    return (
      <Screen>
        {/* 弱网下可能要等很久：加载中也能离开（iOS 关了边缘右滑返回） */}
        <NavBar title={title} left={home} right={skip} />
        <View style={[styles.content, styles.flex]}>
          {loading ? (
            <Loading>Loading the word pairs…</Loading>
          ) : error ? (
            <LoadError title={error} onRetry={() => void loadConfusablePairs(keepPairRef.current)} />
          ) : (
            <MessageCard icon={<Icon name="difference" size={34} color={ios.secondaryLabel} />} title="No word pairs yet">
              They appear after you’ve studied both words.
            </MessageCard>
          )}
        </View>
        {!loading && !error && (
          <View style={styles.footer}>
            <PrimaryButton title="Back to home" onPress={leaveToHome} style={styles.flex} />
          </View>
        )}
      </Screen>
    );
  }

  const words = [currentPair.word1, currentPair.word2];
  const forms = words.map(w => w.hanzi);
  const { points, phrases } = splitDifference(currentPair.difference);
  // 从练习流程进来时只专注当前这一对，不显示上一对、下一对，免得把学习者带离主线
  const browsing = !fromExercise && pairs.length > 1;
  const isLast = currentIndex === pairs.length - 1;

  return (
    <Screen>
      <NavBar
        title={title}
        left={home}
        right={skip ?? (browsing ? (
          <NavNote accessibilityLabel={`Pair ${currentIndex + 1} of ${pairs.length}`}>
            {currentIndex + 1} of {pairs.length}
          </NavNote>
        ) : null)}
      />

      <ScrollArea ref={scrollRef} contentContainerStyle={styles.content}>
        {/* 两个词并排，同样的白卡、同样的黑字（不用两种颜色区分，免得颜色带上对错的意思） */}
        <View style={[styles.compareRow, stacked && styles.compareStacked]}>
          {words.map((w, i) => (
            <View key={`${currentPair.id}-${i}`} style={[styles.wordCard, !stacked && styles.flex]}>
              <View style={styles.wordHanziRow}>
                <Text
                  ref={i === 0 ? firstWordRef : undefined}
                  style={[styles.wordHanzi, !w.hanzi && styles.wordNoHanzi]}
                  numberOfLines={1}
                  adjustsFontSizeToFit
                  minimumFontScale={0.5}
                  accessibilityRole="header"
                  accessibilityLanguage="zh-CN"
                >
                  {w.hanzi ?? w.pinyin}
                </Text>
                <View style={styles.wordAudio}>
                  <AudioPlayer text={w.hanzi ?? w.pinyin} audioUrl={w.audio || undefined} language="zh-CN" label={`Play ${w.pinyin}`} />
                </View>
              </View>
              {w.hanzi ? <Text style={styles.wordPinyin}>{w.pinyin}</Text> : null}
              <Text style={styles.wordDef} {...tidyText}>{definitionPlain(w.definition)}</Text>
            </View>
          ))}
        </View>

        {/* 先给一句话的规则，后面的讲解都是展开说它 */}
        {currentPair.tips ? (
          <View style={styles.section}>
            <SectionHeader title="In short" icon="tip" />
            <View style={styles.card}>
              <Text style={styles.short} {...tidyText} accessibilityLabel={spokenMarks(currentPair.tips)}>{withMarks(currentPair.tips, forms)}</Text>
            </View>
          </View>
        ) : null}

        <View style={styles.section}>
          <SectionHeader title="Why they get mixed up" icon="reason" />
          <View style={styles.card}>
            <BodyText lines={(currentPair.reason ?? '').split('\n')} words={forms} />
          </View>
        </View>

        {showAnswer && (
          <>
            <View style={styles.section} onLayout={event => scrollToDifference(event.nativeEvent.layout.y)}>
              <SectionHeader ref={differenceRef} title="The difference" icon="difference" />
              <View style={styles.card}>
                <BodyText lines={points} words={forms} />
              </View>
            </View>

            {/* 每行是意思对应的两条搭配，上下排 */}
            {phrases.length > 0 && (
              <View style={styles.section}>
                <SectionHeader title="Phrases" icon="characters" />
                <View style={styles.card}>
                  {phrases.map((row, i) => (
                    <View key={i} style={[styles.body, i > 0 && styles.divider]}>
                      {row.map((phrase, j) => <MarkedText key={j} line={phrase} words={forms} />)}
                    </View>
                  ))}
                </View>
              </View>
            )}

            {currentPair.examples ? (
              <View style={styles.section}>
                <SectionHeader title="Example sentences" icon="examples" />
                <View style={styles.card}>
                  {parseExamples(currentPair.examples).map(({ line, example }, i) => (
                    <View key={i} style={i > 0 && styles.divider}>
                      {example ? <MarkedText line={example} words={forms} /> : <Text style={styles.chinese}>{line}</Text>}
                    </View>
                  ))}
                </View>
              </View>
            ) : null}

            <ContrastQuiz
              key={`${userId}-${currentPair.id}`}
              ref={quizRef}
              onAnswered={setAnswered}
              pair={currentPair}
              onReload={() => confirmLeave(() => void loadConfusablePairs(currentPair.id))}
              onUnsavedChange={noteQuizUnsaved}
            />
          </>
        )}

        {currentPair.reason_source ? (
          <Text style={styles.source} {...tidyText}>
            How often learners mix them up comes from the {currentPair.reason_source}.
          </Text>
        ) : null}
      </ScrollArea>

      {/* 底栏：主按钮和各页在同一处。没展开时看两个词的区别；展开后带去小测、一道道往下；做完了接着看下一对，看完最后一对回首页，
          从练习进来的接着学。一对对看的时候，两边的圆形箭头换一对；主按钮就是「下一对」时右边的箭头收起来。
          key 带上词对编号：换了一对就是新按钮，连点「Next pair」的第二下不会落在上面 */}
      {(!showAnswer || fromExercise || browsing) && (
        <View style={styles.footer}>
          {browsing && currentIndex > 0 && <PageButton direction="back" label="Previous pair" onPress={handlePrevious} />}
          {!showAnswer ? (
            <PrimaryButton key={`expand-${currentPair.id}`} title="See the difference" onPress={showComparison} style={styles.flex} />
          ) : quizLeft ? (
            <PrimaryButton key={`quiz-${currentPair.id}`} title={answered === 0 ? 'Quick check' : 'Next question'} onPress={settle(goToQuestion)} style={styles.flex} />
          ) : fromExercise ? (
            <PrimaryButton key="done" title={session.reviewMode ? 'Continue reviewing' : 'See my progress'} onPress={finished(leaveToNextStep)} style={styles.flex} />
          ) : isLast ? (
            <PrimaryButton key="home" title="Back to home" onPress={finished(leaveToHome)} style={styles.flex} />
          ) : (
            <PrimaryButton key={`next-${currentPair.id}`} title="Next pair" onPress={finished(handleNext)} style={styles.flex} />
          )}
          {browsing && !done && !isLast && <PageButton direction="forward" label="Next pair" onPress={handleNext} />}
        </View>
      )}
    </Screen>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  pressed: { opacity: 0.6 },
  content: { paddingHorizontal: spacing.xl, paddingVertical: spacing.lg, gap: spacing.xl },
  section: { gap: spacing.sm },
  card: { backgroundColor: ios.surface, borderRadius: 16, padding: spacing.lg, gap: spacing.md },
  divider: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: ios.separator, paddingTop: spacing.md },
  compareRow: { flexDirection: 'row', gap: spacing.md },
  compareStacked: { flexDirection: 'column' },
  wordCard: { backgroundColor: ios.surface, borderRadius: 16, padding: spacing.lg, gap: 4 },
  wordHanziRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: spacing.xs },
  wordHanzi: { fontSize: 30, color: ios.label, flexShrink: 1, ...hanzi },
  wordNoHanzi: { fontFamily: undefined, fontSize: 20, fontWeight: '600' },
  // 发音按钮的圆圈和卡片右边、顶边等距
  wordAudio: { marginRight: -spacing.sm, marginVertical: -4 },
  wordPinyin: { fontSize: 17, fontWeight: '500', color: pinyinColor },
  wordDef: { ...textStyle.subheadline, color: ios.secondaryLabel, marginTop: 2 },
  short: { ...textStyle.body, fontWeight: '500', color: ios.label },
  body: { gap: spacing.sm },
  bodyItem: { flexDirection: 'row', gap: spacing.sm },
  bodyBullet: { color: ios.secondaryLabel },
  bodyHeading: { fontWeight: '600', marginTop: spacing.xs },
  bodyText: { ...textStyle.callout, color: ios.label },
  markRight: { color: ios.green, fontWeight: '700' },
  markWrong: { color: ios.red, fontWeight: '700' },
  // 顶部对比大字保留文楷；例句、搭配与测验题干、选项统一用系统黑体，小字号扫读更干脆
  marked: { flexDirection: 'row', alignItems: 'flex-start', gap: 10 },
  // 和第一行字对齐
  markedIcon: { minHeight: 28, justifyContent: 'center' },
  chinese: { ...textStyle.body, lineHeight: 28, color: ios.label },
  arrow: { color: ios.secondaryLabel },
  english: { ...textStyle.subheadline, color: ios.secondaryLabel },
  markedNote: { ...textStyle.subheadline, color: ios.label, marginTop: spacing.xs },
  quizHint: { ...textStyle.subheadline, color: ios.secondaryLabel },
  quizQuestion: { gap: 10 },
  quizDivider: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: ios.separator, paddingTop: spacing.lg },
  quizStem: { fontSize: 19, lineHeight: 30, color: ios.label },
  quizOptions: { flexDirection: 'row', gap: spacing.sm },
  // 选项同练习页：灰底（白卡里），判题后对的浅绿底、错的浅红底，字仍是黑色
  quizOption: {
    flex: 1,
    minHeight: 48,
    borderRadius: 14,
    backgroundColor: ios.groupedBg,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingHorizontal: spacing.md,
  },
  quizOptionRight: { backgroundColor: ios.greenBg },
  quizOptionWrong: { backgroundColor: ios.redBg },
  quizOptionPressed: { backgroundColor: ios.fill },
  quizOptionText: { fontSize: 19, fontWeight: '500', color: ios.label },
  quizOptionTextIdle: { color: ios.tertiaryLabel },
  quizResultRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 6 },
  quizResult: { ...textStyle.subheadline, fontWeight: '600', color: ios.label, flex: 1 },
  quizScore: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: ios.separator, paddingTop: spacing.lg },
  notice: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  noticeBtn: { minHeight: 36, paddingHorizontal: spacing.lg, borderRadius: 18, backgroundColor: ios.tintBg, alignItems: 'center', justifyContent: 'center' },
  noticeBtnText: { ...textStyle.subheadline, fontWeight: '600', color: ios.tint },
  source: { fontSize: 14, lineHeight: 19, color: ios.secondaryLabel, textAlign: 'center', paddingHorizontal: spacing.lg },
  footer: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: spacing.xl, paddingTop: spacing.sm, paddingBottom: spacing.sm, gap: spacing.md },
});
