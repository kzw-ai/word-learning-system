import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import Icon from '@/components/Icon';
import NavBar, { NavButton } from '@/components/NavBar';
import PrimaryButton from '@/components/PrimaryButton';
import Screen from '@/components/Screen';
import { authenticatedFetch, sendRecommendationFeedback } from '@/lib/authClient';
import { formatReviewTime } from '@/lib/reviewTime';
import { fetchWord } from '@/lib/apiClient';
import { isRealWordForm } from '@/lib/wordForm';
import { useLearningContext } from '@/context/LearningContext';
import { reviewedToday, useLearningSession } from '@/context/LearningSessionContext';
import { useComprehensiveTracking } from '@/hooks/useTimeTracking';
import { hanzi, ios, spacing, textStyle, warm } from '@/theme';
import { hapticSelection } from '@/lib/haptics';
import { addBackListener } from '@/lib/expiredPrompt';

const DEFAULT_WORD_ID = 1;

const learningOptions = [
  { value: 'A', module: 'character', path: '/character-learning', label: 'Characters', text: 'I have never seen this word.' },
  { value: 'B', module: 'word', path: '/word-learning', label: 'Word', text: 'I don’t know what it means.' },
  { value: 'C', module: 'collocation', path: '/collocation-learning', label: 'Phrases', text: 'I know what it means, but not which words go with it.' },
  { value: 'D', module: 'sentence', path: '/sentence-learning', label: 'Sentences', text: 'I know which words go with it, but I can’t use it in a sentence yet.' },
  { value: 'E', module: 'exercise', path: '/exercise', label: 'Practice', text: 'I can use it in a sentence.' },
];

export default function WordLearningEntrance() {
  const { userId } = useLearningContext();
  const { session, hydrated, updateSession } = useLearningSession();
  const [targetWord, setTargetWord] = useState<{ id: number; word: string; recommendationId?: number } | null>(null);
  const [loadedFor, setLoadedFor] = useState<string | null>(null);
  const [settled, setSettled] = useState(false);
  // 推荐接口失败：词卡里说明，底部主按钮换成「Try again」（以前停在默认词「发生」上，Continue 点了没反应）
  const [loadFailed, setLoadFailed] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const [selected, setSelected] = useState('');
  // 用户已经在这个词上手动选过：学习位置随后变了（服务器上的学习位置晚到）也不动这个选择，换了要问的词才重新预选（同网页）
  const pickedForRef = useRef<number | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [caughtUp, setCaughtUp] = useState<{ nextReviewAt: string | null } | null>(null);
  // 新词都学完了时还有几个到期复习（扣掉今天已复习的）：有的话不能说「全部完成」（同网页）。
  // 还在取、取不到时也不能说：不知道就按「没有新词了」说，给去今日复习的入口
  const [dueCount, setDueCount] = useState<number | 'loading' | 'failed'>('loading');
  // 小屏（iPhone SE）收紧词卡和选项行高：五个选项和 Continue 一屏放下
  const compact = useWindowDimensions().height < 700;
  const mountedRef = useRef(true);
  const leavingRef = useRef(false);
  const submitSeqRef = useRef(0);
  const userIdRef = useRef(userId);
  userIdRef.current = userId;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // 身份切换（例如 401 回落访客）时立即清空旧用户的推荐词、选择与提交锁，不等 hydrated，杜绝旧推荐词写给新身份
  useEffect(() => {
    submitSeqRef.current += 1;
    setSubmitting(false);
    setTargetWord(null);
    setCaughtUp(null);
    setLoadedFor(null);
    setSelected('');
    pickedForRef.current = null;
    setSettled(false);
    setLoadFailed(false);
  }, [userId]);

  // 页面重新获得焦点时复位「提交中」状态：防止上一轮 setSubmitting(true) 后跳转未完成，
  // 回来时按钮一直转圈、发不出请求（网页版换页整页重载，RN 不会）。
  useFocusEffect(
    useCallback(() => {
      leavingRef.current = false;
      setSubmitting(false);
      const sub = addBackListener(() => {
        leavingRef.current = true;
        router.replace('/');
        return true;
      });
      return () => sub.remove();
    }, [])
  );

  useEffect(() => {
    setDueCount('loading');
    if (!caughtUp || !userId) return;
    let cancelled = false;
    const requestUser = userId;
    authenticatedFetch(`/api/review/user/${requestUser}/due?limit=200`)
      .then(resp => resp.json())
      .then(result => {
        if (cancelled || userIdRef.current !== requestUser) return;
        if (!result?.success || !Array.isArray(result.data)) {
          setDueCount('failed');
          return;
        }
        const done = reviewedToday(session);
        setDueCount((result.data as { word_id: number }[]).filter(r => !done.includes(r.word_id)).length);
      })
      .catch(() => {
        if (!cancelled && userIdRef.current === requestUser) setDueCount('failed');
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [caughtUp, userId]);

  const { wordId: paramWordId } = useLocalSearchParams<{ wordId?: string }>();
  const passedWordId = Number(paramWordId) || null;

  const askedWordId = targetWord?.id ?? DEFAULT_WORD_ID;

  useEffect(() => {
    if (!userId || !hydrated) return;
    const requestUser = userId;
    setCaughtUp(null);
    setTargetWord(null);
    setLoadedFor(null);
    // 只有调用方明确把词传过来（地址带 wordId 且和会话一致）才复用，否则一律请求新词。
    // 不能「会话里有 wordId 就直接用」：学完一个词后会话里一直留着它，会把刚学完的词再问一遍。
    // 已有的词形要是真的汉字词形：以前可能把没有字表的词的占位文字（Word）写进了学习位置（同网页）
    if (passedWordId && session.wordId === passedWordId && isRealWordForm(session.word)) {
      setTargetWord({
        id: passedWordId,
        word: session.word,
        recommendationId: session.recommendationId ?? undefined,
      });
      setLoadedFor(requestUser);
      setSettled(true);
      return;
    }
    let cancelled = false;
    setSettled(false);
    setLoadFailed(false);
    // 学习位置里只有词号、没有词形（另一台设备只写了词号，跟到这里来的）：问的还是这个词，按词号取它，
    // 不另要一条推荐（会换成别的词）
    if (passedWordId && session.wordId === passedWordId) {
      const recommendationId = session.recommendationId ?? undefined;
      fetchWord(passedWordId)
        .then(raw => {
          if (cancelled || userIdRef.current !== requestUser) return;
          // 只认真的词形：没有字表的词，取词接口没有汉字，不能拿占位的英文当词问
          const word = raw.hanzi || (raw.characters ?? []).map(c => c.character).join('');
          if (isRealWordForm(word)) {
            setTargetWord({ id: passedWordId, word, recommendationId });
            setLoadedFor(requestUser);
          } else {
            setLoadFailed(true);
          }
        })
        .catch(() => {
          if (!cancelled && userIdRef.current === requestUser) setLoadFailed(true);
        })
        .finally(() => {
          if (!cancelled && userIdRef.current === requestUser) setSettled(true);
        });
      return () => {
        cancelled = true;
      };
    }
    // 请求推荐引擎（新词）；处理「全部学完」（all_caught_up）
    const context = encodeURIComponent(JSON.stringify({ new_only: true }));
    authenticatedFetch(`/api/adaptive/recommendation/${requestUser}?context=${context}`, { cache: 'no-cache' })
      .then(resp => resp.json())
      .then(result => {
        if (cancelled || userIdRef.current !== requestUser) return;
        const { word_id, word, recommendationId, type, next_review_at } = (result.success && result.data) || {};
        // 词形要有汉字（同网页）：推荐引擎不可用时的简化推荐以前会拿拼音当词形
        if (word_id && isRealWordForm(word)) {
          setTargetWord({ id: word_id, word, recommendationId });
          setLoadedFor(requestUser);
        } else if (type === 'all_caught_up') {
          setCaughtUp({ nextReviewAt: next_review_at ?? null });
          setLoadedFor(requestUser);
        } else {
          setLoadFailed(true);
        }
      })
      .catch(() => {
        if (!cancelled && userIdRef.current === requestUser) setLoadFailed(true);
      })
      .finally(() => {
        if (!cancelled && userIdRef.current === requestUser) setSettled(true);
      });
    return () => {
      cancelled = true;
    };
  }, [userId, hydrated, passedWordId, reloadKey]);

  const wordReadyForCurrentUser = hydrated && loadedFor === userId && Boolean(targetWord);

  useEffect(() => {
    if (!wordReadyForCurrentUser) {
      pickedForRef.current = null;
      setSelected('');
      return;
    }
    // 手选的是别的词（要问的词换过了）：那个选择对这个词不算
    if (pickedForRef.current !== null && pickedForRef.current !== askedWordId) pickedForRef.current = null;
    if (pickedForRef.current === askedWordId) return;
    setSelected(session.wordId === askedWordId ? session.vksLevel ?? '' : '');
  }, [wordReadyForCurrentUser, askedWordId, session.wordId, session.vksLevel]);

  const tracking = useComprehensiveTracking({
    userId,
    wordId: askedWordId,
    moduleType: 'entrance',
    sessionType: 'learning',
    ready: settled && wordReadyForCurrentUser,
  });

  const handleContinue = async () => {
    if (!selected || !targetWord || !wordReadyForCurrentUser || submitting) return;
    const opt = learningOptions.find(o => o.value === selected);
    if (!opt) return;
    const startUserId = userIdRef.current;
    const mySeq = ++submitSeqRef.current;
    setSubmitting(true);

    try {
      const resolvedWordId = targetWord.id;
      const resolvedWord = targetWord.word;
      // 单字词拆不出字：选 A 的也从词页开始（档位仍记 A）
      const singleChar = Array.from(resolvedWord).length === 1;
      const resolvedModule = singleChar && opt.module === 'character' ? 'word' : opt.module;
      const resolvedPath = singleChar && opt.module === 'character' ? '/word-learning' : opt.path;
      const recommendationId = targetWord.recommendationId ?? null;

      tracking.trackEvent('vks_test_complete', 'entrance', {
        selectedLevel: selected,
        resolvedModule,
        recommendationId,
        userId: startUserId,
      });
      // 不改追踪器的模块：这一节是自评，记成 entrance 到结束（目标页自己建会话）。以前改成下一步的模块，
      // 自评会话第一次没建成、结束时重建，就被记成了字页、搭配页（同网页）
      tracking.updateConfig({ wordId: resolvedWordId });
      sendRecommendationFeedback(startUserId, recommendationId, true, `${resolvedModule}:${resolvedWordId}`);

      updateSession({
        wordId: resolvedWordId,
        word: resolvedWord,
        module: resolvedModule,
        entryModule: resolvedModule,
        vksLevel: selected,
        recommendationId,
        reviewMode: null,
        lastUpdated: new Date().toISOString(),
      });

      await tracking.endSession(true);
      // 等待结束会话期间若用户已退回首页或切换了身份，不再强行跳回学习页
      if (!mountedRef.current || leavingRef.current || userIdRef.current !== startUserId || submitSeqRef.current !== mySeq) {
        return;
      }
      // replace 而不是 push：自评页是学习流程的入口，选完就替换成学习步骤，
      // 返回时回首页而不是卡在自评页（旧页面若留在栈里，提交中状态不会复位）。
      router.replace(resolvedPath as any);
    } finally {
      if (mountedRef.current && submitSeqRef.current === mySeq) {
        setSubmitting(false);
      }
    }
  };


  return (
    <Screen>
      <NavBar
        title="Self-check"
        left={
          <NavButton
            label="Dashboard"
            direction="back"
            onPress={() => {
              leavingRef.current = true;
              router.replace('/learning-dashboard');
            }}
          />
        }
        right={
          <NavButton
            label="Review"
            direction="forward"
            onPress={() => {
              leavingRef.current = true;
              router.replace('/today-review');
            }}
          />
        }
      />

      {caughtUp ? (
        <>
          <View style={[styles.content, styles.flex]}>
            {dueCount === 'loading' ? (
              <View style={styles.caughtUpCard}>
                <ActivityIndicator color={ios.secondaryLabel} />
              </View>
            ) : dueCount === 'failed' || dueCount > 0 ? (
              // 新词都学完了，但还有到期复习（或者没查到）：不能说「全部完成」，也不给一个已经过去的日期
              <View style={styles.caughtUpCard}>
                <Text style={styles.caughtUpTitle}>No new words left</Text>
                <Text style={styles.caughtUpText}>
                  {dueCount === 'failed'
                    ? 'You’ve learned all the new words at this level. Check today’s review for words that are due.'
                    : `${dueCount} ${dueCount === 1 ? 'word is' : 'words are'} due for review today.`}
                </Text>
              </View>
            ) : (
              <View style={styles.caughtUpCard}>
                {/* 学完是成就：暖橙色图标 */}
                <Icon name="done" size={44} color={warm.icon} />
                <Text style={styles.caughtUpTitle}>You’re all caught up</Text>
                <Text style={styles.caughtUpText}>
                  {/* 服务器排在现在、这里又没有到期的：是今天复习过的词，今天不再出现，下一次是明天。
                      今晚才到期的别的词照写今天几点（同网页） */}
                  {caughtUp.nextReviewAt
                    ? `Your next review is ${formatReviewTime(caughtUp.nextReviewAt).replace(/^now$/, 'tomorrow')}.`
                    : 'There are no new words to learn right now.'}
                </Text>
              </View>
            )}
          </View>
          <View style={styles.footer}>
            {dueCount === 'loading' ? null : dueCount === 'failed' ? (
              <PrimaryButton title="Go to today’s review" onPress={() => router.replace('/today-review')} />
            ) : dueCount > 0 ? (
              <PrimaryButton
                title={`Review ${dueCount} ${dueCount === 1 ? 'word' : 'words'}`}
                onPress={() => router.replace('/today-review')}
              />
            ) : (
              <PrimaryButton title="See my progress" onPress={() => router.replace('/learning-dashboard')} />
            )}
          </View>
        </>
      ) : loadFailed && !targetWord ? (
        // 没取到词：不留着问题和点不了的选项，只说原因，下面是 Try again
        <>
          <View style={styles.failedPane}>
            <View style={styles.failedRow} accessibilityRole="alert">
              <Icon name="warning" size={17} color={ios.red} />
              <Text style={styles.loadError}>Couldn’t load a new word. Check your connection and try again.</Text>
            </View>
          </View>
          <View style={styles.footer}>
            <PrimaryButton title="Try again" onPress={() => setReloadKey(k => k + 1)} />
          </View>
        </>
      ) : (
        <>
          <ScrollView style={styles.flex} contentContainerStyle={[styles.content, compact && styles.contentCompact]}>
            {/* 要自评的词是主角：黑色大字放在白卡中间 */}
            <View style={[styles.card, compact && styles.cardCompact]}>
              <Text style={styles.cardLabel}>New word</Text>
              {targetWord ? (
                <Text style={[styles.wordText, compact && styles.wordTextCompact]} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.5}>
                  {targetWord.word}
                </Text>
              ) : (
                // 推荐的词还没到：占住大字的高度转圈，不先画一个默认词再跳成别的
                <View style={[styles.wordPlaceholder, compact && styles.wordPlaceholderCompact]}>
                  <ActivityIndicator color={ios.secondaryLabel} />
                </View>
              )}
              <Text style={styles.question}>How well do you know this word?</Text>
            </View>

            {/* 五个选项带 1 到 5 序号，一眼看得出有几项；选中样式同练习题的选项 */}
            <View style={[styles.options, compact && styles.optionsCompact]} accessibilityRole="radiogroup">
              {learningOptions.map((option, index) => {
                const active = selected === option.value;
                return (
                  <Pressable
                    key={option.value}
                    style={[styles.option, compact && styles.optionCompact, active && styles.optionActive]}
                    // 词还没显示出来不能选：没看到词就选的档位，恰好推荐到默认词时会被当成对它的自评
                    // 正在提交时也不能改：显示的要和记下的是同一档
                    disabled={!wordReadyForCurrentUser || !targetWord || submitting}
                    onPress={() => {
                      if (!wordReadyForCurrentUser || !targetWord || submitting) return;
                      hapticSelection();
                      pickedForRef.current = targetWord.id;
                      setSelected(option.value);
                    }}
                    accessibilityRole="radio"
                    accessibilityState={{ selected: active, disabled: !wordReadyForCurrentUser || !targetWord || submitting }}
                  >
                    <View style={[styles.optionBadge, active && styles.optionBadgeActive]}>
                      <Text style={[styles.optionBadgeText, active && styles.optionBadgeTextActive]}>{index + 1}</Text>
                    </View>
                    <Text style={styles.optionText}>{option.text}</Text>
                  </Pressable>
                );
              })}
            </View>
          </ScrollView>

          <View style={styles.footer}>
            <PrimaryButton title="Continue" onPress={handleContinue} disabled={!selected || !wordReadyForCurrentUser} loading={submitting} />
          </View>
        </>
      )}
    </Screen>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  content: { paddingHorizontal: spacing.xl, paddingTop: spacing.lg, paddingBottom: spacing.lg, gap: spacing.lg },
  contentCompact: { paddingTop: spacing.sm, gap: spacing.md },
  card: {
    backgroundColor: ios.surface,
    borderRadius: 22,
    paddingVertical: spacing['2xl'],
    paddingHorizontal: spacing.xl,
    alignItems: 'center',
    gap: spacing.sm,
  },
  cardCompact: { paddingVertical: spacing.lg, gap: spacing.xs },
  cardLabel: { ...textStyle.subheadline, fontWeight: '600', color: ios.secondaryLabel },
  wordText: { fontSize: 56, lineHeight: 68, color: ios.label, ...hanzi },
  wordTextCompact: { fontSize: 44, lineHeight: 54 },
  wordPlaceholder: { height: 68, alignItems: 'center', justifyContent: 'center' },
  wordPlaceholderCompact: { height: 54 },
  failedPane: { flex: 1, alignItems: 'center', paddingHorizontal: spacing.xl, paddingTop: spacing.lg },
  failedRow: { flexDirection: 'row', alignItems: 'flex-start', gap: spacing.sm, maxWidth: 300 },
  loadError: { ...textStyle.subheadline, color: ios.red, flexShrink: 1 },
  question: { ...textStyle.headline, color: ios.label, textAlign: 'center' },
  caughtUpCard: {
    backgroundColor: ios.surface,
    borderRadius: 22,
    padding: spacing['2xl'],
    gap: spacing.sm,
    alignItems: 'center',
  },
  caughtUpTitle: { ...textStyle.title2, color: ios.label, marginTop: spacing.xs },
  caughtUpText: { ...textStyle.body, color: ios.secondaryLabel, textAlign: 'center' },
  options: { gap: spacing.sm },
  optionsCompact: { gap: 6 },
  // 所有选项都留 2pt 透明边框，选中时只换颜色，行高不跳（同练习页）
  option: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
    borderRadius: 16,
    borderWidth: 2,
    borderColor: 'transparent',
    backgroundColor: ios.surface,
    minHeight: 56,
  },
  optionCompact: { minHeight: 48, paddingVertical: spacing.sm },
  optionActive: { borderColor: ios.tint, backgroundColor: ios.tintBg },
  optionBadge: {
    width: 28,
    height: 28,
    borderRadius: 14,
    backgroundColor: ios.fill,
    alignItems: 'center',
    justifyContent: 'center',
  },
  optionBadgeActive: { backgroundColor: ios.tint },
  optionBadgeText: { fontSize: 15, fontWeight: '700', color: ios.secondaryLabel, fontVariant: ['tabular-nums'] },
  optionBadgeTextActive: { color: '#ffffff' },
  optionText: { flex: 1, ...textStyle.callout, fontWeight: '500', color: ios.label },
  footer: { paddingHorizontal: spacing.xl, paddingVertical: spacing.sm },
});
