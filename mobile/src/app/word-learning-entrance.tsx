import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { ActivityIndicator, StyleSheet, View } from 'react-native';
import Calendar from '@/components/Calendar';
import Icon from '@/components/Icon';
import { LoadError, Loading } from '@/components/LoadState';
import NavBar, { NavButton, NavIconButton } from '@/components/NavBar';
import NoticeLine from '@/components/NoticeLine';
import OptionTile from '@/components/OptionTile';
import PageTitle from '@/components/PageTitle';
import Panel from '@/components/Panel';
import PrimaryButton from '@/components/PrimaryButton';
import Screen from '@/components/Screen';
import SecondaryButton from '@/components/SecondaryButton';
import Text from '@/components/Text';
import WordTiles from '@/components/WordTiles';
import { withZh } from '@/components/Zh';
import { authenticatedFetch, sendRecommendationFeedback } from '@/lib/authClient';
import { resumePosition, STUDY_STEPS, type UnfinishedWord } from '@/lib/resume';
import { formatReviewTime, reviewMillis } from '@/lib/reviewTime';
import { fetchWord } from '@/lib/apiClient';
import { getLocal, setLocal } from '@/lib/storage';
import type { FinishedLevel } from '@/lib/types';
import { isRealWordForm } from '@/lib/wordForm';
import { useLearningContext } from '@/context/LearningContext';
import { todayReviewKey, useLearningSession } from '@/context/LearningSessionContext';
import { useLatestState } from '@/hooks/useLatestState';
import { useReaderFocus } from '@/hooks/useReaderFocus';
import { finishedTitle, LEVEL_NOT_SAVED, startLevelLabel, useLevelUp } from '@/hooks/useHskLevel';
import { moduleRouteMap, skipsCharacterPage } from '@/hooks/useLearningNavigation';
import { questionsLeftText, useRoundProgress } from '@/hooks/useRoundProgress';
import { useComprehensiveTracking } from '@/hooks/useTimeTracking';
import { GUTTER, ios, MAX_SCALE, radius, textStyle, tidyText, useBigText, useScreenClass, useTextScale, warm, zhFont } from '@/theme';
import { addBackListener } from '@/lib/expiredPrompt';

const DEFAULT_WORD_ID = 1;
// 有到期复习时选了「学新词」：当天不再问（记日期，和今日复习用同一个日期口径）
const REVIEW_FIRST_SKIPPED_KEY = 'review-first-skipped';
// 画板里一次最多摆几个到期的词，再多的只说还有几个
const DUE_SHOWN = 6;
// 学到一半的词停在哪一步（同网页，和各页的标题对得上）
const STEP_NAMES: Record<string, string> = { character: 'Characters', word: 'Word', collocation: 'Phrases', sentence: 'Sentences', exercise: 'Practice' };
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
  // 点 Continue 时从 ref 读当时最新的（见 useLatestState）
  const [selected, setSelected, selectedRef] = useLatestState('');
  // 用户已经在这个词上手动选过：学习位置随后变了（服务器上的学习位置晚到）也不动这个选择，换了要问的词才重新预选（同网页）
  const pickedForRef = useRef<number | null>(null);
  const [submitting, setSubmitting, submittingRef] = useLatestState(false);
  const [caughtUp, setCaughtUp] = useState<{ nextReviewAt: string | null; finished: FinishedLevel | null } | null>(null);
  const { levelUp, saving: levelSaving, failed: levelFailed } = useLevelUp(userId);
  // 今天到期的词；null = 还没取到。全部存着、显示时再去掉今天复习过的（同首页）
  const [allDue, setAllDue] = useState<{ word_id: number; word: string }[] | null>(null);
  // 没做完的一轮里剩下的词也算（答过题的已经不在服务器的列表上），同首页
  const { openRound, stillDue } = useRoundProgress(userId, session);
  const due = allDue === null ? null : stillDue(allDue.map(({ word_id: id }) => id)).map(id => ({
    word_id: id,
    word: openRound?.words.find(({ wordId }) => wordId === id)?.word ?? allDue.find(({ word_id: wordId }) => wordId === id)?.word ?? '',
  }));
  const dueCount = due === null ? null : due.length;
  // 往后要复习的日子（UTC 时间，同一个接口给的），都学完了的时候画在日历上
  const [upcoming, setUpcoming] = useState<string[]>([]);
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
  const { short, usable, width } = useScreenClass();
  const scale = useTextScale(textStyle.body.fontSize);
  const noteScale = useTextScale(22);
  const bigText = useBigText();
  // 问题页的画板有多高，田字格按它定
  const [panelHeight, setPanelHeight] = useState(176);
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
  }, [userId, setSelected, setSubmitting]);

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
    }, [setSubmitting])
  );

  useEffect(() => {
    setAllDue(null);
    setUpcoming([]);
    setDueFailed(false);
    if (!userId) return;
    let cancelled = false;
    authenticatedFetch(`/api/review/user/${userId}/due?limit=200`)
      .then(resp => resp.json())
      .then(result => {
        if (cancelled) return;
        if (result?.success && Array.isArray(result.data)) {
          setAllDue(result.data);
          setUpcoming(result.calendar?.upcoming ?? []);
        } else {
          setDueFailed(true);
        }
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
        const { word_id, word, recommendationId, type, next_review_at, unfinished, finishedLevel } = (result.success && result.data) || {};
        // 词形要有汉字（同网页）：推荐引擎不可用时的简化推荐以前会拿拼音当词形
        if (word_id && isRealWordForm(word)) {
          setTargetWord({ id: word_id, word, recommendationId });
          if (unfinished?.wordId === word_id && STUDY_STEPS.includes(unfinished.module)) setResume(unfinished);
          setLoadedFor(requestUser);
        } else if (type === 'all_caught_up') {
          setCaughtUp({ nextReviewAt: next_review_at ?? null, finished: finishedLevel ?? null });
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

  // 要问的词的拼音（只给有两个常用读音的单字词看）、有没有搭配、有没有字页（告诉学习者会从哪一步开始）。取不到就不显示
  const [askedWord, setAskedWord] = useState<{ id: number; reading: string | null; notMeaning?: string | null; hasPhrases: boolean; hasCharacterPage?: boolean } | null>(null);
  const targetId = targetWord?.id;
  useEffect(() => {
    if (targetId === undefined) return;
    let cancelled = false;
    const waited = setTimeout(() => setAskedWord(known => (known?.id === targetId ? known : { id: targetId, reading: null, hasPhrases: true })), READING_WAIT_MS);
    fetchWord(targetId)
      .then(raw => ({ id: targetId, reading: raw.ambiguousReading ? raw.pinyin : null, notMeaning: raw.notMeaning, hasPhrases: (raw.collocations ?? []).length > 0, hasCharacterPage: !skipsCharacterPage(raw) }))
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
  }, [wordReadyForCurrentUser, askedWordId, session.wordId, session.vksLevel, setSelected]);

  const tracking = useComprehensiveTracking({
    userId,
    wordId: askedWordId,
    moduleType: 'entrance',
    sessionType: 'learning',
    ready: settled && wordReadyForCurrentUser && !resuming,
  });

  const handleContinue = async () => {
    const level = selectedRef.current;
    if (!level || !targetWord || !wordShown || !wordReadyForCurrentUser || submittingRef.current) return;
    const opt = learningOptions.find(o => o.value === level);
    if (!opt) return;
    const startUserId = userIdRef.current;
    const mySeq = ++submitSeqRef.current;
    setSubmitting(true);

    try {
      const resolvedWordId = targetWord.id;
      const resolvedWord = targetWord.word;
      // 单字词拆不出字：选 A 的也从词页开始（档位仍记 A）。一、二级的单字词有字页，字全学过的词没有；
      // 词的数据没取到时不知道有没有，按几个字猜（猜错了字页自己会转到词页）
      const skipCharacters = askedInfo?.id === resolvedWordId && askedInfo.hasCharacterPage !== undefined
        ? !askedInfo.hasCharacterPage
        : Array.from(resolvedWord).length === 1;
      const skipped = skipCharacters && opt.module === 'character';
      const resolvedModule = skipped ? 'word' : opt.module;
      const resolvedPath = skipped ? '/word-learning' : opt.path;
      const recommendationId = targetWord.recommendationId ?? null;

      tracking.trackEvent('vks_test_complete', 'entrance', {
        selectedLevel: level,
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
        vksLevel: level,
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
  const onlyResumeDue = resuming && due !== null && due.every(({ word_id: id }) => id === resume.wordId);
  const askReviewFirst = reviewChoiceMade === false && !session.reviewMode && (dueCount ?? 0) > 0 && !submitting && !onlyResumeDue
    && !(selected !== '' && pickedForRef.current === askedWordId);
  // 到期数还没回来：先不给「Continue」，不然马上又换成「先复习还是接着学」，手快的点到的就是另一个按钮（同网页）
  const resumeWaiting = resuming && !session.reviewMode && (reviewChoiceMade === null || (!reviewChoiceMade && dueCount === null && !dueFailed));
  const leaveTo = (path: '/' | '/today-review' | '/learning-dashboard' | '/review') => {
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
  const chooseReviewFirst = (choice: 'review' | 'new') => {
    tracking.trackEvent('review_first_choice', 'entrance', { choice, dueCount });
    if (choice === 'review') {
      leaveTo('/review');
      return;
    }
    void setLocal(REVIEW_FIRST_SKIPPED_KEY, todayReviewKey());
    setReviewChoiceMade(true);
    if (resuming) continueUnfinished();
  };
  const dueWords = `${dueCount} ${dueCount === 1 ? 'word' : 'words'}`;
  const dueForms = (due ?? []).map(({ word }) => word);
  const canChoose = wordReadyForCurrentUser && wordShown !== null && !submitting;
  // 选了以后从哪一步开始。没选时先说清为什么要问：不说的话，像是在考他。
  // 每一句在最窄的手机上都只占一行：选了以后变成两行的话，下面的选项会跳一下
  const startNote = {
    // 几个字的词：字是不是都学过了要等词的数据，没到以前先不说，免得说了又改
    A: singleCharacter ? (askedInfo?.hasCharacterPage ? 'You’ll start with the character.' : 'You’ll start with the word itself.')
      : askedInfo === null ? undefined : askedInfo.hasCharacterPage === false ? 'You’ll start with the word itself.' : 'You’ll start with the characters.',
    B: 'You’ll start with the word itself.',
    C: askedInfo?.hasPhrases === false ? 'You’ll skip to example sentences.' : 'You’ll skip to phrases.',
    D: 'You’ll skip to example sentences.',
    E: 'You’ll go straight to practice.',
  }[selected] ?? 'This decides where you start.';

  // 现在问的是哪一件事：换了就把读屏焦点移到那一屏的标题
  const asking = caughtUp || resumeWaiting ? null : askReviewFirst ? 'review-first' : resuming ? 'resume' : wordShown ? `word:${wordShown.id}` : null;
  const heading = useReaderFocus(asking);

  const nav = (
    <NavBar
      // 左上角和后面各步一样回首页（以前是看板：新访客从首页来，点了却到一个全是 0 的页面）
      left={<NavIconButton kind="close" label="Back to home" onPress={() => leaveTo('/')} />}
      // 有到期的才放复习入口；正问着「先复习还是学新词」时不重复
      right={(dueCount ?? 0) > 0 && !askReviewFirst && !caughtUp ? (
        <NavButton label={`${dueCount} due`} onPress={() => leaveTo('/today-review')} accessibilityLabel={`Today’s review, ${dueCount} due`} />
      ) : null}
    />
  );

  if (caughtUp) {
    const count = dueCount ?? 0;
    // 到期数还没回来：先不说「全部完成」
    const checking = dueCount === null && !dueFailed;
    // 服务器排在现在、这里又没有到期的：是今天复习过的词，今天不再出现，下一次是明天。今晚才到期的别的词照写今天几点
    const nextReview = caughtUp.nextReviewAt ? formatReviewTime(caughtUp.nextReviewAt).replace(/^now$/, 'tomorrow') : null;
    const today = new Date();
    const tomorrow = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1);
    // 日历上圈出要复习的日子，最早从明天算起（理由同上）
    const reviewDays = [caughtUp.nextReviewAt, ...upcoming].map(reviewMillis)
      .filter((at): at is number => at !== null).map(at => new Date(Math.max(at, tomorrow.getTime())));
    // 只有一两句话、没有词和日历可放的：居中
    const plain = !checking && count === 0 && (dueFailed || !caughtUp.nextReviewAt);
    // 这一级学完了：接着去下一级，存好等级就在这一页问那一级的第一个词。存着的时候离开了、换了账号就不管了
    const { finished } = caughtUp;
    const startNextLevel = async () => {
      if (finished && await levelUp(finished) && mountedRef.current && !leavingRef.current && userIdRef.current === userId) setReloadKey(k => k + 1);
    };
    const notSaved = finished && levelFailed ? <NoticeLine>{LEVEL_NOT_SAVED}</NoticeLine> : null;
    return (
      <Screen
        nav={nav}
        center={plain}
        style={checking && styles.fill}
        footer={checking ? undefined : count > 0 || dueFailed ? (
          <View style={styles.actions}>
            {notSaved}
            <PrimaryButton title={openRound ? 'Continue your review' : count > 0 ? `Review ${dueWords}` : 'Go to today’s review'} onPress={() => leaveTo(count > 0 ? '/review' : '/today-review')} />
            {finished && <SecondaryButton title={startLevelLabel(finished)} loading={levelSaving} onPress={() => void startNextLevel()} />}
          </View>
        ) : finished ? (
          <View style={styles.actions}>
            {notSaved}
            <PrimaryButton title={startLevelLabel(finished)} loading={levelSaving} onPress={() => void startNextLevel()} />
            <SecondaryButton title="See my progress" onPress={() => leaveTo('/learning-dashboard')} />
          </View>
        ) : (
          // 不能停在这里没路走：去看板看进度
          <PrimaryButton title="See my progress" onPress={() => leaveTo('/learning-dashboard')} />
        )}
      >
        {checking ? (
          <Loading>Checking what’s due…</Loading>
        ) : count > 0 || dueFailed ? (
          // 新词都学完了，但还有到期复习（或者没查到）：不能说「全部完成」，也不给一个已经过去的日期
          <View>
            <PageTitle
              sub={count > 0
                ? `${dueWords} ${count === 1 ? 'is' : 'are'} due for review today.`
                : 'You’ve learned all the new words at this level. Check today’s review for words that are due.'}
            >
              {finished ? finishedTitle(finished) : 'No new words left'}
            </PageTitle>
            {count > 0 && <DueWords words={dueForms} />}
          </View>
        ) : (
          <View style={plain && styles.center}>
            {/* 学完是成就：暖橙色图标 */}
            <Icon name="done" size={48} color={warm.icon} />
            {/* 学完一级的标题有两行：图标居中时字也居中 */}
            <PageTitle center={plain && finished !== null} style={styles.doneTitle} sub={nextReview ? `Your next review is ${nextReview}.` : finished ? `HSK\u00a0${finished.next} is next.` : 'There are no new words to learn right now.'}>
              {finished ? finishedTitle(finished) : 'You’re all caught up'}
            </PageTitle>
            {!plain && (
              <Panel style={[styles.calendar, short && styles.calendarShort]}>
                <Calendar weeks={3} today={today} next={reviewDays} label={`Next review ${nextReview}`} />
              </Panel>
            )}
          </View>
        )}
      </Screen>
    );
  }

  // 开始新词前，有到期复习：让学习者选。建议先复习（快忘的时候复习效果最好），但不强制
  if (askReviewFirst) {
    return (
      <Screen
        nav={nav}
        footer={
          <View style={styles.actions}>
            <PrimaryButton title={openRound ? 'Continue your review' : 'Review first'} onPress={() => chooseReviewFirst('review')} />
            <SecondaryButton title={resuming ? `Continue ${resume.word}` : 'Learn a new word'} onPress={() => chooseReviewFirst('new')} />
          </View>
        }
      >
        <PageTitle ref={heading} sub={openRound ? questionsLeftText(openRound) : `Now is the best time to review ${dueCount === 1 ? 'it' : 'them'}, just before you’d forget.`}>
          {`${dueWords} ${dueCount === 1 ? 'is' : 'are'} due for review`}
        </PageTitle>
        <DueWords words={dueForms} />
      </Screen>
    );
  }

  if (resumeWaiting) return <Screen nav={nav} style={styles.fill}><Loading>Checking what’s due…</Loading></Screen>;

  if (resuming) {
    return (
      <Screen
        nav={nav}
        footer={
          <View style={styles.actions}>
            <PrimaryButton title="Continue" onPress={continueUnfinished} />
            <SecondaryButton title="Start over" onPress={() => setStartOver(true)} />
          </View>
        }
      >
        <PageTitle ref={heading} sub="Pick up where you left off, or start this word over.">
          {/* 「一」自己先换行：断在它前面的话，垫的底会切成两截 */}
          {resume.word === '一' ? withZh('You’re partway\nthrough 一') : `You’re partway through ${resume.word}`}
        </PageTitle>
        <WordPanel>
          <WordTiles word={resume.word} max={short ? 88 : 128} />
          <Text style={styles.onBrand}>Next: {STEP_NAMES[resume.module]}</Text>
        </WordPanel>
      </Screen>
    );
  }

  // 没取到词：不留着问题和点不了的选项
  if (loadFailed && !targetWord) return <Screen nav={nav}><LoadError title="Couldn’t load a new word" onRetry={() => setReloadKey(k => k + 1)} /></Screen>;

  // 矮屏上再收紧一档（开了放大显示的小手机、系统字号调大的小手机）：标题、说明、选项的字小一点，五个选项不用滚就看得到，
  // 字太大放不下时也要露出下一项的上半截，不然像是只有四项
  // 田字格旁边的「Not “go over”」「A different word」占多宽，连同中间空的 20：两个字的词格子要让出来，不然说明挤成一个字母一行。字号调大时一起变宽
  const noteRoom = askedInfo?.notMeaning ? 20 + Math.ceil(128 * Math.min(noteScale, MAX_SCALE.hero)) : 0;
  // 大字号加窄屏，并排的话一格不到 56，要认的词比选项的字还小：说明放到词下面
  const noteBelow = noteRoom > 0 && bigText && (width - GUTTER * 4 - noteRoom) / Array.from(wordShown?.word ?? '').length < 56;
  const tight = usable / Math.max(1, scale) < 594 && (short || scale > 1.05);
  const waiting = wordShown === null;
  const lineHeight = tight ? 19 : short ? 21 : 23;
  return (
    <Screen
      nav={nav}
      footer={<PrimaryButton title="Continue" onPress={handleContinue} disabled={!selected || !wordShown || !wordReadyForCurrentUser} decides loading={submitting} />}
    >
      <View style={short ? styles.questionShort : styles.question}>
        <Text ref={heading} style={[styles.title, short && styles.titleShort, tight && styles.titleTight]} accessibilityRole="header" {...tidyText}>How well do you know this word?</Text>
        <Text style={[styles.startNote, tight && styles.startNoteTight]} accessibilityLiveRegion="polite" {...tidyText}>{startNote}</Text>
      </View>
      {/* 剩下的高度由画板（92 到 176）和选项分，都有余了才在下面留白。要自评的词是主角：田字格按画板多高定，92 高时一格 72，176 高时 128 */}
      <Panel tone="brand" style={[styles.word, noteBelow && styles.wordStacked]} onLayout={event => setPanelHeight(event.nativeEvent.layout.height)}>
        {wordShown ? (
          <>
            <WordTiles word={wordShown.word} max={noteBelow ? 80 : Math.min(128, Math.round((panelHeight + 16) / 1.5))} room={noteRoom && !noteBelow ? width - GUTTER * 4 - noteRoom : undefined} />
            {/* 有两个常用读音的字：说清问的是哪一个 */}
            {askedInfo?.reading ? <Text style={[styles.reading, short && styles.readingShort]} maxFontSizeMultiplier={MAX_SCALE.hero}>{askedInfo.reading}</Text> : null}
            {/* 写法、读音都和学过的另一个词一样（会：can、meeting）：不说的话会按学过的那个自评，直接进练习，第一题就错 */}
            {askedInfo?.notMeaning ? (
              <View style={[styles.another, noteBelow && styles.center]}>
                <Text style={[styles.not, short && styles.notShort]} maxFontSizeMultiplier={MAX_SCALE.hero}>Not {`“${askedInfo.notMeaning}”`.replace(/ /g, '\u00a0')}</Text>
                <Text style={styles.notNote} maxFontSizeMultiplier={MAX_SCALE.hero}>A different word</Text>
              </View>
            ) : null}
          </>
        ) : (
          // 推荐的词还没到：转圈，不先画一个默认词再跳成别的
          <View accessible accessibilityLabel="Loading"><ActivityIndicator size="large" color={ios.surface} /></View>
        )}
      </Panel>
      {/* 认识程度由浅到深（论文表 4.2 的五个档位）。系统字号调大时不限高，可以滚 */}
      <View style={[styles.options, short && styles.optionsShort, scale > 1.05 && styles.optionsFree]} accessibilityRole="radiogroup">
        {learningOptions.map(option => (
          <OptionTile
            key={option.value}
            long
            // 词还没显示出来不能选：没看到词就选的档位，恰好推荐到默认词时会被当成对它的自评
            // 正在提交时也不能改：显示的要和记下的是同一档
            state={waiting ? 'dimmed' : selected === option.value ? 'picked' : 'idle'}
            disabled={!canChoose}
            // 都按两行字留高度：一行的、两行的一样高
            minHeight={Math.max(44, Math.ceil(2 * lineHeight * scale) + 5)}
            style={styles.option}
            faceStyle={styles.optionFace}
            textStyle={[styles.optionText, { fontSize: tight ? 15 : short ? 16 : 17, lineHeight }]}
            onPress={() => {
              if (!canChoose || !targetWord || submittingRef.current) return;
              pickedForRef.current = targetWord.id;
              setSelected(option.value);
            }}
          >
            {option.text}
          </OptionTile>
        ))}
      </View>
    </Screen>
  );
}

/** 问题页以外的深蓝画板：高度跟内容走 */
function WordPanel({ children }: { children: ReactNode }) {
  const { short } = useScreenClass();
  return <Panel tone="brand" style={[styles.wordPanel, short && styles.wordPanelShort]}>{children}</Panel>;
}

/** 今天到期的词，放在深蓝画板里：一个词用田字格；几个词是认读的，用白底黑体小块排成几行 */
function DueWords({ words }: { words: string[] }) {
  const { short } = useScreenClass();
  const more = words.length - DUE_SHOWN;
  return (
    <WordPanel>
      {words.length === 1 ? <WordTiles word={words[0]} max={short ? 88 : 128} /> : (
        // 四个词排成两行两个，不是三个加一个
        <View style={[styles.dueWords, words.length === 4 && styles.dueFour]}>
          {words.slice(0, DUE_SHOWN).map((word, i) => (
            <Text key={i} style={[styles.dueWord, short && styles.dueWordShort]} maxFontSizeMultiplier={MAX_SCALE.hero} accessibilityLanguage="zh-CN">{word}</Text>
          ))}
        </View>
      )}
      {more > 0 && <Text style={styles.onBrand}>and {more} more</Text>}
    </WordPanel>
  );
}

const styles = StyleSheet.create({
  fill: { flexGrow: 1 },
  actions: { gap: 10 },
  center: { alignItems: 'center' },
  doneTitle: { marginTop: 12 },
  calendar: { marginTop: 20, paddingHorizontal: 12, paddingVertical: 20 },
  calendarShort: { marginTop: 12, paddingVertical: 12 },
  question: { marginBottom: 12, gap: 6 },
  questionShort: { marginBottom: 8, gap: 4 },
  title: textStyle.title,
  titleShort: { fontSize: 25, lineHeight: 30 },
  titleTight: { fontSize: 20, lineHeight: 25 },
  startNote: { ...textStyle.body, color: ios.secondary },
  startNoteTight: { fontSize: 15, lineHeight: 21 },
  word: { flexGrow: 3, minHeight: 92, maxHeight: 176, paddingHorizontal: 20, paddingVertical: 10, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 20 },
  // 高度跟内容走，不分剩下的高度：格子的大小也不看画板多高
  wordStacked: { flexGrow: 0, maxHeight: 5000, paddingVertical: 16, flexDirection: 'column', gap: 8 },
  reading: { fontSize: 32, lineHeight: 40, fontWeight: '600', color: ios.surface },
  readingShort: { fontSize: 28, lineHeight: 35 },
  another: { flexShrink: 1 },
  not: { fontSize: 22, lineHeight: 29, fontWeight: '600', color: ios.surface },
  notShort: { fontSize: 20, lineHeight: 26 },
  notNote: { fontSize: 15, lineHeight: 21, color: ios.surface },
  options: { flexGrow: 2, maxHeight: 330, marginTop: 12, gap: 10 },
  optionsShort: { maxHeight: 297, marginTop: 8, gap: 6 },
  // 写成 undefined 的话，开着这一页调大系统字号时（iPhone 当场就变）原来的上限还在，后两个选项滑不到
  optionsFree: { maxHeight: 5000 },
  option: { flexGrow: 1 },
  optionFace: { paddingVertical: 2 },
  optionText: { ...textStyle.body, fontWeight: '500' },
  wordPanel: { marginTop: 20, paddingHorizontal: 20, paddingVertical: 24, alignItems: 'center', gap: 16 },
  wordPanelShort: { marginTop: 12, paddingVertical: 16, gap: 12 },
  onBrand: { ...textStyle.body, fontWeight: '500', color: ios.surface, textAlign: 'center' },
  dueWords: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: 10 },
  dueFour: { maxWidth: 260 },
  dueWord: { ...zhFont(500), fontSize: 28, lineHeight: 36, paddingHorizontal: 16, paddingVertical: 7, borderRadius: radius.chip, overflow: 'hidden', backgroundColor: ios.surface },
  dueWordShort: { fontSize: 24, lineHeight: 30, paddingHorizontal: 14, paddingVertical: 6 },
});
