// 源文件：pages/confusable-words.tsx（网页版）。RN 版：跳转用 router.replace，音频 M8 补。
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ComponentRef } from 'react';
import { ActivityIndicator, Alert, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import * as Crypto from 'expo-crypto';
import { authenticatedFetch } from '@/lib/authClient';
import { getActiveAuthUserId, getAuthEpoch, isAuthTransitioning } from '@/lib/authHeaders';
import { hapticError, hapticSuccess } from '@/lib/haptics';
import type { ConfusablePair, ContrastQuestion } from '@/lib/types';
import { afterWordRoute, useLearningSession } from '@/context/LearningSessionContext';
import { useLearningContext } from '@/context/LearningContext';
import { useTapSettle } from '@/hooks/useTapSettle';
import { useTimeTracking } from '@/hooks/useTimeTracking';
import AudioPlayer from '@/components/AudioPlayer';
import Icon from '@/components/Icon';
import NavBar, { NavButton, NavNote } from '@/components/NavBar';
import PrimaryButton from '@/components/PrimaryButton';
import Screen from '@/components/Screen';
import SecondaryButton from '@/components/SecondaryButton';
import SectionHeader from '@/components/SectionHeader';
import { activeNow } from '@/lib/activeClock';
import { announce } from '@/lib/announce';
import { definitionLine } from '@/lib/definition';
import { hanzi, ios, pinyinColor, spacing, textStyle, warm } from '@/theme';
import { addBackListener } from '@/lib/expiredPrompt';

// 辨析页的英文讲解比学习页长，两次操作之间最多算 180 秒有效时长
const CONTRAST_IDLE_CAP_SECONDS = 180;

// locked：两个词还没分别学到位（直接打开了辨析页），后端判了对错但不记这次作答（同网页）
type SaveState = 'saving' | 'saved' | 'failed' | 'stale' | 'locked';

// 每次作答一个编号，重试沿用同一个，后端据此去重
const newAttemptId = () => Crypto.randomUUID();

/** 辨析题：每题选一次，选完即把题号和所选答案交给后端判分记录（不计入论文表 4.2 的复习次数）。 */
function ContrastQuiz({
  pair,
  onReload,
  onUnsavedChange,
}: {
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
    };
  }, [onUnsavedChange]);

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
  const allSaved = questions.every((_, i) => saved[i] === 'saved');
  const anyStale = questions.some((_, i) => saved[i] === 'stale');
  const anyLocked = questions.some((_, i) => saved[i] === 'locked');
  const correct = questions.filter((_, i) => isRight(i)).length;

  return (
    <View style={styles.section}>
      <SectionHeader title="Check yourself" icon="quiz" />
      <View style={styles.card}>
        <Text style={styles.quizHint}>Choose the word that fits each sentence.</Text>
        {questions.map((q, i) => {
          const choice = picked[i];
          const answered = !!choice && saved[i] !== 'stale';
          return (
            <View key={i} style={[styles.quizQuestion, i > 0 && styles.quizDivider]}>
              <Text style={styles.quizStem}>{q.stem}</Text>
              <View style={styles.quizOptions}>
                {q.options.map(option => {
                  const state = !answered ? 'idle' : option === answerOf(i) ? 'right' : option === choice ? 'wrong' : 'idle';
                  return (
                    <Pressable
                      key={option}
                      style={[
                        styles.quizOption,
                        state === 'right' && styles.quizOptionRight,
                        state === 'wrong' && styles.quizOptionWrong,
                        answered && state === 'idle' && styles.quizOptionIdle,
                      ]}
                      disabled={!!choice}
                      onPress={() => choose(i, option)}
                      accessibilityRole="button"
                      accessibilityState={{ disabled: !!choice, selected: option === choice }}
                    >
                      <Text style={[styles.quizOptionText, answered && state === 'idle' && styles.quizOptionTextIdle]}>{option}</Text>
                      {state === 'right' && <Icon name="correct" size={18} color={ios.green} />}
                      {state === 'wrong' && <Icon name="wrong" size={18} color={ios.red} />}
                    </Pressable>
                  );
                })}
              </View>
              {/* 结果同练习页：颜色只在图标上，字是黑色 */}
              {answered && (
                <View style={styles.quizResultRow}>
                  <Icon name={isRight(i) ? 'correct' : 'wrong'} size={18} color={isRight(i) ? ios.green : ios.red} />
                  <Text style={styles.quizResult}>{isRight(i) ? 'Correct.' : `Not quite: the answer is ${answerOf(i)}.`}</Text>
                </View>
              )}
              {answered && q.explanation ? <Text style={styles.quizExplanation}>{q.explanation}</Text> : null}
              {saved[i] === 'stale' && (
                <View style={styles.quizFailRow}>
                  <Text style={[styles.textWarning, styles.flex]}>This question was updated.</Text>
                  <Pressable style={styles.retryBtn} onPress={onReload} accessibilityRole="button">
                    <Text style={styles.retryBtnText}>Reload</Text>
                  </Pressable>
                </View>
              )}
              {saved[i] === 'failed' && (
                <View style={styles.quizFailRow}>
                  <Text style={[styles.textWarning, styles.flex]}>Your answer wasn’t saved.</Text>
                  <Pressable style={styles.retryBtn} onPress={() => save(i, choice)} accessibilityRole="button">
                    <Text style={styles.retryBtnText}>Retry</Text>
                  </Pressable>
                </View>
              )}
            </View>
          );
        })}
        {allSaved && (
          <View style={styles.quizScoreRow}>
            {correct === questions.length && <Icon name="done" size={18} color={warm.icon} />}
            <Text style={styles.quizScore}>
              {correct} / {questions.length} correct
              {correct < questions.length ? '. This pair will come back next time you practise these words.' : '. Well done!'}
            </Text>
          </View>
        )}
        {anyLocked && (
          <Text style={styles.quizHint}>
            These answers don’t count yet. This check opens after you finish reviewing both words.
          </Text>
        )}
        {anyStale && (
          <View style={styles.quizFailRow}>
            <Text style={[styles.textWarning, styles.flex]}>Questions were updated. Reload to try again.</Text>
            <Pressable style={styles.retryBtn} onPress={onReload} accessibilityRole="button">
              <Text style={styles.retryBtnText}>Reload</Text>
            </Pressable>
          </View>
        )}
      </View>
    </View>
  );
}

/** 讲解里跟在词后面的 ✓、✗：绿、红色，和前一个字连着，不单独折到下一行（像在标后面的内容） */
const withMarks = (text: string) =>
  text.split(/(\s*[✓✔✗✘])/).map((piece, i) => {
    if (i % 2 === 0) return piece;
    const right = /[✓✔]/.test(piece);
    return (
      <Text key={i} style={right ? styles.markRight : styles.markWrong}>
        {`${/^\s/.test(piece) ? '\u00a0' : ''}${right ? '✓' : '✗'}`}
      </Text>
    );
  });

/** 讲解的正文：素材里一行一段；「·」「1.」开头的是列表，折行后和上一行的字对齐；「Collocations:」这类单独一行的是小标题（同网页） */
function BodyText({ children }: { children: string | null }) {
  return (
    <View style={styles.body}>
      {(children ?? '')
        .split('\n')
        .map(line => line.trim())
        .filter(Boolean)
        .map((line, i) => {
          const item = /^(·|\d+\.(?!\d))\s*(.+)$/.exec(line);
          if (item) {
            return (
              <View key={i} style={styles.bodyItem}>
                <Text style={[styles.bodyText, item[1] === '·' && styles.bodyBullet]}>{item[1] === '·' ? '•' : item[1]}</Text>
                <Text style={[styles.bodyText, styles.flex]}>{withMarks(item[2])}</Text>
              </View>
            );
          }
          const heading = line.length <= 30 && /[:：]$/.test(line);
          return (
            <Text key={i} style={[styles.bodyText, heading && styles.bodyHeading]} accessibilityRole={heading ? 'header' : undefined}>
              {withMarks(line)}
            </Text>
          );
        })}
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
            setError('Could not load this pair of words.');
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
        setError(data.error || 'Failed to load');
      }
    } catch {
      if (stale()) return;
      setError('Network error. Please try again later.');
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

  // 「看完整对比」换成 Done：连点两下时第二下不直接离开
  const settle = useTapSettle(showAnswer);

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

  const leaveToHome = useCallback(() => {
    confirmLeave(() => {
      if (session.reviewMode) updateSession({ reviewMode: null });
      router.replace('/');
    });
  }, [confirmLeave, session.reviewMode, updateSession]);

  const leaveToNextStep = useCallback(() => {
    confirmLeave(() => router.replace(afterWordRoute(session) as any));
  }, [confirmLeave, session]);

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

  const showComparison = () => {
    setShowAnswer(true);
    if (currentPair) trackEvent('contrast_expand', String(currentPair.id));
  };

  const handleNext = () => {
    if (currentIndex < pairs.length - 1) {
      const next = currentIndex + 1;
      confirmLeave(() => {
        setCurrentIndex(next);
        setShowAnswer(false);
      });
    }
  };

  const handlePrevious = () => {
    if (currentIndex > 0) {
      const previous = currentIndex - 1;
      confirmLeave(() => {
        setCurrentIndex(previous);
        setShowAnswer(false);
      });
    }
  };

  if (loading) {
    return (
      <Screen>
        {/* 弱网下可能要等很久：加载中也能离开（iOS 关了边缘右滑返回） */}
        <NavBar title="Easily confused" left={<NavButton label="Home" direction="back" onPress={leaveToHome} />} />
        <View style={styles.centerPane}>
          <ActivityIndicator color={ios.secondaryLabel} />
          <Text style={styles.muted}>Loading easily confused words…</Text>
        </View>
      </Screen>
    );
  }

  if (error) {
    return (
      <Screen>
        <NavBar title="Easily confused" left={<NavButton label="Home" direction="back" onPress={leaveToHome} />} />
        <View style={styles.centerPane}>
          <Text style={styles.error}>{error}</Text>
          <SecondaryButton title="Retry" onPress={() => void loadConfusablePairs(keepPairRef.current)} style={styles.retryWide} />
        </View>
      </Screen>
    );
  }

  if (!currentPair) {
    return (
      <Screen>
        <NavBar title="Easily confused" left={<NavButton label="Home" direction="back" onPress={leaveToHome} />} />
        <View style={styles.centerPane}>
          <Text style={styles.muted}>No easily confused words yet</Text>
          <SecondaryButton title="Retry" onPress={() => void loadConfusablePairs(keepPairRef.current)} style={styles.retryWide} />
        </View>
      </Screen>
    );
  }

  const words = [currentPair.word1, currentPair.word2];

  return (
    <Screen>
      <NavBar
        title="Easily confused"
        left={<NavButton label="Home" direction="back" onPress={leaveToHome} />}
        right={
          !fromExercise && pairs.length > 1 ? (
            <NavNote accessibilityLabel={`Pair ${currentIndex + 1} of ${pairs.length}`}>
              {currentIndex + 1} of {pairs.length}
            </NavNote>
          ) : null
        }
      />

      <ScrollView ref={scrollRef} style={styles.flex} contentContainerStyle={styles.content}>
        {/* 两个词并排，同样的白卡、同样的黑字（不用两种颜色区分，免得颜色带上对错的意思） */}
        <View style={styles.compareRow}>
          {words.map((w, i) => (
            <View key={`${currentPair.id}-${i}`} style={styles.wordCard}>
              <View style={styles.wordHanziRow}>
                <Text style={styles.wordHanzi} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.6}>
                  {w.hanzi ?? w.pinyin}
                </Text>
                <AudioPlayer text={w.hanzi ?? w.pinyin} audioUrl={w.audio || undefined} language="zh-CN" />
              </View>
              {w.hanzi ? <Text style={styles.wordPinyin}>{w.pinyin}</Text> : null}
              <Text style={styles.wordDef}>{definitionLine(w.definition)}</Text>
            </View>
          ))}
        </View>

        <View style={styles.section}>
          <SectionHeader title="Why they get mixed up" icon="reason" />
          <View style={styles.card}>
            <BodyText>{currentPair.reason}</BodyText>
          </View>
        </View>

        {showAnswer && (
          <>
            <View style={styles.section}>
              <SectionHeader title="The difference" icon="difference" />
              <View style={styles.card}>
                <BodyText>{currentPair.difference}</BodyText>
              </View>
            </View>

            {currentPair.examples ? (
              <View style={styles.section}>
                <SectionHeader title="Example sentences" icon="examples" />
                <View style={styles.card}>
                  {currentPair.examples
                    .split('\n')
                    .map(line => line.trim())
                    .filter(Boolean)
                    .map((line, i) => {
                      const okMatch = /^[✓✔]\s*(.+)$/.exec(line);
                      const badMatch = /^[✗✘×✕Xx]\s+(.+)$/.exec(line);
                      if (okMatch || badMatch) {
                        const isOk = Boolean(okMatch);
                        const content = okMatch ? okMatch[1] : badMatch![1];
                        return (
                          // 图标不出声：对错写进读屏标签
                          <View
                            key={i}
                            style={[styles.exampleRow, i > 0 && styles.exampleRowDivider]}
                            accessible
                            accessibilityLabel={`${isOk ? 'Right' : 'Wrong'}: ${content}`}
                          >
                            <View style={styles.exampleIcon}>
                              <Icon name={isOk ? 'correct' : 'wrong'} size={18} color={isOk ? ios.green : ios.red} />
                            </View>
                            <Text style={styles.exampleLineText}>{content}</Text>
                          </View>
                        );
                      }
                      return (
                        <Text key={i} style={styles.exampleText}>
                          {line}
                        </Text>
                      );
                    })}
                </View>
              </View>
            ) : null}

            {currentPair.tips ? (
              <View style={styles.section}>
                <SectionHeader title="Memory tip" icon="tip" />
                <View style={styles.card}>
                  <BodyText>{currentPair.tips}</BodyText>
                </View>
              </View>
            ) : null}

            <ContrastQuiz
              key={`${userId}-${currentPair.id}`}
              pair={currentPair}
              onReload={() => confirmLeave(() => void loadConfusablePairs(currentPair.id))}
              onUnsavedChange={noteQuizUnsaved}
            />
          </>
        )}

        <Text style={styles.difficulty} accessibilityLabel={`Difficulty ${currentPair.difficulty_level}`}>
          Difficulty {'★'.repeat(currentPair.difficulty_level)}
        </Text>
      </ScrollView>

      {/* 底栏：一个主按钮（没展开时是「See the full comparison」，展开后从练习进来的是「Done」），上一对、下一对是单色文字按钮 */}
      <View style={styles.footer}>
        {!showAnswer ? (
          <PrimaryButton title="See the full comparison" onPress={showComparison} />
        ) : fromExercise ? (
          <PrimaryButton
            title={session.reviewMode ? 'Done · continue reviewing' : 'Done · see my progress'}
            onPress={settle(leaveToNextStep)}
          />
        ) : null}
        {/* 从练习流程进来时只专注当前这一对，不显示上一对/下一对避免把学习者带离主线 */}
        {((!fromExercise && pairs.length > 1) || (fromExercise && !showAnswer)) && (
          <View style={[styles.navRow, (fromExercise || pairs.length <= 1) && styles.navRowCenter]}>
            {!fromExercise && pairs.length > 1 && (
              <NavButton label="Previous" direction="back" onPress={handlePrevious} disabled={currentIndex === 0} accessibilityLabel="Previous pair" />
            )}
            {/* 从练习进来、还没展开：可以不看对比直接离开（同改版前的「Done」次要按钮） */}
            {fromExercise && !showAnswer && (
              <NavButton
                label="Skip"
                onPress={leaveToNextStep}
                accessibilityLabel={session.reviewMode ? 'Skip and continue reviewing' : 'Skip and see my progress'}
              />
            )}
            {!fromExercise && pairs.length > 1 && (
              <NavButton
                label="Next"
                direction="forward"
                onPress={handleNext}
                disabled={currentIndex === pairs.length - 1}
                accessibilityLabel="Next pair"
              />
            )}
          </View>
        )}
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  muted: { ...textStyle.subheadline, color: ios.secondaryLabel, textAlign: 'center' },
  error: { ...textStyle.subheadline, color: ios.red, textAlign: 'center' },
  retryWide: { alignSelf: 'stretch' },
  centerPane: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: spacing.xl, gap: spacing.lg },
  content: { paddingHorizontal: spacing.xl, paddingTop: spacing.md, paddingBottom: spacing.xl, gap: spacing.xl },
  section: { gap: spacing.sm },
  card: { backgroundColor: ios.surface, borderRadius: 16, padding: spacing.lg, gap: spacing.md },
  compareRow: { flexDirection: 'row', gap: spacing.md },
  wordCard: { flex: 1, backgroundColor: ios.surface, borderRadius: 16, padding: spacing.lg, gap: 4 },
  wordHanziRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: spacing.xs },
  wordHanzi: { fontSize: 30, color: ios.label, flexShrink: 1, ...hanzi },
  wordPinyin: { fontSize: 17, fontWeight: '500', color: pinyinColor },
  wordDef: { ...textStyle.subheadline, color: ios.secondaryLabel, marginTop: 2 },
  body: { gap: spacing.sm },
  bodyItem: { flexDirection: 'row', gap: spacing.sm },
  bodyBullet: { color: ios.secondaryLabel },
  bodyHeading: { fontWeight: '600', marginTop: spacing.xs },
  bodyText: { ...textStyle.callout, color: ios.label },
  markRight: { color: ios.green, fontWeight: '700' },
  markWrong: { color: ios.red, fontWeight: '700' },
  // 顶部对比大字保留文楷；例句、讲解与测验题干/选项统一用系统黑体，小字号扫读更干脆
  exampleText: { ...textStyle.body, lineHeight: 28, color: ios.label },
  exampleRow: { flexDirection: 'row', alignItems: 'flex-start', gap: spacing.sm },
  exampleRowDivider: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: ios.separator, paddingTop: spacing.md },
  exampleIcon: { paddingTop: 4 },
  exampleLineText: { flex: 1, ...textStyle.body, lineHeight: 26, color: ios.label },
  quizHint: { ...textStyle.subheadline, color: ios.secondaryLabel },
  quizQuestion: { gap: spacing.sm },
  quizDivider: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: ios.separator, paddingTop: spacing.md },
  quizStem: { ...textStyle.body, color: ios.label },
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
  quizOptionIdle: {},
  quizOptionText: { fontSize: 19, fontWeight: '500', color: ios.label },
  quizOptionTextIdle: { color: ios.tertiaryLabel },
  quizResultRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  quizResult: { ...textStyle.subheadline, fontWeight: '600', color: ios.label, flex: 1 },
  quizExplanation: { ...textStyle.subheadline, color: ios.secondaryLabel },
  textWarning: { ...textStyle.subheadline, color: ios.secondaryLabel },
  quizFailRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  retryBtn: { minHeight: 36, paddingHorizontal: spacing.lg, borderRadius: 18, backgroundColor: ios.tintBg, alignItems: 'center', justifyContent: 'center' },
  retryBtnText: { fontSize: 15, fontWeight: '600', color: ios.tint },
  quizScoreRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 6 },
  quizScore: { ...textStyle.subheadline, fontWeight: '600', color: ios.label, flex: 1 },
  difficulty: { ...textStyle.subheadline, color: ios.secondaryLabel, textAlign: 'center' },
  footer: { paddingHorizontal: spacing.xl, paddingTop: spacing.sm, paddingBottom: spacing.xs, gap: 2 },
  navRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  navRowCenter: { justifyContent: 'center' },
});
