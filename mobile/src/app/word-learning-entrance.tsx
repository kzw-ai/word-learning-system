import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import Icon from '@/components/Icon';
import { LoadError, Loading } from '@/components/LoadState';
import MessageCard from '@/components/MessageCard';
import NavBar, { NavButton } from '@/components/NavBar';
import PrimaryButton from '@/components/PrimaryButton';
import Screen from '@/components/Screen';
import ScrollArea from '@/components/ScrollArea';
import SecondaryButton from '@/components/SecondaryButton';
import { authenticatedFetch, sendRecommendationFeedback } from '@/lib/authClient';
import { resumePosition, STUDY_STEPS, type UnfinishedWord } from '@/lib/resume';
import { formatReviewTime } from '@/lib/reviewTime';
import { fetchWord } from '@/lib/apiClient';
import { getLocal, setLocal } from '@/lib/storage';
import { isRealWordForm } from '@/lib/wordForm';
import { useLearningContext } from '@/context/LearningContext';
import { reviewedToday, todayReviewKey, useLearningSession } from '@/context/LearningSessionContext';
import { moduleRouteMap } from '@/hooks/useLearningNavigation';
import { useComprehensiveTracking } from '@/hooks/useTimeTracking';
import { hanzi, ios, MAX_SCALE, pinyinColor, spacing, textStyle, tidyText, useScale, warm } from '@/theme';
import { hapticSelection } from '@/lib/haptics';
import { addBackListener } from '@/lib/expiredPrompt';

const DEFAULT_WORD_ID = 1;
// 有到期复习时选了「学新词」：当天不再问（记日期，和今日复习用同一个日期口径）
const REVIEW_FIRST_SKIPPED_KEY = 'review-first-skipped';
// 单字词等读音最多这么久：取词慢的时候不能一直转圈、点不了
const READING_WAIT_MS = 2_500;

const learningOptions = [
  { value: 'A', module: 'character', path: '/character-learning', text: 'I’ve never seen this word.' },
  { value: 'B', module: 'word', path: '/word-learning', text: 'I’ve seen it, but I don’t know what it means.' },
  { value: 'C', module: 'collocation', path: '/collocation-learning', text: 'I know what it means, but not which words go with it.' },
  { value: 'D', module: 'sentence', path: '/sentence-learning', text: 'I know which words go with it, but I can’t use it in a sentence yet.' },
  { value: 'E', module: 'exercise', path: '/exercise', text: 'I can use it in a sentence.' },
];

export default function WordLearningEntrance() {
  const { userId } = useLearningContext();
  const { session, hydrated, updateSession } = useLearningSession();
  const [targetWord, setTargetWord] = useState<{ id: number; word: string; recommendationId?: number } | null>(null);
  // 推荐回来的就是学到一半的那个词：先问接着学还是从头来，不让人把刚做过的自评再做一遍（同网页）
  const [resume, setResume] = useState<UnfinishedWord | null>(null);
  const [startOver, setStartOver] = useState(false);
  const resuming = resume !== null && !startOver;
  const [loadedFor, setLoadedFor] = useState<string | null>(null);
  const [settled, setSettled] = useState(false);
  // 推荐接口失败：说明没取到，给「Try again」
  const [loadFailed, setLoadFailed] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const [selected, setSelected] = useState('');
  // 用户已经在这个词上手动选过：学习位置随后变了（服务器上的学习位置晚到）也不动这个选择，换了要问的词才重新预选（同网页）
  const pickedForRef = useRef<number | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [caughtUp, setCaughtUp] = useState<{ nextReviewAt: string | null } | null>(null);
  // 今天到期的词；null = 还没取到。存词号、显示时再去掉今天复习过的（同首页）
  const [dueIds, setDueIds] = useState<number[] | null>(null);
  const reviewedIds = reviewedToday(session);
  const dueCount = dueIds === null ? null : dueIds.filter(id => !reviewedIds.includes(id)).length;
  // 到期数没取到：新词都学完时不能说「全部完成」，请人自己去今日复习看
  const [dueFailed, setDueFailed] = useState(false);
  // 有到期复习时，先让学习者选「先复习」还是「学新词」；选过学新词的当天不再问。null = 还没从本机读出来
  const [reviewChoiceMade, setReviewChoiceMade] = useState<boolean | null>(null);
  useEffect(() => {
    let cancelled = false;
    getLocal(REVIEW_FIRST_SKIPPED_KEY).then(day => {
      if (!cancelled) setReviewChoiceMade(made => made ?? day === todayReviewKey());
    });
    return () => {
      cancelled = true;
    };
  }, []);
  // 小屏（iPhone SE）收紧词卡和选项行高：五个选项和 Continue 一屏放下
  const compact = useWindowDimensions().height < 700;
  const badge = 28 * useScale(MAX_SCALE.badge);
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
    setResume(null);
    setStartOver(false);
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
    setDueIds(null);
    setDueFailed(false);
    if (!userId) return;
    let cancelled = false;
    authenticatedFetch(`/api/review/user/${userId}/due?limit=200`)
      .then(resp => resp.json())
      .then(result => {
        if (cancelled) return;
        if (result?.success && Array.isArray(result.data)) setDueIds((result.data as { word_id: number }[]).map(r => r.word_id));
        else setDueFailed(true);
      })
      .catch(() => {
        // 取不到就不问先复习还是学新词，直接自评
        if (!cancelled) setDueFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [userId]);

  const { wordId: paramWordId } = useLocalSearchParams<{ wordId?: string }>();
  const passedWordId = Number(paramWordId) || null;

  const askedWordId = targetWord?.id ?? DEFAULT_WORD_ID;

  useEffect(() => {
    if (!userId || !hydrated) return;
    const requestUser = userId;
    setCaughtUp(null);
    setTargetWord(null);
    setResume(null);
    setStartOver(false);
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
        const { word_id, word, recommendationId, type, next_review_at, unfinished } = (result.success && result.data) || {};
        // 词形要有汉字（同网页）：推荐引擎不可用时的简化推荐以前会拿拼音当词形
        if (word_id && isRealWordForm(word)) {
          setTargetWord({ id: word_id, word, recommendationId });
          if (unfinished?.wordId === word_id && STUDY_STEPS.includes(unfinished.module)) setResume(unfinished);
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

  // 要问的词的拼音（只给有两个常用读音的单字词看）和有没有搭配（告诉学习者会从哪一步开始）。取不到就不显示
  const [askedWord, setAskedWord] = useState<{ id: number; reading: string | null; hasPhrases: boolean } | null>(null);
  const targetId = targetWord?.id;
  useEffect(() => {
    if (targetId === undefined) return;
    let cancelled = false;
    const waited = setTimeout(() => setAskedWord(known => (known?.id === targetId ? known : { id: targetId, reading: null, hasPhrases: true })), READING_WAIT_MS);
    fetchWord(targetId)
      .then(raw => ({ id: targetId, reading: raw.ambiguousReading ? raw.pinyin : null, hasPhrases: (raw.collocations ?? []).length > 0 }))
      .catch(() => ({ id: targetId, reading: null, hasPhrases: true }))
      .then(info => {
        if (!cancelled) setAskedWord(info);
      });
    return () => {
      cancelled = true;
      clearTimeout(waited);
    };
  }, [targetId]);
  const askedInfo = askedWord !== null && askedWord.id === targetId ? askedWord : null;
  const singleCharacter = targetWord !== null && Array.from(targetWord.word).length === 1;
  // 单字词等知道要不要带拼音了再显示：先显示字、再冒出拼音的话，手快的人已经按另一个读音选了
  const wordShown = targetWord !== null && (!singleCharacter || askedInfo !== null) ? targetWord : null;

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
    ready: settled && wordReadyForCurrentUser && !resuming,
  });

  const handleContinue = async () => {
    if (!selected || !targetWord || !wordShown || !wordReadyForCurrentUser || submitting) return;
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

  // 从今日复习进来（复习模式）本来就在复习，不再问。这个词已经选了档位（到期列表晚到）也不再问：
  // 选好了正要点 Continue，界面突然换成「先复习还是学新词」，接着按的就成了去复习
  // 到期的只有学到一半的这个词自己：接着学就是在练它，不另外问「先复习」（同首页）
  const onlyResumeDue = resuming && dueIds !== null && dueIds.every(id => id === resume.wordId || reviewedIds.includes(id));
  const askReviewFirst = reviewChoiceMade === false && !session.reviewMode && (dueCount ?? 0) > 0 && !submitting && !onlyResumeDue
    && !(selected !== '' && pickedForRef.current === askedWordId);
  // 到期数还没回来：先不给「Continue」，不然马上又换成「先复习还是接着学」，手快的点到的就是另一个按钮（同网页）
  const resumeWaiting = resuming && !session.reviewMode && (reviewChoiceMade === null || (!reviewChoiceMade && dueCount === null && !dueFailed));
  const leaveTo = (path: '/' | '/today-review' | '/learning-dashboard') => {
    leavingRef.current = true;
    router.replace(path);
  };
  const continueUnfinished = () => {
    if (!resume) return;
    leavingRef.current = true;
    sendRecommendationFeedback(userId, targetWord?.recommendationId ?? null, true, `${resume.module}:${resume.wordId}`);
    updateSession(resumePosition(resume));
    router.replace(moduleRouteMap[resume.module] as any);
  };
  // 直接开始第一个到期的词，不用在列表上再点一次（同首页的「Review 3 words」）
  const startReviews = () => {
    leavingRef.current = true;
    router.replace({ pathname: '/today-review', params: { next: '1' } });
  };
  const chooseReviewFirst = (choice: 'review' | 'new') => {
    tracking.trackEvent('review_first_choice', 'entrance', { choice, dueCount });
    if (choice === 'review') {
      startReviews();
      return;
    }
    void setLocal(REVIEW_FIRST_SKIPPED_KEY, todayReviewKey());
    setReviewChoiceMade(true);
    if (resuming) continueUnfinished();
  };
  const asking = !caughtUp && !askReviewFirst && !resuming;
  const dueWords = `${dueCount} ${dueCount === 1 ? 'word' : 'words'}`;
  const canChoose = wordReadyForCurrentUser && wordShown !== null && !submitting;
  // 选了以后从哪一步开始。没选时先说清为什么要问：不说的话，像是在考他。
  // 每一句在最窄的手机上都只占一行：选了以后变成两行的话，下面的选项会跳一下
  const startNote = {
    A: singleCharacter ? 'You’ll start with the word itself.' : 'You’ll start with the characters.',
    B: 'You’ll start with the word itself.',
    C: askedInfo?.hasPhrases === false ? 'You’ll skip to example sentences.' : 'You’ll skip to phrases.',
    D: 'You’ll skip to example sentences.',
    E: 'You’ll go straight to practice.',
  }[selected] ?? 'This decides where you start.';
  // 服务器排在现在、这里又没有到期的：是今天复习过的词，今天不再出现，下一次是明天。今晚才到期的别的词照写今天几点
  const nextReview = caughtUp?.nextReviewAt ? formatReviewTime(caughtUp.nextReviewAt).replace(/^now$/, 'tomorrow') : null;

  return (
    <Screen>
      <NavBar
        title={asking ? 'Self-check' : askReviewFirst ? 'Reviews due' : 'Learn'}
        // 左上角和后面各步一样回首页（以前是看板：新访客从首页来，点了却到一个全是 0 的页面）
        left={<NavButton label="Home" direction="back" onPress={() => leaveTo('/')} />}
        // 有到期的才放复习入口；正问着「先复习还是学新词」时不重复
        right={(dueCount ?? 0) > 0 && !askReviewFirst && !caughtUp ? (
          <NavButton label={`${dueCount} due`} direction="forward" onPress={() => leaveTo('/today-review')} accessibilityLabel={`Today’s review, ${dueCount} due`} />
        ) : null}
      />

      {caughtUp ? (
        <>
          <ScrollArea contentContainerStyle={styles.content}>
            {dueCount === null && !dueFailed ? (
              // 到期数还没回来：先不说「全部完成」
              <Loading>Checking what’s due…</Loading>
            ) : dueFailed || (dueCount ?? 0) > 0 ? (
              // 新词都学完了，但还有到期复习（或者没查到）：不能说「全部完成」，也不给一个已经过去的日期
              <MessageCard title="No new words left">
                {dueFailed
                  ? 'You’ve learned all the new words at this level. Check today’s review for words that are due.'
                  : `${dueWords} ${dueCount === 1 ? 'is' : 'are'} due for review today.`}
              </MessageCard>
            ) : (
              // 学完是成就：暖橙色图标
              <MessageCard icon={<Icon name="done" size={44} color={warm.icon} />} title="You’re all caught up">
                {nextReview ? `Your next review is ${nextReview}.` : 'There are no new words to learn right now.'}
              </MessageCard>
            )}
          </ScrollArea>
          <View style={styles.footer}>
            {dueCount === null && !dueFailed ? null : dueFailed || (dueCount ?? 0) > 0 ? (
              <PrimaryButton title={dueFailed ? 'Go to today’s review' : `Review ${dueWords}`} onPress={dueFailed ? () => leaveTo('/today-review') : startReviews} />
            ) : (
              <PrimaryButton title="See my progress" onPress={() => leaveTo('/learning-dashboard')} />
            )}
          </View>
        </>
      ) : askReviewFirst ? (
        // 开始新词前，有到期复习：让学习者选。建议先复习（快忘的时候复习效果最好），但不强制
        <>
          <ScrollArea contentContainerStyle={styles.content}>
            <MessageCard title={`${dueWords} ${dueCount === 1 ? 'is' : 'are'} due for review`}>
              {`Now is the best time to review ${dueCount === 1 ? 'it' : 'them'}, just before you’d forget.`}
            </MessageCard>
          </ScrollArea>
          <View style={[styles.footer, styles.footerStack]}>
            <PrimaryButton title="Review first" onPress={() => chooseReviewFirst('review')} />
            <SecondaryButton title={resuming ? `Continue ${resume.word}` : 'Learn a new word'} onPress={() => chooseReviewFirst('new')} />
          </View>
        </>
      ) : resumeWaiting ? (
        <View style={styles.content}>
          <Loading>Checking what’s due…</Loading>
        </View>
      ) : resuming ? (
        <>
          <ScrollArea contentContainerStyle={styles.content}>
            <MessageCard title={`You’re partway through ${resume.word}`}>
              Pick up where you left off, or start this word over.
            </MessageCard>
          </ScrollArea>
          <View style={[styles.footer, styles.footerStack]}>
            <PrimaryButton title="Continue" onPress={continueUnfinished} />
            <SecondaryButton title="Start over" onPress={() => setStartOver(true)} />
          </View>
        </>
      ) : loadFailed && !targetWord ? (
        // 没取到词：不留着问题和点不了的选项
        <View style={styles.content}>
          <LoadError title="Couldn’t load a new word" onRetry={() => setReloadKey(k => k + 1)} />
        </View>
      ) : (
        <>
          <ScrollArea contentContainerStyle={[styles.content, compact && styles.contentCompact]}>
            {/* 要自评的词是主角：黑色大字放在白卡中间 */}
            <View style={[styles.card, compact && styles.cardCompact]}>
              <Text style={styles.cardLabel}>New word</Text>
              {wordShown ? (
                <>
                  <Text
                    style={[styles.wordText, compact && styles.wordTextCompact]}
                    numberOfLines={1}
                    adjustsFontSizeToFit
                    minimumFontScale={0.5}
                    maxFontSizeMultiplier={MAX_SCALE.hero}
                    accessibilityLanguage="zh-CN"
                  >
                    {wordShown.word}
                  </Text>
                  {/* 有两个常用读音的字：说清问的是哪一个 */}
                  {askedInfo?.reading ? <Text style={styles.reading}>{askedInfo.reading}</Text> : null}
                </>
              ) : (
                // 推荐的词还没到：占住大字的高度转圈，不先画一个默认词再跳成别的
                <View style={[styles.wordPlaceholder, compact && styles.wordPlaceholderCompact]} accessible accessibilityLabel="Loading">
                  <ActivityIndicator color={ios.secondaryLabel} />
                </View>
              )}
              <Text style={styles.question} accessibilityRole="header" {...tidyText}>How well do you know this word?</Text>
              <Text style={styles.startNote} accessibilityLiveRegion="polite" {...tidyText}>{startNote}</Text>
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
                    disabled={!canChoose}
                    onPress={() => {
                      if (!canChoose || !targetWord) return;
                      hapticSelection();
                      pickedForRef.current = targetWord.id;
                      setSelected(option.value);
                    }}
                    accessibilityRole="radio"
                    accessibilityLabel={option.text}
                    accessibilityState={{ selected: active, disabled: !canChoose }}
                  >
                    <View style={[styles.optionBadge, { width: badge, height: badge, borderRadius: badge / 2 }, active && styles.optionBadgeActive]}>
                      <Text style={[styles.optionBadgeText, active && styles.optionBadgeTextActive]} maxFontSizeMultiplier={MAX_SCALE.badge}>{index + 1}</Text>
                    </View>
                    <Text style={styles.optionText} {...tidyText}>{option.text}</Text>
                  </Pressable>
                );
              })}
            </View>
          </ScrollArea>

          <View style={styles.footer}>
            <PrimaryButton title="Continue" onPress={handleContinue} disabled={!selected || !wordShown || !wordReadyForCurrentUser} loading={submitting} />
          </View>
        </>
      )}
    </Screen>
  );
}

const styles = StyleSheet.create({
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
  reading: { fontSize: 22, fontWeight: '500', color: pinyinColor, marginTop: -4 },
  question: { ...textStyle.headline, color: ios.label, textAlign: 'center' },
  startNote: { ...textStyle.subheadline, color: ios.secondaryLabel, textAlign: 'center', marginTop: -4 },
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
  optionBadge: { backgroundColor: ios.fill, alignItems: 'center', justifyContent: 'center' },
  optionBadgeActive: { backgroundColor: ios.tint },
  optionBadgeText: { fontSize: 15, fontWeight: '700', color: ios.secondaryLabel, fontVariant: ['tabular-nums'] },
  optionBadgeTextActive: { color: '#ffffff' },
  optionText: { flex: 1, ...textStyle.callout, fontWeight: '500', color: ios.label },
  footer: { paddingHorizontal: spacing.xl, paddingVertical: spacing.sm },
  footerStack: { gap: spacing.sm },
});
