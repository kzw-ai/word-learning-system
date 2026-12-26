import { router, useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useRef, useState, type ComponentRef } from 'react';
import { Alert, Keyboard, ScrollView, TextInput, View } from 'react-native';
import { fetchWordExercises } from '@/lib/apiClient';
import { authenticatedFetch, authenticatedGet } from '@/lib/authClient';
import { hapticError, hapticSuccess, hapticWarning } from '@/lib/haptics';
import type { Stroke } from '@/lib/handwriting';
import { activeNow } from '@/lib/activeClock';
import { isRealWordForm } from '@/lib/wordForm';
import { describeHandwriting, gradeTyped, gradeWritten, needsHanzi, newAttemptId, prefetchWriting, SHOWN_ANSWER, writtenAnswerText, type WrittenGrade } from '@/lib/exercise/answers';
import { isAnswerable } from '@/lib/exercise/answerable';
import { preferredFillMode, rememberFillMode } from '@/lib/exercise/fillMode';
import { endFirstPractice, isFirstPractice, startFirstPractice } from '@/lib/exercise/firstPractice';
import { asksForPart, asPractice, fillPinyin, isBeginnerQuestion, isExtraType, isRightChoice, mixedChoices, partAnswerText, prefetchPart, withChoices } from '@/lib/exercise/kinds';
import { arrangedTiles, orderQuestion, orderText, type Slot } from '@/lib/exercise/order';
import { answerSentence, sentenceToSay, shuffled, type FillMode, type RoundQuestion } from '@/lib/exercise/questions';
import { goQuiet, isQuiet } from '@/lib/exercise/quiet';
import type { WroteInstead } from '@/lib/exercise/soundAlikes';
import { reviewedInRounds, stillToReview, unfinishedRound } from '@/lib/reviewRound';
import type { ExerciseData } from '@/lib/timeTracker';
import AgainOrContinue from '@/components/exercise/AgainOrContinue';
import AnswerSheet from '@/components/exercise/AnswerSheet';
import FillAnswer from '@/components/exercise/FillAnswer';
import OptionGrid from '@/components/exercise/OptionGrid';
import { wrongOption } from '@/components/exercise/OptionNote';
import OrderCard from '@/components/exercise/OrderCard';
import PartQuestion, { wrongPart } from '@/components/exercise/PartQuestion';
import { usePartData, useStrokes } from '@/components/exercise/PartStem';
import PracticeNav from '@/components/exercise/PracticeNav';
import PracticeSummary, { type PracticeResult } from '@/components/exercise/PracticeSummary';
import QuestionCard from '@/components/exercise/QuestionCard';
import TextButton from '@/components/exercise/TextButton';
import { useShowWhole } from '@/components/exercise/useShowWhole';
import NavBar, { NavIconButton } from '@/components/NavBar';
import type { QuestionState } from '@/components/PracticeBar';
import PrimaryButton from '@/components/PrimaryButton';
import Screen from '@/components/Screen';
import { LoadError, Loading } from '@/components/LoadState';
import { ListenStem } from '@/components/review/ExtraStem';
import NoticeLine, { InfoLine } from '@/components/NoticeLine';
import NoWordNotice from '@/components/NoWordNotice';
import { useLearningContext } from '@/context/LearningContext';
import { reviewedToday, todayReviewKey, useFollowingAway, useLearningSession, useStudyingMark } from '@/context/LearningSessionContext';
import { useComprehensiveTracking } from '@/hooks/useTimeTracking';
import { useTapSettle } from '@/hooks/useTapSettle';
import { useLatestState } from '@/hooks/useLatestState';
import { penSettled } from '@/components/HandwritingPad';
import { useWordData } from '@/hooks/useWordData';
import { addBackListener, isExpiredPromptVisible } from '@/lib/expiredPrompt';
import { flushOutbox, recordOutcome } from '@/lib/answerOutbox';
import { useScreenClass } from '@/theme';

const DEFAULT_WORD_ID = 1;

const DEFAULT_WORD_NAME = '发生';

// 小结里要查的（下次复习、本级进度、还剩几个到期）最多等这么久：查得慢就不显示那一行，不让 Continue 一直转圈（同网页）
const SUMMARY_WAIT_MS = 3_000;
// 作答传不上之后多久内的新作答不逐题重试（见 lastRecordFailAtRef）
const RECORD_RETRY_GAP_MS = 15_000;

/** 这个词排好的下次复习时间，没练过的是 null；查不到、等太久是 undefined */
const fetchNextReview = async (userId: string, wordId: number): Promise<string | null | undefined> => {
  const rows = await Promise.race([
    authenticatedFetch(`/api/analytics/user/${userId}/progress`).then(r => r.json()).then(r => (r?.success && Array.isArray(r.data) ? r.data : undefined)).catch(() => undefined),
    new Promise<undefined>(resolve => { setTimeout(() => resolve(undefined), SUMMARY_WAIT_MS); }),
  ]);
  return rows && ((rows.find((item: { wordId?: number; nextReview?: string | null }) => item.wordId === wordId)?.nextReview as string | null | undefined) ?? null);
};

interface WordSummary extends PracticeResult {
  /** 做完时是不是在复习：离开时会清掉复习模式，跳转途中按钮不跟着换 */
  reviewing: boolean;
  /** 哪天记成复习过了（不是复习、没记就是 null）：那天的复习列表里不再有它，过了那天又会出现 */
  hiddenOn: string | null;
}

export default function Exercise() {
  const { userId } = useLearningContext();
  const { session, hydrated, restored, serverStateLoaded, updateSession, noteUserActivity } = useLearningSession();
  // 取题回来时服务器的学习位置返回了没有（见各学习页：没返回就不记位置，免得盖过另一台设备上的新进度）
  const serverStateLoadedRef = useRef(serverStateLoaded);
  serverStateLoadedRef.current = serverStateLoaded;
  // 没有学习词时不拿 1 号词顶上：登录失效退回访客、新设备还没取回学习位置时，那样会给这个身份
  // 出 1 号词的题，还把它写进学习进度（和服务器上的真实位置）。等恢复完，仍没有就提示回首页
  const wordId = session.wordId;
  // 另一台设备换了个还没自评的新词，正把这一页带去自评页：这期间不给新词取题，Check 也点不了（同网页）
  const followingAway = useFollowingAway(wordId, 'exercise');
  // 取题的 effect 只在换词、换身份时重跑：用 ref 读，免得同一个词被带去别的步骤时把正在做的一轮清掉
  const followingAwayRef = useRef(followingAway);
  followingAwayRef.current = followingAway;
  const deferredFetchRef = useRef(false);
  // 取题接口按这个词的字拼出的词形：学习位置里的词形可能是空的（服务器换了词却没带词形），以它为准
  const [loadedWord, setLoadedWord] = useState<{ wordId: number; word: string; pinyin: string; definition: string } | null>(null);
  const loaded = loadedWord && loadedWord.wordId === wordId ? loadedWord : null;
  const wordLabel = loaded?.word ?? session.word ?? DEFAULT_WORD_NAME;
  const { word } = useWordData({ initialWordId: wordId });
  // 词条没取到时用取题接口给的：补部件的题面要写拼音和意思
  const definition = word?.definition ?? loaded?.definition ?? '';

  const exitRoute = session.reviewMode ? '/today-review' : '/';
  const leavingRef = useRef(false);

  const scrollRef = useRef<ComponentRef<typeof ScrollView>>(null);
  const [questions, setQuestions] = useState<RoundQuestion[]>([]);
  // 原始题数：一轮最后追加「再考一遍」的题时，用来区分原轮与再考轮
  const [baseCount, setBaseCount] = useState(0);
  const [index, setIndex] = useState(0);
  // 作答用到的几样都带 ref：点 Check、改选、撤销时从 ref 读当时最新的（见 useLatestState）
  const [selected, setSelected, selectedRef] = useLatestState('');
  const [fillAnswer, setFillAnswer, fillAnswerRef] = useLatestState('');
  // 作答方式：savedMode 是自己选过的（没选过手写）；modeNow 只管这一道：补部件改成手写，取不到笔画、没法判手写改成打字
  const [savedMode, setSavedMode, savedModeRef] = useLatestState<FillMode>(preferredFillMode);
  const [modeNow, setModeNow, modeNowRef] = useLatestState<FillMode | null>(null);
  const fillMode = modeNow ?? savedMode;
  // 连词成句：排好的词块（options 里的第几块），和中间拿走留下的空位
  const [placed, setPlaced, placedRef] = useLatestState<Slot[]>([]);
  // 补部件的字形题改成了手写（只管这一道）：学习者自己改的，或者部件画不出来（partsFailed，说一声）
  const [writeInstead, setWriteInstead, writeInsteadRef] = useLatestState(false);
  const [partsFailed, setPartsFailed] = useState(false);
  // 听音题的录音放不出来、去掉了：在接下来那道题下面说一声
  const [skippedAudio, setSkippedAudio] = useState(false);
  // 以前练过这个词（一、二级）：写字题默写。第一次练习照着描
  const [practised, setPractised] = useState(false);
  // 打字只打了拼音（或汉字里还夹着拼音）就点了 Check：不判分，提示要打汉字。记下是哪串字，改了就收起提示
  const [rejectedText, setRejectedText] = useState<string | null>(null);
  const fillInputRef = useRef<ComponentRef<typeof TextInput>>(null);
  // 取不到答案字的笔画数据、没法判手写：这道题先改打字（modeNow）并说明原因；换下一题回到手写（同网页）
  const [writeUnavailable, setWriteUnavailable] = useState(false);
  const [handStrokes, setHandStrokes, handStrokesRef] = useLatestState<Stroke[]>([]);
  const [writing, setWriting, writingRef] = useLatestState(false);
  const [inputFocused, setInputFocused] = useState(false);
  // 自己点了 Type instead 或 Type it again：输入框一出来就聚焦、弹出键盘。只管这一次，下一题不自己弹
  const [openKeyboard, setOpenKeyboard] = useState(false);
  const [showFeedback, setShowFeedback, showFeedbackRef] = useLatestState(false);
  const [isCorrect, setIsCorrect] = useState(false);
  // 答错再练（对齐网页版）：选择题第一次选错先划掉这一项再选一次；填字题写错可照着再写一遍；
  // 第一次就答错的题记进 repeatQueueRef，一轮最后再考一次（选项打乱顺序）
  const [eliminated, setEliminated, eliminatedRef] = useLatestState<string[]>([]);
  const [copyMode, setCopyMode, copyModeRef] = useLatestState(false);
  // 手写判错时说清楚差在哪；writtenInstead：写成了读音相同、样子相近的另一个字
  const [handwritingHint, setHandwritingHint] = useState<string | null>(null);
  const [writtenInstead, setWrittenInstead] = useState<WroteInstead | null>(null);
  const attemptsRef = useRef<Record<string, number>>({});
  const repeatQueueRef = useRef<RoundQuestion[]>([]);
  const firstTryRef = useRef<(boolean | undefined)[]>([]);
  // 基础轮每题进度条的状态（按 originIndex 存）：答对绿、答错红；再考答对后红条修成绿条
  const [results, setResults] = useState<(boolean | undefined)[]>([]);
  // 连续答对计数（按实际作答顺序）
  const [streak, setStreak] = useState(0);
  // 学完本词后的小结卡
  const [summary, setSummary] = useState<WordSummary | null>(null);
  const [finishing, setFinishing] = useState(false);
  const finishingRef = useRef(false);
  const [submitting, setSubmitting] = useState(false);
  const submittingRef = useRef(false);
  const submitSeqRef = useRef(0);
  const [roundId, setRoundId] = useState(0);
  const roundIdRef = useRef(0);
  roundIdRef.current = roundId;
  // 哪一轮做完了（收尾时作答都已存上）：卸载时按它决定这节会话算不算做完
  const roundDoneRef = useRef<number | null>(null);
  // 哪一轮有作答被服务器明确拒收（不再重试，但没存上）：这一轮不按做完结束，也不记成今天复习过
  const rejectedRoundRef = useRef<number | null>(null);
  const mountedRef = useRef(true);
  const userIdRef = useRef(userId);
  userIdRef.current = userId;
  const pendingRecordRef = useRef<Promise<void>>(Promise.resolve());
  // 这一轮还在路上的作答（已排进发送队列、还没有结果）：退出时按 attemptId 问一下后台补传是不是已经存上了。
  // 每轮换一个新集合（换身份、换词、重新取题）：旧一轮的由它自己的集合收尾，不算进新一轮
  const inFlightRecordsRef = useRef(new Set<ExerciseData>());
  // 发送队列属于哪个身份：换了身份从头排（旧身份的作答不再发，新身份的不用等它们的请求超时）
  const chainOwnerRef = useRef(userId);
  // 这一轮最后一次作答是哪天（复习日）：收尾拖过了午夜（切到后台过夜）时，不能把昨天的复习记成今天复习过
  const lastAnswerDayRef = useRef<string | null>(null);
  const failedRecordsRef = useRef<ExerciseData[]>([]);
  // 已经写进本机待传队列的作答：离开页面也不会丢，之后自动补传
  const keptRecordsRef = useRef(new WeakSet<ExerciseData>());
  // 最近一次传不上的时刻：之后 RECORD_RETRY_GAP_MS 内的新作答不逐题重试前面没存上的（弱网下每次要等到超时，
  // 一题等一次，最后点 Continue 要等几分钟），直接排在它们后面；收尾时照常统一再试
  const lastRecordFailAtRef = useRef(0);
  // 这道题已经填了答案还没判（hasAnswer 在下面才算出来，用 ref 给上面的登记读）
  const answerPendingRef = useRef(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  // 又没存上时提示的文字不变：换一个新的，读屏器才会再念一遍
  const [saveFailures, setSaveFailures] = useState(0);
  const [loading, setLoading] = useState(true);
  // 页面上的题目、小结、错误属于哪个身份、哪个词。切换身份后到取题 effect 清掉旧状态之前，
  // 旧身份的题不能拿来建会话，旧的小结、错误页也不能闪出来
  const ownerKey = `${userId}:${wordId ?? ''}`;
  const [stateOwner, setStateOwner] = useState<string | null>(null);
  const stateIsCurrent = stateOwner === ownerKey;
  // 题目显示出来了：登记「正在学」（服务器位置重试才到、又是另一个词时，不把做到一半的练习换掉）。做完停在小结页也算。
  // 切到后台久了也还算的：停在小结页、有作答没存上、正在提交或收尾、这道题已经填了答案还没判（换词都会丢掉）
  useStudyingMark(stateIsCurrent && questions.length > 0 && wordId ? wordId : null,
    () => Boolean(summary) || failedRecordsRef.current.length > 0 || inFlightRecordsRef.current.size > 0
      || submittingRef.current || finishingRef.current || answerPendingRef.current
      // 这一轮有作答被明确拒收：要学习者看到说明（离开时的提示或小结）才算完，另一台设备换了词也不直接换掉
      || rejectedRoundRef.current === roundIdRef.current);

  const requestExit = useCallback(() => {
    // 页面上的状态还是上一个身份（或上一个词）的：刚换了身份、新状态还没恢复好（最长 3 秒）。
    // 那些作答不属于现在的学习者，也不会因为离开而丢（在上一个身份的本机队列里），直接离开
    if (!stateIsCurrent) {
      leavingRef.current = true;
      router.replace(exitRoute);
      return;
    }
    // 后台补传已经有了结论的（网络恢复后传上了、被明确拒收）先对账：不然传上了还提示「没存上」
    const owner = userIdRef.current;
    const outcomeOf = (rec: ExerciseData) => (owner && rec.attemptId ? recordOutcome(owner, rec.attemptId) : undefined);
    if (failedRecordsRef.current.length > 0) {
      failedRecordsRef.current = failedRecordsRef.current.filter(rec => {
        const outcome = outcomeOf(rec);
        if (outcome === 'rejected') rejectedRoundRef.current = roundIdRef.current;
        return !outcome;
      });
    }
    // 这一轮还在路上的：原请求慢、后台补传先拿到了答复的不算没存上（原请求的结果回来时自己会再记）
    const inFlightUnsettled: ExerciseData[] = [];
    for (const rec of inFlightRecordsRef.current) {
      const outcome = outcomeOf(rec);
      if (outcome === 'rejected') rejectedRoundRef.current = roundIdRef.current;
      if (!outcome) inFlightUnsettled.push(rec);
    }
    // 收尾（点了 Continue）本身不算：它重传的作答还在上面两项里，作答都有了结论以后只剩查辨析、结束会话，离开不丢作答
    const hasPendingOrUnsaved =
      failedRecordsRef.current.length > 0 ||
      inFlightUnsettled.length > 0 ||
      submittingRef.current;
    // 没存上的都已经留在本机、会自动补传：照实说，不吓人。正在判分的这一题还没记下来，仍然会丢
    const allKept = !submittingRef.current
      && [...failedRecordsRef.current, ...inFlightUnsettled].every(rec => keptRecordsRef.current.has(rec));
    // 有作答被服务器明确拒收（重试也存不上）：小结出来之前离开的，离开前说一次（小结里也是这么说的）
    const rejected = rejectedRoundRef.current === roundIdRef.current;
    if (!hasPendingOrUnsaved && rejected && !summary) {
      Alert.alert(
        'Some answers weren’t saved',
        'Some of your answers couldn’t be saved, so this word isn’t marked as done. It will come up again.',
        [
          { text: 'Stay', style: 'cancel' },
          {
            text: 'Leave',
            onPress: () => {
              leavingRef.current = true;
              router.replace(exitRoute);
            },
          },
        ]
      );
      return;
    }
    if (hasPendingOrUnsaved && !summary) {
      Alert.alert(
        allKept ? 'Answers not uploaded yet' : 'Unsaved answers',
        allKept
          ? 'Some of your answers haven’t been uploaded yet. They’re kept on this device and will upload on their own.'
          : 'Some answers are still saving or haven’t been saved yet. If you leave now, they may be lost.',
        [
          { text: 'Stay', style: 'cancel' },
          {
            text: allKept ? 'Leave' : 'Leave anyway',
            style: allKept ? 'default' : 'destructive',
            onPress: () => {
              leavingRef.current = true;
              router.replace(exitRoute);
            },
          },
        ]
      );
      return;
    }
    leavingRef.current = true;
    router.replace(exitRoute);
  }, [exitRoute, summary, stateIsCurrent]);

  // 安卓返回键退出练习（复习回待复习列表，普通学习回首页；有未保存作答时弹确认）
  useFocusEffect(
    useCallback(() => {
      leavingRef.current = false;
      const sub = addBackListener(() => {
        requestExit();
        return true;
      });
      return () => sub.remove();
    }, [requestExit])
  );
  const [error, setError] = useState<string | null>(null);
  // 出错页点「Try again」时加一，重新取题
  const [reloadKey, setReloadKey] = useState(0);

  // 结果面板不能盖住选项：矮屏上实在放不下时，内容滚到刚好露出选项（见 AnswerSheet）
  const { short } = useScreenClass();
  const optionsRef = useRef<ComponentRef<typeof View>>(null);
  const padRef = useRef<ComponentRef<typeof View>>(null);
  const scrollYRef = useRef(0);

  const current = questions[index] ?? null;
  const isRepeat = baseCount > 0 && index >= baseCount;
  // 界面上怎么出：补部件、连词成句、听音都照选择题排；补部件的字形题，选的是部件，不写字
  const asPart = current !== null && asksForPart(current, writeInstead);
  const practice = current && asPractice(current, writeInstead);
  const ordering = current?.order;
  const listening = current?.type === 'listen';
  const isFill = current?.type === 'fill_word' && !asPart;
  const isWriting = isFill && fillMode === 'write';
  const beginner = current !== null && isBeginnerQuestion(current);
  // 一、二级的词。释义题上看不出来，看整套题
  const beginnerWord = questions.some(isBeginnerQuestion);
  // 一、二级第一次练习的写字题照着描：字只在字页上看过一遍，这是第一次动笔。复习、以前练过的默写。笔画取不到就画不出来，也默写
  const wantsTrace = isWriting && beginner && !session.reviewMode && !practised;
  const traced = useStrokes(wantsTrace && current ? [current.correctAnswer] : []);
  // 部件刚等过、没等到（partsFailed）：不再对着空格子等一遍
  const tracing = wantsTrace && (Boolean(traced.data) || !(traced.failed || partsFailed));
  const parts = usePartData(asPart ? current?.part : undefined);
  // 手写要用的笔画先取着，点 Check 时不用等。补部件改成手写时再取一次：刚才没取到的重新取
  useEffect(() => {
    if (current?.type === 'fill_word') prefetchWriting(current);
  }, [current, writeInstead]);

  const tracking = useComprehensiveTracking({
    userId,
    // 没有学习词时没有题，ready 为 false，追踪器不会建；这里的占位值不会被用到
    wordId: wordId ?? DEFAULT_WORD_ID,
    moduleType: 'exercise',
    sessionType: 'exercise',
    initialLevel: session.wordId === wordId ? session.vksLevel ?? undefined : undefined,
    recommendationId: session.wordId === wordId ? session.recommendationId ?? undefined : undefined,
    // 要有学习词：身份刚切换时题目还是上一轮的、学习词已经没了，不能拿占位词建会话
    ready: hydrated && restored && Boolean(wordId) && questions.length > 0 && stateIsCurrent,
    // 这一轮做完（收尾时作答都存上了）才算做完：只答了几道就离开、有作答没存上（含正在存的）都不算。
    // 以前卸载一律按做完结束
    isComplete: () =>
      roundDoneRef.current === roundIdRef.current
      && rejectedRoundRef.current !== roundIdRef.current
      && failedRecordsRef.current.length === 0
      && inFlightRecordsRef.current.size === 0,
  });

  // 进练习页先把这个身份没传上的旧作答补传一次：旧的先到服务器，新一轮的作答尽量不抢在它们前面
  // （后端按会话建立的先后定哪节排复习，旧会话要是这时才建，就会排在新会话后面）
  useEffect(() => {
    if (userId) void flushOutbox(userId);
  }, [userId]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // 清掉这道题的作答和反馈。点 Continue 切题时和换题在同一次更新里做：只靠下面的 effect 的话，切题后的第一帧里
  // 题已经是下一道、反馈还开着，下一题的答案（选项标绿、填字题的整句和释义）会闪一下（录屏看到过）
  const clearAnswerState = useCallback(() => {
    setInputFocused(false);
    setSelected('');
    setFillAnswer('');
    setRejectedText(null);
    setHandStrokes([]);
    setWriting(false);
    setShowFeedback(false);
    setIsCorrect(false);
    setEliminated([]);
    setCopyMode(false);
    setHandwritingHint(null);
    setWrittenInstead(null);
    setSaveError(null);
    setPlaced([]);
    // 只管一道题的：回到自己选过的作答方式，下一个字的笔画数据可能取得到
    setWriteInstead(false);
    setPartsFailed(false);
    setModeNow(null);
    setWriteUnavailable(false);
  }, [setSelected, setFillAnswer, setHandStrokes, setWriting, setShowFeedback, setEliminated, setCopyMode, setPlaced, setWriteInstead, setModeNow]);

  useEffect(() => {
    // 等服务器上的学习位置恢复完（最多 3 秒）再取题：先取会把本地旧位置的更新时间刷成现在，
    // 随后到达的另一台设备上的新进度就被当成旧的丢掉
    // 每次重跑先清掉上次「没取题」的记号：只补取这一次被跳过的
    deferredFetchRef.current = false;
    if (!hydrated || !restored) return;
    // 换了身份或词：上一个身份、上一个词这一轮的状态全清掉，旧题不能留到新题取回来（会拿它建会话）
    setStateOwner(`${userId}:${wordId ?? ''}`);
    setQuestions([]);
    setSummary(null);
    // 停在反馈上时重新取题（另一台设备换了词、换了身份）：新题集出来的第一帧不能还开着反馈（会露出新题的答案）
    clearAnswerState();
    // 上一轮的提交、收尾、没存上的作答、在途集合都不带进来（没有学习词时也一样：退回的访客停在这页，
    // 按返回不能因为上一个身份的收尾还挂着就提示没存上）
    finishingRef.current = false;
    setFinishing(false);
    submittingRef.current = false;
    setSubmitting(false);
    submitSeqRef.current += 1;
    failedRecordsRef.current = [];
    inFlightRecordsRef.current = new Set();
    lastAnswerDayRef.current = null;
    // 上一轮（上一个身份）的拒收、做完标记：没有学习词时轮次不推进，留着会让退回的访客按返回时看到上一个身份的拒收提示
    rejectedRoundRef.current = null;
    roundDoneRef.current = null;
    if (chainOwnerRef.current !== userId) {
      chainOwnerRef.current = userId;
      pendingRecordRef.current = Promise.resolve();
    }
    if (!wordId) {
      // 没有学习词（新访客、401 退回访客）：小结和错误页也不能留着
      setError(null);
      setSaveError(null);
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError(null);
    setSaveError(null);
    // 新一轮或新身份立即推进 roundId，使仍在途的手写异步判分自动失效
    setRoundId(r => r + 1);
    // 正被带去自评页：不取这个词的题（跳走就卸载；没跳成、守卫到点解除后由下面的 effect 再取）
    if (followingAwayRef.current) {
      deferredFetchRef.current = true;
      return;
    }
    fetchWordExercises(wordId, { limit: 5, options: 4, quiet: isQuiet() })
      .then(data => {
        if (cancelled) return;
        // 不认识的题型（服务器以后加的）答不了，去掉。旧后端不认 quiet：自己去掉听音题。只有听音题的词照样出
        const known = data.questions.filter(isAnswerable);
        const silent = isQuiet() ? known.filter(question => question.type !== 'listen') : [];
        const list = (silent.length > 0 ? silent : known).map(orderQuestion);
        // 补部件要画的几个字、第一次练习照着描的字先取着
        list.forEach(question => {
          if (question.part) prefetchPart(question.part);
          if (question.type === 'fill_word' && isBeginnerQuestion(question)) prefetchWriting(question);
        });
        // 第一次练这个词没有。不等它：写字题排在后面，查到时还没做到
        setPractised(false);
        const learner = `${userId}:${data.wordId}`;
        if (userId && list.some(isBeginnerQuestion)) {
          void isFirstPractice(learner).then(async first => {
            if (first) return;
            const next = await fetchNextReview(userId, data.wordId);
            if (cancelled) return;
            // 不知道练过没有的按练过：照着描等于给出答案，默写想不起来还能点「Show me」
            if (next !== null) setPractised(true);
            else startFirstPractice(learner);
          });
        }
        setSkippedAudio(false);
        attemptsRef.current = {};
        repeatQueueRef.current = [];
        firstTryRef.current = [];
        setSummary(null);
        setResults([]);
        setStreak(0);
        setBaseCount(list.length);
        setIndex(0);
        setRoundId(r => r + 1);
        setQuestions(list.map((q, i) => ({ ...q, originIndex: i })));
        setLoadedWord(data.word ? { wordId: data.wordId, word: data.word, pinyin: data.pinyin ?? '', definition: data.definition ?? '' } : null);
        if (serverStateLoadedRef.current) {
          // 只写取题接口给的真词形：没给时不拿会话里的、更不拿默认词顶上（会写进别的词的词形）
          updateSession({ wordId: data.wordId, module: 'exercise', ...(isRealWordForm(data.word) ? { word: data.word } : {}) });
        }
      })
      .catch(err => {
        if (cancelled) return;
        // 原始报错（状态码、超时的英文原文）只记日志，给学习者看的是能照着做的话（同网页）
        console.warn('Failed to load the exercises:', err);
        setError('Couldn’t load the exercises');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [hydrated, restored, userId, wordId, reloadKey, clearAnswerState]);

  // 被带走、但没跳成（守卫到点解除）：补取刚才没取的题
  useEffect(() => {
    if (followingAway || !deferredFetchRef.current) return;
    deferredFetchRef.current = false;
    setReloadKey(k => k + 1);
  }, [followingAway]);

  // 取题时服务器的学习位置还没返回、当时没记的「练习」位置：返回后补记（已经是练习就什么也不改），
  // 连同取题接口给的词形一起补上
  const loadedLabel = loaded?.word ?? null;
  // 已经做完、停在小结页的不再补记：那时补记的时间是现在，会盖过这期间另一台设备上更新的进度
  useEffect(() => {
    if (!serverStateLoaded || !stateIsCurrent || !wordId || questions.length === 0 || summary) return;
    updateSession({ module: 'exercise', ...(isRealWordForm(loadedLabel) ? { word: loadedLabel } : {}) });
  }, [serverStateLoaded, stateIsCurrent, wordId, questions.length, loadedLabel, summary, updateSession]);

  // 点了 Continue、切题还没生效：同一批送到的第二次点击还拿着旧的 index 和 showFeedback（闭包），不再往下走。
  // 「再考一次」那一支第一次就把重考队列清空了，第二次会直接收尾、跳过整轮重考。切题生效后（下面的 effect）复位
  const advancingRef = useRef(false);

  // 切题、去掉听音题或换新题集（roundId 变更，哪怕题数和 index 相同）时重置作答状态并计时
  useEffect(() => {
    advancingRef.current = false;
    if (!questions.length) return;
    clearAnswerState();
    // 上一题滚下去过的话，新题从头看（同网页）
    scrollRef.current?.scrollTo({ y: 0, animated: false });
    tracking.exerciseTimer.startTimer();
  }, [roundId, index, current?.id, clearAnswerState]);

  // 打字时键盘弹出来、内容区变矮：题干长的话（小屏上），系统只把输入框滚到刚好贴着底栏，下边被渐隐盖住。滚到底让整个框露出来。
  // 等键盘完全出来再滚，早了会被系统自己滚的那一次盖掉
  useEffect(() => {
    if (!inputFocused) return;
    const sub = Keyboard.addListener('keyboardDidShow', () => scrollRef.current?.scrollToEnd({ animated: true }));
    return () => sub.remove();
  }, [inputFocused]);

  const needHanzi = isFill && !isWriting && !showFeedback && rejectedText !== null && rejectedText === fillAnswer;
  /** 连词成句排好的一整句；还没排完、中间有空位时是空的 */
  const arranged = (row: Slot[]) => orderText((ordering && current && arrangedTiles(row, current.options)) || []);
  const wrote = arranged(placed);
  const hasAnswer = isFill ? (isWriting ? handStrokes.length > 0 : fillAnswer.trim().length > 0)
    : ordering ? wrote !== '' && !eliminated.includes(wrote) : selected.length > 0;
  /** 这道题正在判、已经判完：作答不能再改 */
  const isLocked = () => submittingRef.current || showFeedbackRef.current;
  /** 点了 Check，正等着排在后面的笔画进来（见 penSettled） */
  const settlingRef = useRef(false);
  const acceptsPen = () => settlingRef.current || !isLocked();
  // 一、二级写字题上面多一行英文、下面多一个「Show me」：矮屏上滚到手写格露全
  useShowWhole(padRef, scrollRef, beginner && isWriting && !showFeedback ? `${roundId}:${index}:${current?.id}:${copyMode}` : null);
  // 填字题答完：作答区收起，题目回到顶上，看得到填好的整句（选择题滚到哪由 AnswerSheet 定）
  useEffect(() => {
    if (showFeedback && isFill) scrollRef.current?.scrollTo({ y: 0, animated: false });
  }, [showFeedback, isFill]);
  // 要保护的是题上还留着的所有内容，不只是当前输入方式的：手写了几笔再切到打字（或反过来），切回去还在（同网页）
  // 渲染时就更新（不等 effect）：刚写下第一笔的那一帧里取到服务器位置，也知道题上有内容
  answerPendingRef.current = !showFeedback && (selected.length > 0 || fillAnswer.trim().length > 0 || handStrokes.length > 0 || placed.length > 0);

  /** gaveUp：点了「Show me」，想不起来怎么写。按没写出来记一次错（一轮最后会再考），不看结果，直接照着写一遍 */
  const handleSubmit = async (gaveUp = false) => {
    if (!current || !practice || isLocked() || finishingRef.current || followingAway) return;
    // 刚换了输入方式、屏幕还没画出来：这一下点的是换之前的，不能拿另一份草稿去判
    if (isFill && (modeNowRef.current ?? savedModeRef.current) !== fillMode) return;
    // 连点「Show me」、两下排在一起处理：已经在照着写了
    if (gaveUp && copyModeRef.current) return;
    // 点下去的这一刻是什么就交什么
    const write = isWriting;
    const typed = fillAnswerRef.current;
    const picked = ordering ? arranged(placedRef.current) : selectedRef.current;
    // 正写着的那一笔也算写了：手机忙的时候「抬笔」排在这一下后面。连词成句又排成刚才错的那样，不收
    if (!gaveUp && !(isFill ? (write ? handStrokesRef.current.length > 0 || writingRef.current : typed.trim())
      : picked && !(ordering && eliminatedRef.current.includes(picked)))) return;
    // 登录失效提示开着（键盘的 Done、读屏还能点到底下）：先等学习者在提示里选
    if (isExpiredPromptVisible()) return;
    // 只打了拼音，或者汉字里还夹着拼音（「sheng生」）：不判分，提示要打汉字（同网页）。
    // 输入框里的字不动：拼音键盘还没选字的，候选还在，接着选就行
    if (!gaveUp && isFill && !write && needsHanzi(typed, current.correctAnswer)) {
      hapticWarning();
      setRejectedText(typed);
      // 选中打错的（同网页）：直接打汉字就换掉，不会接成「sheng生」
      fillInputRef.current?.setSelection(0, typed.length);
      return;
    }
    const submitUserId = userIdRef.current;
    const submitRoundId = roundIdRef.current;
    const mySubmitSeq = ++submitSeqRef.current;
    const isSubmitStale = () =>
      !mountedRef.current ||
      leavingRef.current ||
      userIdRef.current !== submitUserId ||
      roundIdRef.current !== submitRoundId ||
      submitSeqRef.current !== mySubmitSeq;

    submittingRef.current = true;
    setSubmitting(true);
    try {
      const startTime = tracking.exerciseTimer.startTime;
      // 用时在点 Check 这一刻定下：手写判分要等笔画数据，等的时候切到后台、等下载都不算进这道题
      const endTime = new Date();
      // 作答算哪天和用时一样在这一刻定：手写判分等下载跨过午夜的，仍是昨天的作答
      const answerDay = todayReviewKey();
      const hesitations = tracking.exerciseTimer.getHesitationCount();
      const activeSeconds = tracking.exerciseTimer.getActiveSeconds();
      const waitFrom = activeNow();

      let correct = false;
      let userAnswer = '';
      let written: Extract<WrittenGrade, { status: 'graded' }> | null = null;

      if (gaveUp) {
        // 「抬笔」还排在后面的那一笔先落定，下面再一起擦掉：不留到照着写的那一张上
        settlingRef.current = true;
        await penSettled();
        settlingRef.current = false;
        userAnswer = SHOWN_ANSWER;
      } else if (isFill) {
        if (write) {
          settlingRef.current = true;
          await penSettled();
          settlingRef.current = false;
          if (isSubmitStale()) return;
          const strokes = handStrokesRef.current;
          // 只有正写着的那一笔，又没写成（被系统打断）：当没点
          if (strokes.length === 0) return;
          // 手写：按笔画和答案字的标准笔画配对判分（不限笔顺）。判的时候出了错同判不了：改成打字
          const grade = await gradeWritten(strokes, current.correctAnswer, current.options ?? [], () => !isSubmitStale(), fillPinyin(current))
            .catch((): WrittenGrade => ({ status: isSubmitStale() ? 'stale' : 'unavailable' }));
          if (grade.status === 'stale') return;
          if (grade.status === 'unavailable') {
            // 取不到笔画数据：这道题改打字作答，说明原因；接着计时，等数据的这段不算进用时
            tracking.exerciseTimer.excludeSince(waitFrom);
            setWriteUnavailable(true);
            setModeNow('type');
            return;
          }
          written = grade;
          correct = grade.result.correct;
          userAnswer = writtenAnswerText(grade);
        } else {
          userAnswer = typed.trim();
          correct = gradeTyped(userAnswer, current.correctAnswer, current.options ?? []);
        }
      } else {
        userAnswer = asPart ? partAnswerText(current, picked) : picked;
        correct = isRightChoice(current, picked, asPart);
      }

      if (isSubmitStale()) return;

      const attemptCount = (attemptsRef.current[current.id] ?? 0) + 1;
      attemptsRef.current[current.id] = attemptCount;

      // 记下基础轮每题的首次作答结果（用于小结卡统计首答正确率）
      if (!isRepeat && firstTryRef.current[current.originIndex] === undefined) {
        firstTryRef.current[current.originIndex] = correct;
      }

      // 第一次就答错的题（再练、再选都不算）排进本轮末尾再考一次；再考的题本身不再排队
      if (!correct && attemptCount === 1 && !isRepeat) {
        repeatQueueRef.current = [...repeatQueueRef.current, withChoices(current, mixedChoices(current, shuffled))];
      }

      // 选择题第一次选错：先不揭晓，划掉这一项再选一次（剩下至少两项才有得选）
      const canChooseAgain = !isFill && !correct && eliminatedRef.current.length === 0 && practice.options.length - 1 >= 2;
      if (canChooseAgain) {
        hapticWarning();
        // 连词成句：排错的留在原处，自己改
        setEliminated([picked]);
        setSelected('');
        setStreak(0);
        setResults(prev => {
          const next = [...prev];
          if (next[current.originIndex] === undefined) next[current.originIndex] = false;
          return next;
        });
        tracking.exerciseTimer.startTimer();
      } else {
        if (correct) hapticSuccess();
        // 自己说想不起来的不震「答错了」
        else if (!gaveUp) hapticError();
        setHandwritingHint(written && !correct ? describeHandwriting(written.result) : null);
        setWrittenInstead(written?.instead ?? null);
        setIsCorrect(correct);
        // 连对只算第一次就答对的：划掉一项后改选对的、再考一次答对的都不加（也不清零），和进度条的颜色一致
        setStreak(prev => (correct ? (attemptCount === 1 ? prev + 1 : prev) : 0));
        setResults(prev => {
          const next = [...prev];
          // 原轮按首次结果标红/绿；再考的那轮答对后，把对应的红条修成绿条（答错维持红条）
          if (isRepeat) {
            if (correct) next[current.originIndex] = true;
          } else if (next[current.originIndex] === undefined) {
            next[current.originIndex] = correct;
          }
          return next;
        });
        if (gaveUp) {
          setCopyMode(true);
          setHandStrokes([]);
          setFillAnswer('');
          tracking.exerciseTimer.startTimer();
        } else {
          setShowFeedback(true);
        }
      }

      tracking.exerciseTimer.submitAnswer();
      tracking.trackEvent('exercise_submit', 'exercise', {
        questionId: current.id,
        isCorrect: correct,
        attemptCount,
        copy: copyMode,
        repeat: isRepeat,
        ...(gaveUp ? { showMe: true } : {}),
      });

      const recordPayload: ExerciseData = {
        questionId: current.id,
        questionType: current.type,
        questionContent: current.question,
        userAnswer,
        correctAnswer: current.correctAnswer,
        isCorrect: correct,
        startTime: startTime ?? new Date(),
        endTime,
        hesitationCount: hesitations,
        confidenceLevel: Math.max(1, 5 - hesitations),
        attemptCount,
        attemptId: newAttemptId(),
        responseTimeSeconds: activeSeconds,
        ...(isExtraType(current.type) ? { extra: { selectedAnswer: userAnswer, options: current.options } } : {}),
      };

      // 判完分就记进本机待传队列，不等前面的作答存上：网络发送照旧串行，但前面的没传上、页面被关、
      // App 被回收时，这一条也不丢（下次打开补传）
      void tracking.persistExercise(recordPayload).then(kept => {
        if (kept) keptRecordsRef.current.add(recordPayload);
      });
      // 只看每道题的第一次作答（同网页）：服务器按它排复习。照写、最后再考拖过午夜的，复习仍排在今天，不能记成今天复习过
      // 听音、补部件、连词成句不排复习，不算今天练过这个词
      if (attemptCount === 1 && !isExtraType(current.type)) lastAnswerDayRef.current = answerDay;
      // 把上报挂到 pendingRecordRef 串行队列；实际发送前再次校验身份与轮次，绝不把旧账号答案发给新身份
      const roundInFlight = inFlightRecordsRef.current;
      roundInFlight.add(recordPayload);
      const sameRound = () => userIdRef.current === submitUserId && roundIdRef.current === submitRoundId;
      const recordTask = pendingRecordRef.current
        .then(async () => {
          if (!mountedRef.current || !sameRound()) {
            return;
          }
          // 前面有没存上的作答：先按顺序重传；还传不上，这条也排到它们后面，不抢先入库。
          // 后端按到达顺序认一道题的第一次作答，抢先入库会把第二次当成第一次，掌握度和复习日程都算错。
          // 刚传失败过（RECORD_RETRY_GAP_MS 内）就不再试，直接排到后面
          const recentlyFailed = failedRecordsRef.current.length > 0
            && Date.now() - lastRecordFailAtRef.current < RECORD_RETRY_GAP_MS;
          if (recentlyFailed || !(await flushFailedRecords(() => mountedRef.current && sameRound()))) {
            if (sameRound()) failedRecordsRef.current.push(recordPayload);
            return;
          }
          const outcome = await tracking.trackExercise(recordPayload);
          if (!sameRound()) return;
          if (outcome === 'retryable') {
            lastRecordFailAtRef.current = Date.now();
            failedRecordsRef.current.push(recordPayload);
          }
          else if (outcome === 'rejected') rejectedRoundRef.current = submitRoundId;
        })
        .catch(() => {
          if (userIdRef.current === submitUserId && roundIdRef.current === submitRoundId) {
            failedRecordsRef.current.push(recordPayload);
          }
        })
        .finally(() => {
          roundInFlight.delete(recordPayload);
        });
      // 不等这条存完：排进队列就让 Check 可以再点（同网页）。慢网下以前每题都要等上一题的保存，最长 20 秒，
      // 像卡死了。后面的作答照样排在它后面按顺序发；收尾（finishRound）会等整个队列并报告没存上的
      pendingRecordRef.current = recordTask;
    } finally {
      if (submitSeqRef.current === mySubmitSeq) {
        submittingRef.current = false;
        if (mountedRef.current) setSubmitting(false);
      }
    }
  };

  /**
   * 没存上的作答按作答顺序逐条重传，遇到传不上的就停（后面的不越过它入库）。全部传上返回 true。
   * stillMine 为假（身份、轮次变了，页面关了）时停下返回 false
   */
  const flushFailedRecords = async (stillMine: () => boolean): Promise<boolean> => {
    for (const rec of [...failedRecordsRef.current]) {
      if (!stillMine()) return false;
      const round = roundIdRef.current;
      const outcome = await tracking.trackExercise(rec).catch(() => 'retryable' as const);
      if (outcome === 'retryable') lastRecordFailAtRef.current = Date.now();
      if (!stillMine() || outcome === 'retryable') return false;
      if (outcome === 'rejected') rejectedRoundRef.current = round;
      failedRecordsRef.current = failedRecordsRef.current.filter(item => item !== rec);
    }
    return true;
  };

  // 填字题写/打错后照着再写（打）一遍：收起反馈，在题目卡里大号显示答案字作对照
  const handleCopyAgain = () => {
    if (finishingRef.current) return;
    tracking.trackEvent('copy_again', 'exercise', { questionId: current?.id, mode: fillMode });
    setSaveError(null);
    setCopyMode(true);
    setShowFeedback(false);
    setIsCorrect(false);
    setHandwritingHint(null);
    setWrittenInstead(null);
    setHandStrokes([]);
    setFillAnswer('');
    // 再打一遍：键盘直接出来
    setInputFocused(false);
    setOpenKeyboard(fillMode === 'type');
    tracking.exerciseTimer.startTimer();
  };

  /**
   * 听音题：现在不方便听（这次打开期间后面的词、复习里也不再出），或者录音放不出来（failed）。它不排复习，直接去掉，不换别的题。
   * 它总是第一道；最后重考时又放不出来、又说听不了，就当看过了往下走
   */
  const skipListening = (failed = false) => {
    if (!listening || isLocked() || advancingRef.current || finishingRef.current) return;
    tracking.trackEvent(failed ? 'audio_failed' : 'button_click', failed ? 'listen-question' : 'cannot-listen-button', { questionId: current?.id });
    if (!failed) goQuiet();
    if (isRepeat) {
      void goOn();
      return;
    }
    const rest = questions.filter(question => question.type !== 'listen');
    if (rest.length === 0) return;
    // 换题还没画出来：连点的第二下、同时到的 Check 都不算
    advancingRef.current = true;
    repeatQueueRef.current = repeatQueueRef.current.filter(question => question.type !== 'listen');
    firstTryRef.current = [];
    clearAnswerState();
    setResults([]);
    setSkippedAudio(failed);
    setBaseCount(rest.length);
    setQuestions(rest.map((question, originIndex) => ({ ...question, originIndex })));
  };
  /** 补部件的字形题改成手写 */
  const writeIt = () => {
    setSelected('');
    setWriteInstead(true);
    setModeNow('write');
  };

  // 还没判的题上没有 Continue：这次渲染以后才到的点击（连点）不再往下翻
  const handleContinue = async () => {
    if (showFeedback) await goOn();
  };

  /** 往下一题；一轮做完先重考第一次答错的，再收尾 */
  const goOn = async () => {
    if (finishingRef.current || advancingRef.current) return;

    // 一轮做完：把第一次答错的题接在后面再考一次
    if (index === questions.length - 1 && repeatQueueRef.current.length > 0) {
      const repeats = repeatQueueRef.current;
      repeatQueueRef.current = [];
      tracking.trackEvent('repeat_round', 'exercise', { questionIds: repeats.map(q => q.id) });
      advancingRef.current = true;
      clearAnswerState();
      setQuestions([...questions, ...repeats]);
      setIndex(index + 1);
      return;
    }

    if (index < questions.length - 1) {
      advancingRef.current = true;
      clearAnswerState();
      setIndex(index + 1);
      return;
    }

    const startUserId = userIdRef.current;
    const startRoundId = roundIdRef.current;
    const isStale = () =>
      !mountedRef.current || leavingRef.current || userIdRef.current !== startUserId || roundIdRef.current !== startRoundId;

    finishingRef.current = true;
    setFinishing(true);
    // 「没存上」的提示留到真的存上再撤：先撤的话，重试时底栏换成另一组按钮、又换回来
    // 跳去了辨析页：按钮一直锁到页面卸载，跳转途中再点不会把收尾再走一遍（同网页）
    let navigated = false;
    try {
      // 1. 等待所有在途的做题记录落库完成
      await pendingRecordRef.current;
      if (isStale()) return;

      // 2. 若本轮有保存失败的作答（例如离线），按作答顺序逐条重传，仅在确认成功后再从失败队列移除，确保重传期间退出保护始终生效
      const flushed = await flushFailedRecords(() => !isStale());
      if (isStale()) return;
      if (!flushed) {
        setSaveError('Couldn’t save your answers. Check your connection and try again.');
        setSaveFailures(n => n + 1);
        return;
      }
      setSaveError(null);
      roundDoneRef.current = roundIdRef.current;
      // 练完了：以后再练这个词就是默写
      endFirstPractice(`${startUserId}:${wordId}`);
      // 有作答被服务器拒收：照常看小结，但这节不按做完结束，复习也不记成今天复习过（服务器上没有这些作答）
      const allSaved = rejectedRoundRef.current !== roundIdRef.current;

      // 3. 主线收尾环节：若本词存在易混淆词，先进入辨析再看学习分析。
      // 必须在 endSession 之前查询并埋点：endSession 会发出最后一批事件并把追踪器标记为已结束。
      let confusablePairId: number | null = null;
      let confusableAttempted = false;
      // 有作答没存上：不去辨析（先看小结，辨析下次再练），也就不用查
      if (allSaved) try {
        // 带上身份：后端只在两个词分别掌握到一定程度、这一对还没练过关时才带出
        const resp = await authenticatedGet(`/api/confusable/for-word/${wordId}`);
        const result = await resp.json();
        if (isStale()) return;
        if (result.success && result.pair_id) {
          confusablePairId = result.pair_id;
          confusableAttempted = result.attempted === true;
          tracking.trackEvent('confusable_step', 'exercise-end', { wordId, pairId: result.pair_id });
        }
      } catch {
        // 查询失败不阻塞主流程
      }

      if (isStale()) return;
      await tracking.endSession(allSaved);
      if (isStale()) return;

      // 复习模式下这个词的练习已确认保存：今天的复习列表不再显示它
      // 只在最后一次作答就是今天时记：收尾拖过了午夜的，作答是昨天的，服务器按昨天排了今天的复习，不能把它藏掉
      const hiddenToday = Boolean(session.reviewMode && wordId && allSaved && lastAnswerDayRef.current === todayReviewKey());
      let reviewed = reviewedToday(session);
      if (hiddenToday && wordId) {
        reviewed = [...reviewed.filter(id => id !== wordId), wordId];
        updateSession({ reviewedWordIds: reviewed, reviewDate: todayReviewKey() });
      }

      if (confusablePairId) {
        // 以前做过这一对的辨析题、没全对才再带出：辨析页直接展开讲解
        router.replace({
          pathname: '/confusable-words',
          params: { pair: String(confusablePairId), from: 'exercise', ...(confusableAttempted ? { revisit: '1' } : {}) },
        });
        navigated = true;
        return;
      }

      // 查一下这个词刚排好的下次复习时间、本级学了几个词、复习时还剩几个到期的（查不到、等太久也不阻塞小结卡）
      const readJson = (path: string) => Promise.race([
        authenticatedFetch(path).then(r => r.json()).then(r => (r?.success ? r.data : null)).catch(() => null),
        new Promise<null>(resolve => { setTimeout(() => resolve(null), SUMMARY_WAIT_MS); }),
      ]);
      const [progressRows, dashboard, due] = await Promise.all([
        readJson(`/api/analytics/user/${startUserId}/progress`),
        session.reviewMode ? null : readJson(`/api/analytics/user/${startUserId}/dashboard`),
        session.reviewMode ? readJson(`/api/review/user/${startUserId}/due?limit=200`) : null,
      ]);
      // 同复习列表：今天复习过的不算，混合复习里没做完的也算。刚做完的这个词正好也在没做完的轮里（混合复习中途关掉了）：不算
      const dueLeft = Array.isArray(due)
        ? stillToReview(unfinishedRound(startUserId), due.map((item: { word_id: number }) => item.word_id), [...reviewed, ...reviewedInRounds(startUserId)])
          .filter(id => id !== wordId || !reviewed.includes(id)).length
        : null;
      const progressRow = Array.isArray(progressRows)
        ? progressRows.find((item: { wordId?: number; nextReview?: string | null }) => item.wordId === wordId) : null;
      const nextReviewAt: string | null = progressRow?.nextReview ?? null;
      const hskLevel: number | undefined = dashboard?.overallProgress?.hskLevel;
      const levelRow = hskLevel ? dashboard?.overallProgress?.levels?.[String(hskLevel)] : undefined;
      const level = hskLevel && levelRow?.studied > 0 ? { hskLevel, studied: levelRow.studied, words: levelRow.words } : null;

      if (isStale()) return;
      const round = questions.slice(0, baseCount || questions.length);
      if (allSaved) hapticSuccess();
      setSummary({
        firstTries: round.map((_, i) => firstTryRef.current[i] === true),
        missed: round.filter((_, i) => firstTryRef.current[i] !== true),
        nextReviewAt,
        level,
        dueLeft,
        unsaved: !allSaved,
        reviewing: Boolean(session.reviewMode),
        hiddenOn: hiddenToday ? lastAnswerDayRef.current : null,
      });
    } finally {
      // 换了人或换了一轮：新一轮开始时已经复位过这把锁，之后它自己的收尾可能正锁着，这里不替它解开
      const otherRound = userIdRef.current !== startUserId || roundIdRef.current !== startRoundId;
      if (!navigated && !otherRound) {
        finishingRef.current = false;
        if (mountedRef.current) setFinishing(false);
      }
    }
  };

  /** 连词成句：提示已经滚下去过的是哪一题 */
  const scrolledFor = useRef('');
  // Check 和答完以后的 Continue、Write it again 在底栏同一个位置
  const settle = useTapSettle(showFeedback);
  // 已经从小结离开：跳转途中旧页面还收点按，第二下不再跳一次、也不跳到别处
  const summaryLeftRef = useRef(false);
  useEffect(() => {
    summaryLeftRef.current = false;
  }, [summary]);
  const leaveSummary = (go: () => void) => {
    if (summaryLeftRef.current) return;
    summaryLeftRef.current = true;
    go();
  };

  const goHome = () => {
    router.replace('/');
    if (session.reviewMode) updateSession({ reviewMode: null });
  };

  const exitLabel = session.reviewMode ? 'Back to review list' : 'Back to home';
  const exitNav = <NavBar left={<NavIconButton kind="close" label={exitLabel} onPress={requestExit} />} />;

  // 学习位置还没恢复完（含身份刚切换）也显示加载中：不显示上一个身份的题，也不抢先显示「没有要练的词」。
  // 弱网下可能要等很久：加载中也能离开（iOS 关了边缘右滑返回）
  if (loading || !hydrated || !restored || !stateIsCurrent) {
    return <Screen nav={exitNav} style={{ flexGrow: 1 }}><Loading>Loading the exercises…</Loading></Screen>;
  }

  if (error) {
    return <Screen nav={exitNav}><LoadError title={error} onRetry={() => setReloadKey(k => k + 1)} /></Screen>;
  }

  if (summary) {
    return (
      <PracticeSummary
        result={summary}
        wordLabel={word?.hanzi ?? wordLabel}
        word={word}
        definition={definition}
        fullMeaning={beginnerWord}
        reviewing={summary.reviewing}
        // 复习时答错的词又排在今天，但今天的复习列表不再出现复习过的词：下一次见到它是明天
        hiddenToday={summary.hiddenOn === todayReviewKey()}
        exitLabel={summary.reviewing ? 'Back to review list' : 'Back to home'}
        onExit={() => leaveSummary(() => router.replace(summary.reviewing ? '/today-review' : '/'))}
        onNextWord={() => leaveSummary(() => router.replace('/word-learning-entrance'))}
        onProgress={() => leaveSummary(() => router.replace('/learning-dashboard'))}
        onContinueReview={() => leaveSummary(() => router.replace('/review'))}
        onHome={() => leaveSummary(goHome)}
      />
    );
  }

  if (!wordId) {
    return <NoWordNotice />;
  }

  if (!current || !practice) {
    return (
      <Screen nav={<NavBar left={<NavIconButton kind="close" label="Back to home" onPress={goHome} />} />}>
        <LoadError title="Couldn’t load the exercises" onRetry={() => setReloadKey(k => k + 1)} />
      </Screen>
    );
  }

  // 一道题一份：换题、去掉听音题（题号不变、题变了）都算新的一道
  const turn = `${roundId}:${index}:${current.id}`;
  // 进度条始终保持原轮题数（不跳变）。正在答的那一段：第一次选错后再选、照着再写、一轮最后再考时是琥珀色（results 里已经记了错），揭晓以后按结果上色
  const totalBase = baseCount || questions.length;
  const states = Array.from({ length: totalBase }, (_, i): QuestionState =>
    i === current.originIndex && !showFeedback ? (results[i] === false ? 'again' : 'now')
      : results[i] === true ? 'right' : results[i] === false ? 'wrong' : 'todo');
  // 填字题答错：先照着再写一遍，也可以直接往下。收尾没存上时提示下面只留一个「Try again」，不让人猜该点哪个
  const copyFirst = isFill && !isCorrect && !saveError;
  // 最后只剩重考的听音题、说听不了就收尾、没存上：这道还没答，没有结果面板，底栏给「Try again」；选了一项就还是 Check
  const retryHere = saveError !== null && listening && !selected;
  const notSaved = saveError ? <NoticeLine key={saveFailures} style={{ marginBottom: 12 }}>{saveError}</NoticeLine> : null;

  return (
    <Screen
      nav={(
        // 左上角退出：iOS 关了边缘右滑返回，没有它练习页中途出不去。已经答过的题都已提交，照常算
        <PracticeNav
          exitLabel={exitLabel}
          onExit={requestExit}
          states={states}
          again={isRepeat}
          at={isRepeat ? index - baseCount + 1 : index + 1}
          total={isRepeat ? questions.length - baseCount : totalBase}
        />
      )}
      keyboard
      scrollRef={scrollRef}
      scroll={{
        keyboardShouldPersistTaps: 'handled',
        scrollEnabled: !writing,
        onScroll: event => {
          scrollYRef.current = event.nativeEvent.contentOffset.y;
        },
        // 「要打汉字」「再选一个」那行提示出来时内容变高：滚到底让它露出来
        onContentSizeChange: () => {
          const again = eliminated.length > 0 && !showFeedback;
          if (ordering) {
            // 连词成句挪词块时页面高矮也会变：提示只在刚出来时滚下去一次，挪词块不跟着滚
            const now = again ? turn : '';
            if (scrolledFor.current === now) return;
            scrolledFor.current = now;
          }
          if (needHanzi || again || (partsFailed && !showFeedback)) scrollRef.current?.scrollToEnd({ animated: true });
        },
      }}
      footer={(
        <>
          {/* 收尾没存上时一般停在结果面板上（见下面的 action）；没有结果面板时在这里说、在这里再试 */}
          {notSaved}
          {retryHere ? <PrimaryButton title="Try again" onPress={() => void goOn()} loading={finishing} />
            : <PrimaryButton title="Check" onPress={() => void handleSubmit()} disabled={!hasAnswer || submitting || finishing || followingAway} decides loading={submitting || finishing} />}
        </>
      )}
      sheet={showFeedback && (
        <AnswerSheet
          question={practice}
          wordLabel={wordLabel}
          word={word}
          definition={definition}
          correct={isCorrect}
          retried={(attemptsRef.current[current.id] ?? 1) > 1}
          streak={streak}
          comesBack={!isRepeat && firstTryRef.current[current.originIndex] === false}
          wrongPick={isFill || ordering ? undefined : isCorrect ? eliminated[0] : selected}
          {...(asPart && current.part ? { about: current.part.note, wrongOne: wrongPart(current.part, isCorrect ? eliminated[0] : selected, parts.data) } : {})}
          whole={sentenceToSay(current, wrote)}
          speak={asPart || Boolean(ordering)}
          fill={isFill ? { mode: fillMode, strokes: handStrokes, text: fillAnswer, hint: handwritingHint, instead: writtenInstead } : undefined}
          clearOf={isFill ? undefined : optionsRef}
          onCovered={by => scrollRef.current?.scrollTo({ y: scrollYRef.current + by, animated: true })}
          action={(
            <>
              {notSaved}
              {copyFirst ? <AgainOrContinue typing={!isWriting} onAgain={settle(handleCopyAgain)} onContinue={settle(handleContinue)} busy={finishing} /> : (
                <PrimaryButton title={saveError ? 'Try again' : 'Continue'} onPress={settle(handleContinue)} loading={finishing} />
              )}
            </>
          )}
        />
      )}
    >
      {asPart && current.part ? (
        <PartQuestion
          key={turn}
          ref={optionsRef}
          turn={turn}
          question={{ ...current, part: current.part }}
          parts={parts}
          word={wordLabel}
          pinyin={word?.pinyin ?? loaded?.pinyin ?? ''}
          definition={definition}
          selected={selected}
          eliminated={eliminated}
          revealed={showFeedback}
          correct={isCorrect}
          onChoose={option => {
            if (isLocked() || writeInsteadRef.current || eliminatedRef.current.includes(option)) return;
            if (selectedRef.current && selectedRef.current !== option) tracking.exerciseTimer.recordHesitation();
            setSelected(option);
          }}
          onUnavailable={() => {
            tracking.trackEvent('part_failed', 'part-question', { questionId: current.id });
            writeIt();
            setPartsFailed(true);
          }}
          onWriteInstead={() => {
            if (isLocked()) return;
            tracking.trackEvent('button_click', 'write-instead-button', { questionId: current.id });
            writeIt();
          }}
        />
      ) : ordering ? (
        <OrderCard
          key={turn}
          turn={turn}
          puzzle={ordering}
          tiles={current.options}
          placed={placed}
          onPlace={update => {
            // 已经交了的那一份不再变
            if (!isLocked()) setPlaced(update);
          }}
          wrongAnswer={eliminated[0]?.split(' ') ?? null}
          revealed={showFeedback}
          correct={isCorrect}
          lineRef={optionsRef}
          onPlay={() => tracking.trackEvent('audio_play', 'order-hint', { questionId: current.id })}
        />
      ) : (
        <QuestionCard
          turn={copyMode ? `${turn}:copy` : turn}
          question={practice}
          word={wordLabel}
          mode={fillMode}
          revealed={showFeedback}
          selected={selected}
          copying={copyMode && !tracing}
          tracing={tracing}
          beginner={beginnerWord}
          sentence={answerSentence(practice, word)}
          prompt={listening ? {
            title: 'Which word do you hear?',
            // 一道题一份：录音只自动放一遍，换了题才重新来
            stem: <ListenStem key={turn} id={current.id} audio={current.audio ?? ''} onPlay={() => tracking.trackEvent('audio_play', 'listen-question', { questionId: current.id })} onFailed={() => skipListening(true)} />,
          } : undefined}
        >
          {/* 填字题答完以后作答区收起：写的（打的）字缩小放进结果面板，和标准写法并排 */}
          {!isFill ? (
            <>
              <OptionGrid
                ref={optionsRef}
                options={practice.options}
                answer={practice.correctAnswer}
                selected={selected}
                eliminated={eliminated}
                revealed={showFeedback}
                optionAudio={current.optionAudio}
                wrongOf={option => wrongOption(practice, option)}
                onChoose={option => {
                  // 手机忙的时候，点了 Check 以后又点的：已经在看结果的、刚划掉的那一项不再收
                  if (isLocked() || eliminatedRef.current.includes(option)) return;
                  // 已经选了一项又改选别的：记一次犹豫（同网页），上报的信心由犹豫次数推出
                  if (selectedRef.current && selectedRef.current !== option) tracking.exerciseTimer.recordHesitation();
                  setSelected(option);
                }}
              />
              {skippedAudio && index === 0 && !showFeedback && eliminated.length === 0 && (
                <InfoLine style={{ marginTop: 16, paddingHorizontal: 4 }}>The recording didn’t play, so we skipped that question.</InfoLine>
              )}
              {listening && !showFeedback && <TextButton title="I can’t listen right now" disabled={finishing} onPress={() => skipListening()} />}
            </>
          ) : !showFeedback && (
            // 一道题一份：手指还没抬起时题被换掉，写到一半的不带到下一道
            <FillAnswer
              key={turn}
              ref={padRef}
              mode={fillMode}
              strokes={handStrokes}
              onStrokes={update => {
                // 已经拿去判的那份不再变：结果面板里的笔迹要和判的一致
                if (acceptsPen()) setHandStrokes(update);
              }}
              onWritingChange={setWriting}
              text={fillAnswer}
              // 一改字就收起提示：再用拼音键盘打同样的字母、还没选字时不提前说「要打汉字」
              onText={text => {
                setFillAnswer(text);
                setRejectedText(null);
              }}
              onSubmit={() => {
                // 键盘上的 Done 不经过 Check 按钮：自己告诉学习位置「用户动了」
                noteUserActivity();
                void handleSubmit();
              }}
              onTypeInstead={() => {
                setWriting(false);
                setOpenKeyboard(true);
                setModeNow(null);
                setSavedMode('type');
                rememberFillMode('type');
              }}
              onWriteInstead={() => {
                setWriteUnavailable(false);
                setInputFocused(false);
                setModeNow(null);
                setSavedMode('write');
                rememberFillMode('write');
              }}
              locked={submitting}
              isLocked={isLocked}
              acceptsPen={acceptsPen}
              needHanzi={needHanzi}
              writeUnavailable={writeUnavailable}
              autoFocus={openKeyboard}
              onFocusChange={focused => {
                setInputFocused(focused);
                if (focused) setOpenKeyboard(false);
              }}
              inputRef={fillInputRef}
              trace={tracing ? traced.data?.[current.correctAnswer]?.strokes ?? [] : null}
              onShowMe={beginner && !tracing && !copyMode ? () => void handleSubmit(true) : undefined}
              beginner={beginner}
            />
          )}
        </QuestionCard>
      )}
      {partsFailed && !showFeedback && <InfoLine style={{ marginTop: short ? 12 : 16, paddingHorizontal: 4 }}>The parts didn’t load, so write it instead.</InfoLine>}
    </Screen>
  );
}
