import React, { useCallback, useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { useRouter } from 'next/router';
import { useComprehensiveTracking } from '@/hooks/useTimeTracking';
import { fetchJson, fetchWordExercises } from '@/src/lib/apiClient';
import { authenticatedFetch, authenticatedGet } from '@/src/lib/authClient';
import { useLearningContext } from '@/src/context/LearningContext';
import { afterWordRoute, todayReviewKey, useFollowingAway, useLearningSession, useStudyingMark, reviewedToday } from '@/src/context/LearningSessionContext';
import { useWordData } from '@/hooks/useWordData';
import { Key, KeyHint } from '@/components/app/KeyHint';
import { LoadError, Loading } from '@/components/app/LoadState';
import Screen from '@/components/app/Screen';
import NavBar, { NavIconButton } from '@/components/app/NavBar';
import { PrimaryButton, SecondaryButton, TextButton } from '@/components/app/PillButton';
import { InfoLine, NoticeLine } from '@/components/app/icons';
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
import WholeWordAnswer, { type TypedNotice } from '@/components/exercise/WholeWordAnswer';
import NoWordNotice from '@/components/learning/NoWordNotice';
import { ListenStem } from '@/components/review/ExtraStem';
import type { QuestionState } from '@/components/learning/PracticeBar';
import { useLeaveGuard } from '@/src/hooks/useLeaveGuard';
import { describeHandwriting, gradeTyped, gradeWritten, needsHanzi, newAttemptId, prefetchWriting, SHOWN_ANSWER, writtenAnswerText } from '@/src/lib/exercise/answers';
import { hasMouse, isDesk, preferredFillMode, rememberFillMode } from '@/src/lib/exercise/fillMode';
import { asksForPart, asPractice, fillPinyin, isBeginnerQuestion, isExtraType, isRightChoice, mixedChoices, partAnswerText, prefetchPart, withChoices } from '@/src/lib/exercise/kinds';
import { arrangedTiles, orderQuestion, orderText, placeTile, takeLast, type Slot } from '@/src/lib/exercise/order';
import { goQuiet, isQuiet } from '@/src/lib/exercise/quiet';
import { answerSentence, isHanzi, sentenceToSay, shuffled, type FillMode, type RoundQuestion } from '@/src/lib/exercise/questions';
import type { WroteInstead } from '@/src/lib/exercise/soundAlikes';
import { firstCharacter, gradeWholeWord, isWholeWord } from '@/src/lib/exercise/upper';
import type { HandwritingResult, Stroke } from '@/src/lib/handwriting';
import { activeNow } from '@/src/lib/activeClock';
import { MAX_LEVEL } from '@/src/lib/levels';
import { reviewedInRounds, stillToReview, unfinishedRound } from '@/src/lib/reviewRound';
import { notesFrom, type WordNotes } from '@/src/lib/wordNotes';
import type { ExerciseData } from '@/utils/timeTracker';
import { useAnswerKeys } from '@/src/hooks/useAnswerKeys';
import { useClickSettle } from '@/src/hooks/useClickSettle';

/** 滚的是 Screen 中间那一块，不是整页 */
const scrollToTop = () => document.querySelector('[data-screen-scroll]')?.scrollTo(0, 0);

const LEAVE_UNSAVED_PROMPT = 'Some of your answers haven’t been saved yet. Leave anyway? They may be lost.';
// 作答传不上之后多久内的新作答不逐题重试前面没存上的（见 lastRecordFailAtRef，同 App）
const RECORD_RETRY_GAP_MS = 15_000;
// 小结里的「下次复习」最多等多久：查得慢就不显示这一行，不让 Continue 一直转圈
const NEXT_REVIEW_WAIT_MS = 3000;

/**
 * 第一次练习做到哪个词了（谁、哪个词），只在这个标签页里记着。练了一半刷新、被系统收掉再打开，前几题的作答已经排了复习，
 * 按「有没有下次复习的时间」看就成了练过的，写字题会变成默写
 */
const FIRST_PRACTICE_KEY = 'firstPractice';
const firstPractice = {
  get: (): string | null => {
    try {
      return sessionStorage.getItem(FIRST_PRACTICE_KEY);
    } catch {
      return null;
    }
  },
  set: (owner: string | null) => {
    try {
      if (owner) sessionStorage.setItem(FIRST_PRACTICE_KEY, owner);
      else sessionStorage.removeItem(FIRST_PRACTICE_KEY);
    } catch {
      /* 存不了就只差在刷新以后 */
    }
  }
};

/** 这个词排好的下次复习时间，没练过的是 null；查不到、等太久是 undefined */
const fetchNextReview = async (owner: { userId: string; wordId: number }): Promise<string | null | undefined> => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), NEXT_REVIEW_WAIT_MS);
  try {
    const response = await authenticatedFetch(`/api/analytics/user/${owner.userId}/progress`, { cache: 'no-store', signal: controller.signal });
    const result = await response.json();
    if (!response.ok || !result?.success || !Array.isArray(result.data)) return undefined;
    const row = result.data.find((item: { wordId?: number; nextReview?: string | null }) => item.wordId === owner.wordId);
    return (row?.nextReview as string | null | undefined) ?? null;
  } catch {
    return undefined;
  } finally {
    clearTimeout(timer);
  }
};

/** 做完一个词的小结。owner：哪个人、哪个词的 */
type WordSummary = PracticeResult & { owner: string };

const Exercise = () => {
  const router = useRouter();
  const { userId } = useLearningContext();
  const { session: learningSession, hydrated: sessionHydrated, restored: sessionRestored, serverStateLoaded, updateSession: updateLearningSession } = useLearningSession();
  // 学习位置恢复完还是空的：没有要学的词，不取题、不建会话，提示回首页选词（见 NoWordNotice）
  const noWord = sessionHydrated && sessionRestored && !learningSession.wordId;
  const [exerciseQuestions, setExerciseQuestions] = useState<RoundQuestion[]>([]);
  const [currentQuestion, setCurrentQuestion] = useState<RoundQuestion | null>(null);
  const [selectedOption, setSelectedOption] = useState('');
  const [fillInAnswer, setFillInAnswer] = useState(''); // 填空题答案
  // 作答方式：savedMode 是本机记的（没记过按设备）；modeNow 只管这一道，不改本机记的：补部件改成手写、判不了手写改成打字
  const [savedMode, setSavedMode] = useState<FillMode>('write');
  const [modeNow, setModeNow] = useState<FillMode | null>(null);
  // 五级的打整词：只能打字，也没有「改成手写」，和本机记的打字、手写互不相干
  const wholeWord = currentQuestion !== null && isWholeWord(currentQuestion);
  const fillMode = wholeWord ? 'type' : modeNow ?? savedMode;
  // 打整词：点了「给第一个字」；打的不能交（也说得通的另一个词、只有拼音）时说的那句话
  const [hintShown, setHintShown] = useState(false);
  const [typedNotice, setTypedNotice] = useState<TypedNotice>(null);
  const [handStrokes, setHandStrokes] = useState<Stroke[]>([]);
  // 连词成句：排好的词块（options 里的第几块），和中间拿走留下的空位
  const [placed, setPlaced] = useState<Slot[]>([]);
  // 补部件的字形题改成了手写（只管这一道）：学习者自己改的，或者部件画不出来（partsFailed，说一声）
  const [writeInstead, setWriteInstead] = useState(false);
  const [partsFailed, setPartsFailed] = useState(false);
  // 这句在手写格下面，矮屏上露出来
  const partsFailedRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (partsFailed) partsFailedRef.current?.scrollIntoView({ block: 'nearest' });
  }, [partsFailed]);
  const insteadOfPart = () => {
    setSelectedOption('');
    setWriteInstead(true);
    setModeNow('write');
  };
  // 听音题的录音放不出来、去掉了：在接下来那道题下面说一声
  const [skippedAudio, setSkippedAudio] = useState(false);
  const beginner = currentQuestion ? isBeginnerQuestion(currentQuestion) : false;
  // 一、二级的词。释义题上看不出来，看整套题
  const beginnerWord = exerciseQuestions.some(isBeginnerQuestion);
  useEffect(() => setSavedMode(preferredFillMode(beginner)), [beginner]);
  useEffect(() => {
    if (currentQuestion?.type === 'fill_word' && !isWholeWord(currentQuestion)) prefetchWriting(currentQuestion);
  }, [currentQuestion]);
  // 取不到答案字的笔画数据、没法判手写：这一道改用打字并说明原因
  const [writeUnavailable, setWriteUnavailable] = useState(false);
  // 打字作答时没切中文输入法、按了回车（「sheng」）：还没打出字来，不算一次作答，说一声
  const [needHanzi, setNeedHanzi] = useState(false);
  useEffect(() => setNeedHanzi(false), [fillInAnswer, fillMode, currentQuestion]);
  const chooseFillMode = (mode: FillMode) => {
    setWriteUnavailable(false);
    setModeNow(null);
    setSavedMode(mode);
    rememberFillMode(mode);
  };
  const [showFeedback, setShowFeedback] = useState(false);
  const [isCorrect, setIsCorrect] = useState(false);
  const feedbackRef = useRef<HTMLDivElement>(null);
  const optionsRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!showFeedback) return;
    // 刚点的选项答完就禁用了，焦点留在禁用的按钮上时有的浏览器收不到按键（回车继续、空格听发音都没反应）：交给结果面板
    feedbackRef.current?.focus({ preventScroll: true });
    // 结果面板比底栏高，矮屏上内容区要滚：选择题刚好露出选项，填字题手写格收起了、从头看句子。放得下就不滚，选项一格都不挪
    if (optionsRef.current) optionsRef.current.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    else scrollToTop();
  }, [showFeedback]);
  const [questionIndex, setQuestionIndex] = useState(0);
  // 屏幕上这道题的题号。题目卡按它换新的：questionIndex 比 currentQuestion 早变一帧，按它换的话，
  // 点 Continue 那一下旧题的卡片又重新出来一次，听音题的录音跟着再放
  const [shownIndex, setShownIndex] = useState(0);
  // 答错再练：选择题第一次选错先不揭晓，划掉选错的项再选一次（eliminated）；填字题揭晓后可以照着再写一遍
  // （copyMode）；第一次就答错的题在这一轮最后再考一次（repeatQueue，选项换顺序）。
  // 同一道题每交一次都记一条作答（attemptCount），复习日程只看第一次（后端 session_first_answers）
  const [baseCount, setBaseCount] = useState(0);
  const baseCountRef = useRef(0);
  baseCountRef.current = baseCount;
  const [eliminated, setEliminated] = useState<string[]>([]);
  // 第一次选错的提示在选项下面，小屏上会被底部按钮挡住半行：滚到刚好露出它
  const tryAgainRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (eliminated.length === 0 || showFeedback) return;
    tryAgainRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    // 刚点的那一项划掉后就禁用了，焦点留在上面时有的浏览器收不到按键（同上面的结果面板）
    tryAgainRef.current?.focus({ preventScroll: true });
  }, [eliminated, showFeedback]);
  const [copyMode, setCopyMode] = useState(false);
  const attemptsRef = useRef<Record<string, number>>({});
  // 进度条每一段的结果（按 originIndex 存）：按第一次作答定对错，最后再考答对了改成对
  const [results, setResults] = useState<(boolean | undefined)[]>([]);
  // 每道题第一次作答的对错（按 originIndex 存），小结算首次正确率用：results 会被最后再考的结果改掉，不能用它
  const firstTryRef = useRef<(boolean | undefined)[]>([]);
  // 听音题选错后才跳过：不重考，仍计入小结。其余题会重新编号，另存这道。
  const missedListeningRef = useRef<RoundQuestion[]>([]);
  // 连着几道第一次就答对
  const [streak, setStreak] = useState(0);
  // 手写判错时说清楚差在哪；instead：写成了同音或形近的另一个字
  const [handwritingHint, setHandwritingHint] = useState<string | null>(null);
  const [writtenInstead, setWrittenInstead] = useState<WroteInstead | null>(null);
  // 以前练过这个词（一、二级）：写字题默写。第一次练习照着描
  const [practised, setPractised] = useState(false);
  // 作答逐条串行上报；没存上的（断网、服务器出错）记下来，做完最后一题时重传。
  // 记上身份和词：身份或词变了，就不能把这些作答发进新的会话
  const pendingRecordRef = useRef<Promise<void>>(Promise.resolve());
  const failedRecordsRef = useRef<{ userId: string; wordId: number; record: ExerciseData }[]>([]);
  // 最近一次传不上的时刻：之后 RECORD_RETRY_GAP_MS 内的新作答不逐题重试前面没存上的，直接排在它们后面，
  // 收尾时照常统一再试。弱网下请求挂住时每次重试都要等满超时（20 秒），以前每道新题都先重试一遍，
  // 最后点 Continue 要等一两分钟（同 App）。用单调时钟（performance.now）：设备时间往回调时墙钟差是负的，
  // 会一直当成「刚失败过」
  const lastRecordFailAtRef = useRef(-Infinity);
  // 最后一次「第一次作答」是哪天答的（本地日期）：收尾拖过午夜时，只有它是今天才记成「今天已复习」（同 App）。
  // 只认每道题的第一次：复习日程只看第一次作答（后端 session_first_answers），午夜后的再选、照写、一轮最后的再考不改它
  const lastAnswerDayRef = useRef<string | null>(null);
  // 当前渲染的身份和词。排队的作答、收尾的重传每等一次都拿它核对：等的时候身份或词变了，
  // 追踪器已经换成新的会话，旧作答发进去就记到了别人或别的词上
  const ownerRef = useRef<{ userId: string; wordId: number }>({ userId: '', wordId: 0 });
  const isCurrentOwner = (owner: { userId: string; wordId: number }) =>
    ownerRef.current.userId === owner.userId && ownerRef.current.wordId === owner.wordId;
  const ownerKey = (owner: { userId: string; wordId: number }) => `${owner.userId}:${owner.wordId}`;
  // 排队中、在途的作答条数（按人和词分开记）：还没有结果的也算没存上（离开页面会丢），离开要提醒、会话不算做完
  const inFlightRecordsRef = useRef<Map<string, number>>(new Map());
  const changeInFlight = (owner: { userId: string; wordId: number }, delta: number) => {
    const key = ownerKey(owner);
    const count = (inFlightRecordsRef.current.get(key) ?? 0) + delta;
    if (count > 0) inFlightRecordsRef.current.set(key, count);
    else inFlightRecordsRef.current.delete(key);
  };
  // 正在判分的那次 CHECK 属于谁（手写要先取笔画数据）：判分期间不接受第二次 CHECK（连点会把同一份
  // 手写记成两条作答）；这时作答还没进上报队列，离开也会丢
  const gradingRef = useRef<string | null>(null);
  // 同上，给界面用：判分期间（手写题第一次要等笔画数据）锁住作答区，判的是点 CHECK 时的那份答案，
  // 这期间改了笔迹、清空或换成打字，反馈就对不上了
  const [gradingKey, setGradingKey] = useState<string | null>(null);
  // 哪个人、哪个词的这一轮做完了（收尾时作答都已存上）：卸载时按它决定这节会话算不算做完。取到新一轮题时清掉
  const finishedOwnerRef = useRef<string | null>(null);
  // 同上，给界面用：这一轮收尾过了（会话已结束）、跳转却没成时，「再写一次」不能再点（见 handleCopyAgain）
  const [roundFinished, setRoundFinished] = useState(false);
  // 做完以后的小结（没有带出辨析时）。身份或词变了就不是现在这个人、这个词的，不显示
  const [summaryState, setSummary] = useState<WordSummary | null>(null);
  // 同理，这一轮的「进入辨析」也只记一次（跳转没成、再点 Continue 会再查一次）。单独记：第一次没查到、第二次查到时照样要记
  const confusableTrackedRef = useRef<string | null>(null);
  // 只看这个人、这个词的：换了词以后，上一个词没存上的作答已经发不出去，不该让新词的离开也弹提醒
  const hasUnsavedAnswers = (owner: { userId: string; wordId: number } = ownerRef.current) =>
    (inFlightRecordsRef.current.get(ownerKey(owner)) ?? 0) > 0
    || gradingRef.current === ownerKey(owner)
    || failedRecordsRef.current.some(f => f.userId === owner.userId && f.wordId === owner.wordId);
  // 页面还在不在：收尾等待期间用户离开了，旧的收尾不能再改状态、再跳转
  const mountedRef = useRef(true);
  // 已经开始离开本页（用户点了别处、确认了离开，跳转正在进行）：旧的收尾不能再结束会话、再跳一次。
  // 跳转失败或被取消（routeChangeError）时复位
  const leavingRef = useRef(false);
  // 目标页的代码没加载到、Next 正在整页跳转（见 useLeaveGuard 的 onStay）
  const reloadingRef = useRef(false);
  // 每加载一次题目加一：手写判分等异步结果回来时题目已经换了，就不再用它
  const roundRef = useRef(0);
  const finishingRef = useRef(false);
  // Continue 已经点过、下一题还没换上：再点不算（两次点击拿的是同一份旧状态，会跳过一道题或整轮重考，同 App）。
  // 新题换上、反馈收起时（切题 effect 下面那个）、换题集（loadExercises）时清掉
  const advancingRef = useRef(false);
  const [finishing, setFinishing] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  // 又没存上时提示的文字不变：换一个新的，读屏器才会再念一遍
  const [saveFailures, setSaveFailures] = useState(0);
  const repeatQueueRef = useRef<RoundQuestion[]>([]);
  const isRepeat = questionIndex >= baseCount && baseCount > 0;
  // 这一轮题开始的时刻：页面不卸载、换了词（学习位置换了）时，「做完了」的总用时从新一轮算起
  const roundStartRef = useRef(Date.now());
  // 手上这套题的词；0：还没取到题
  const [wordId, setWordId] = useState(learningSession.wordId ?? 0);
  const grading = gradingKey !== null && gradingKey === ownerKey({ userId, wordId });
  const [wordLabel, setWordLabel] = useState(learningSession.word ?? '');
  // 手上这套题是替哪个身份取到的。身份变了（登录失效退回访客）、新题还没取到时，旧题还在 exerciseQuestions 里：
  // 不能拿它给新身份开练习会话、记学习位置（这时的词形还是取题前的占位）
  const [questionsOwner, setQuestionsOwner] = useState<string | null>(null);
  // 也要是现在要练的那个词的：学习位置刚换了词、新词的题还没回来时，手上是上一个词的题
  const questionsReady = exerciseQuestions.length > 0 && questionsOwner === userId && wordId === learningSession.wordId;
  const [wordDefinition, setWordDefinition] = useState('');
  // 练习接口给的整词拼音：词条没取到时补部件的题面用它
  const [wordPinyin, setWordPinyin] = useState('');
  // 五级的词：用法和区别。词条没取到时答错的讲解里用它
  const [wordNotes, setWordNotes] = useState<WordNotes | undefined>(undefined);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  ownerRef.current = { userId, wordId };
  const summary = summaryState && summaryState.owner === ownerKey({ userId, wordId }) ? summaryState : null;

  // Need the full word data to render the detailed feedback (character breakdown, pinyin, etc)
  const { word } = useWordData({ initialWordId: wordId || null });
  // 题目显示出来了：登记「正在学」：服务器位置重试才到、又是另一个词时，
  // 不能把做到一半的练习换掉。切到后台久了也还算的：停在小结、正在收尾、有作答没存上、这道题已经填了答案还没判（换词都会丢掉）
  // 正被带去别处（见 useFollowingAway）：CHECK 先不能点
  const followingAway = useFollowingAway(learningSession.wordId, 'exercise');
  const followingAwayRef = useRef(followingAway);
  followingAwayRef.current = followingAway;
  useStudyingMark(questionsReady ? wordId : null, () =>
    Boolean(summary) || finishingRef.current || hasUnsavedAnswers()
    || (!showFeedback && (selectedOption !== '' || fillInAnswer.trim() !== '' || handStrokes.length > 0 || placed.length > 0)));

  const {
    pageTracking,
    interactionTracking,
    exerciseTimer,
    trackEvent,
    trackExercise,
    endSession,
    sessionInfo
  } = useComprehensiveTracking({
    userId,
    wordId,
    moduleType: 'exercise',
    sessionType: 'exercise',
    // 本页的 wordId 要等题目加载完才跟上会话里的词：两者不一致时这个档位属于
    // 另一个词，不能记到当前会话上。跟上之后追踪器随 wordId 重建，带上档位
    initialLevel: learningSession.wordId === wordId ? learningSession.vksLevel ?? undefined : undefined,
    recommendationId: learningSession.wordId === wordId ? learningSession.recommendationId ?? undefined : undefined,
    // 首帧会话状态还没读出、wordId 还是空的（0），题目加载完才是真正要练的词：之前不建会话
    ready: sessionHydrated && sessionRestored && questionsReady,
    // 有作答没存上（含还在排队、在途的）就离开了：会话不算做完
    // 这一轮做完（收尾时作答都存上了）才算做完：只答了几道就离开、有作答没存上都不算
    isComplete: (owner) => finishedOwnerRef.current === ownerKey(owner) && !hasUnsavedAnswers(owner)
  });
  const { trackPageEnter, trackPageLeave } = pageTracking;
  const { trackButtonClick, trackSelectionChange, trackAudioPlay } = interactionTracking;
  const {
    startTimer,
    submitAnswer,
    recordHesitation,
    hesitationCount,
    getActiveSeconds,
    excludeSince,
    startTime: questionStartTime
  } = exerciseTimer;

  // 只采纳最近一次请求的结果：较早发出的请求晚返回时，不能用它覆盖当前的词
  const loadRequestRef = useRef(0);
  // 当前这套题是哪个身份取的
  const questionsForRef = useRef<string | null>(null);

  const loadExercises = useCallback(async (targetWordId: number, overrideLabel?: string | null) => {
    const requestId = ++loadRequestRef.current;
    const owner = ownerRef.current.userId;
    setLoading(true);
    setError(null);

    try {
      const data = await fetchWordExercises(targetWordId, { limit: 5, options: 4, quiet: isQuiet() });
      // 已经离开练习页：不能再把学习位置写回「练习」
      if (requestId !== loadRequestRef.current || !mountedRef.current) return;
      // 旧后端不认 quiet：自己去掉听音题。只有听音题的词照样出
      const silent = isQuiet() ? data.questions.filter(question => question.type !== 'listen') : [];
      const normalizedQuestions: RoundQuestion[] = (silent.length > 0 ? silent : data.questions).map((question, originIndex) => ({ ...orderQuestion(question), originIndex }));
      // 补部件要画的几个字、第一次练习照着描的字先取着
      normalizedQuestions.forEach(question => {
        if (question.part) prefetchPart(question.part);
        if (question.type === 'fill_word' && isBeginnerQuestion(question)) prefetchWriting(question);
      });

      if (!normalizedQuestions.length) {
        throw new Error('No exercises came back for this word');
      }

      // 第一次练这个词没有。不等它：写字题排在后面，查到时还没做到
      setPractised(false);
      const learner = { userId: owner, wordId: data.wordId };
      if (normalizedQuestions.some(isBeginnerQuestion) && firstPractice.get() !== ownerKey(learner)) {
        void fetchNextReview(learner).then(next => {
          if (requestId !== loadRequestRef.current || !mountedRef.current) return;
          // 不知道练过没有的按练过：照着描等于给出答案，默写想不起来还能点「Show me」
          if (next !== null) setPractised(true);
          else firstPractice.set(ownerKey(learner));
        });
      }

      setWordId(data.wordId);
      // 接口按这个词的字拼出的词形为准；学习位置里记的可能是空的，或是别的词留下的
      const effectiveWordLabel = data.word ?? overrideLabel ?? '';
      setWordLabel(effectiveWordLabel);
      setWordDefinition(data.definition ?? '');
      setWordPinyin(data.pinyin ?? '');
      setWordNotes(data.notes);
      finishedOwnerRef.current = null;
      setRoundFinished(false);
      setSummary(null);
      confusableTrackedRef.current = null;
      roundStartRef.current = Date.now();
      setExerciseQuestions(normalizedQuestions);
      setQuestionsOwner(owner);
      setBaseCount(normalizedQuestions.length);
      attemptsRef.current = {};
      firstTryRef.current = [];
      missedListeningRef.current = [];
      setResults([]);
      setStreak(0);
      setHandwritingHint(null);
      setWrittenInstead(null);
      repeatQueueRef.current = [];
      advancingRef.current = false;
      lastAnswerDayRef.current = null;
      setSaveError(null);
      setQuestionIndex(0);
      setCurrentQuestion(normalizedQuestions[0]);
      setSelectedOption('');
      setFillInAnswer(''); // 重置填空答案
      setHintShown(false);
      setTypedNotice(null);
      setHandStrokes([]);
      setPlaced([]);
      // 只有一道题的词重新取题时，题号和题目都可能没变，切题的 effect 不一定跑：只管一道题的都在这里也清掉
      setWriteInstead(false);
      setPartsFailed(false);
      setModeNow(null);
      setWriteUnavailable(false);
      setSkippedAudio(false);
      setShowFeedback(false);
      setIsCorrect(false);
      setEliminated([]);
      setCopyMode(false);
      roundRef.current += 1;
      // 不在这里 updateConfig({ wordId })：追踪器随 wordId 重建，提前改旧追踪器的词，它重建会话时
      // 会拿旧会话号配新词，把上一个词的作答记到这个词上。学习位置也不在这里写，见下面「取到题以后记学习位置」

      trackEvent('exercise_data_loaded', 'exercise', {
        wordId: data.wordId,
        questionCount: normalizedQuestions.length
      });
    } catch (err) {
      if (requestId !== loadRequestRef.current || !mountedRef.current) return;
      const message = err instanceof Error ? err.message : 'Failed to load the exercises';
      trackEvent('exercise_load_failed', 'exercise', {
        wordId: targetWordId,
        error: message
      });

      // 不要回退到默认词：那样会把会话的词覆盖成「发生」，用户前几个模块
      // 学的是 A，练习记录却记在 B 头上。如实报错，让用户重试或离开。
      setExerciseQuestions([]);
      setCurrentQuestion(null);
      // 原始报错（状态码、超时）只记进事件，给学习者看的是能照着做的话
      setError('Couldn’t load the exercises');
    } finally {
      if (requestId === loadRequestRef.current) {
        setLoading(false);
      }
    }
  }, [trackEvent]);

  // 取到题以后记学习位置（练习这一步）。等服务器上的位置取到了再记：提前记会把本地旧位置的时间刷成现在，
  // 另一台设备上的新进度随后到了会被丢掉。只记学习位置里的那个词。
  // 停在小结的不再补记：那时补记的时间是现在，会盖过这期间另一台设备上更新的进度（同 App）
  const summarised = Boolean(summary);
  useEffect(() => {
    if (summarised || !serverStateLoaded || !learningSession.wordId || learningSession.wordId !== wordId || !questionsReady) return;
    updateLearningSession({ wordId, word: wordLabel, module: 'exercise' });
  }, [summarised, serverStateLoaded, learningSession.wordId, wordId, wordLabel, questionsReady, updateLearningSession]);

  const desiredWordId = learningSession.wordId ?? null;

  useEffect(() => {
    // 等会话从 localStorage 恢复后再加载：恢复前不知道要练哪个词；恢复完还没有词就不取（见 noWord）。也等服务器上的位置取回（最多 3 秒）：本机的可能是旧词，
    // 先按它出了题、用户答了几道，随后取到另一台设备上更新的词就得打断或者先存着
    if (!sessionHydrated || !sessionRestored || !desiredWordId) return;
    // 正被带去别处（另一台设备上的位置换了词或步骤，见 useFollowingAway）：不取新词的题，跳走就卸载；没跳成、守卫解除后再看（同 App）
    if (followingAway) return;
    // 这套题是给谁取的也要对上：登录失效退回访客时词可能相同，旧身份下选的、写的答案不能留给新身份提交
    if (desiredWordId !== wordId || exerciseQuestions.length === 0 || questionsForRef.current !== userId) {
      questionsForRef.current = userId;
      // 取题之前先拿学习位置里的词形占位，取到题以后以接口返回的为准。不能每次都拿学习位置里的覆盖：
      // 上面「取到题以后记学习位置」把这里的词形写进学习位置，两边不一致时（学习位置里没有词形，
      // 或是别的词留下的）就你写我、我写你，每一帧都在改，一直停不下来
      setWordLabel(learningSession.word ?? '');
      loadExercises(desiredWordId, learningSession.word);
    }
  }, [sessionHydrated, sessionRestored, followingAway, desiredWordId, learningSession.word, wordId, exerciseQuestions.length, loadExercises, userId]);

  // 有题就是开始了一节。一轮最后补上再考的题、去掉听音题时题数变了，不能当成又开始了一节
  const started = baseCount > 0;
  useEffect(() => {
    if (!started) {
      return;
    }

    trackPageEnter('exercise');
    trackEvent('exercise_session_start', 'exercise', {
      wordId,
      word: wordLabel,
      totalQuestions: baseCountRef.current,
      // 这一轮题开始的时刻：页面不卸载、换了词时不沿用第一次打开的时刻
      startTime: new Date(roundStartRef.current).toISOString()
    });

    return () => {
      trackPageLeave('exercise');
    };
  }, [started, trackEvent, trackPageEnter, trackPageLeave, wordId, wordLabel]);

  useEffect(() => {
    if (!exerciseQuestions.length) {
      return;
    }

    const nextQuestion = exerciseQuestions[questionIndex];
    if (!nextQuestion) {
      return;
    }

    setCurrentQuestion(nextQuestion);
    setShownIndex(questionIndex);
    setSelectedOption('');
    setFillInAnswer(''); // 重置填空答案
    setHintShown(false);
    setTypedNotice(null);
    setHandStrokes([]);
    setPlaced([]);
    // 回到本机记住的作答方式：下一个字的笔画数据可能取得到
    setWriteInstead(false);
    setPartsFailed(false);
    setModeNow(null);
    setWriteUnavailable(false);
    setShowFeedback(false);
    setIsCorrect(false);
    setEliminated([]);
    setCopyMode(false);
    startTimer();
    // 上一题滚下去过的话，新题从头看
    scrollToTop();

    trackEvent('question_display', 'exercise', {
      questionId: nextQuestion.id,
      questionType: nextQuestion.type,
      questionIndex: questionIndex + 1,
      totalQuestions: exerciseQuestions.length,
      repeat: questionIndex >= baseCount
    });
  }, [exerciseQuestions, questionIndex, baseCount, startTimer, trackEvent]);

  // 新题真正换上、反馈收起（Continue 随之消失）以后才放开 Continue。在上面的切题 effect 里放开太早：那时新题号已经
  // 提交，旧题的反馈和 Continue 却还在页面上，这一刻再点会按新题号再前进一次
  useEffect(() => {
    if (!showFeedback) advancingRef.current = false;
  }, [showFeedback, currentQuestion]);

  // Check 和答完以后的 Continue、Write it again 在底栏同一个位置
  const settle = useClickSettle(showFeedback);

  // 快捷键（见 useAnswerKeys）：点的就是页面上的按钮，按钮不能点时按键也不起作用
  const primaryButtonRef = useRef<HTMLButtonElement>(null);
  const answerAudioRef = useRef<HTMLDivElement>(null);
  // 界面上怎么出：补部件、连词成句、听音都照选择题排；补部件的字形题，选的是部件，不写字
  const asPart = currentQuestion !== null && asksForPart(currentQuestion, writeInstead);
  const practice = currentQuestion && asPractice(currentQuestion, writeInstead);
  const ordering = currentQuestion?.order;
  const isFillNow = currentQuestion?.type === 'fill_word' && !asPart;
  // 连词成句排好的一整句；还没排完、中间有空位时是空的
  const wrote = orderText((ordering && currentQuestion && arrangedTiles(placed, currentQuestion.options)) || []);
  // 一、二级第一次练习的写字题照着描：字只在字页上看过一遍，这是第一次动笔。复习、以前练过的默写。笔画取不到就画不出来，也默写
  const wantsTrace = isFillNow && beginner && fillMode === 'write' && !learningSession.reviewMode && !practised;
  const traced = useStrokes(wantsTrace && currentQuestion ? [currentQuestion.correctAnswer] : []);
  // 部件刚等过、没等到（partsFailed）：不再对着空格子等一遍
  const tracing = wantsTrace && (Boolean(traced.data) || !(traced.failed || partsFailed));
  const parts = usePartData(asPart ? currentQuestion?.part : undefined);
  // 正在重新取题时上一套题还在手上，但屏幕上没有：按键不能替它选答案。部件还没画出来时也不能选
  const choosing = !loading && questionsReady && Boolean(currentQuestion) && !isFillNow && !showFeedback && (!asPart || parts.data !== null);
  useAnswerKeys({
    optionCount: choosing ? practice?.options.length ?? 0 : 0,
    onChoose: index => {
      const option = practice?.options[index];
      if (ordering) {
        setPlaced(placeTile(placed, index));
      } else if (option && !eliminated.includes(option)) handleOptionChange(option);
    },
    onBack: ordering && choosing ? () => setPlaced(takeLast(placed)) : undefined,
    primary: primaryButtonRef,
    // 补部件、连词成句答完按空格听结果面板里的那个（面板上第一个按钮）
    audio: showFeedback && (asPart || ordering) ? feedbackRef : answerAudioRef
  });
  // 用鼠标的电脑上打字作答：题目一出来光标就在框里，不用先点一下。触屏设备不这么做，会突然弹出键盘
  const fillInputRef = useRef<HTMLInputElement>(null);
  const typing = isFillNow && fillMode === 'type' && !showFeedback;
  useEffect(() => {
    if (typing && isDesk() && hasMouse()) fillInputRef.current?.focus({ preventScroll: true });
  }, [typing, currentQuestion, questionIndex]);

  // 自己点了 Type instead：直接进框里打字，手机上键盘也跟着出来（手机浏览器只认点按当下的聚焦，所以先同步渲染出输入框）
  const typeInstead = () => {
    flushSync(() => chooseFillMode('type'));
    fillInputRef.current?.focus();
  };

  // 发音由 AudioPlayer 负责，这里只记录埋点
  const playAudio = (id: string) => {
    trackAudioPlay(id, 'exercise-audio');
    trackEvent('audio_play', id, {
      questionId: currentQuestion?.id,
      questionType: currentQuestion?.type,
      audioType: id
    });
  };

  const handleOptionChange = (value: string) => {
    if (!currentQuestion) {
      return;
    }

    if (selectedOption && selectedOption !== value) {
      const nextHesitation = hesitationCount + 1;
      recordHesitation();
      trackEvent('answer_change', 'option-change', {
        questionId: currentQuestion.id,
        from: selectedOption,
        to: value,
        hesitationCount: nextHesitation
      });
    }

    trackSelectionChange('exercise-option', selectedOption, value);
    setSelectedOption(value);
  };

  /** gaveUp：点了「Show me」，想不起来怎么写。按没写出来记一次错（一轮最后会再考），不看结果，直接照着写一遍 */
  const handleSubmit = async (gaveUp = false) => {
    // 这一页正被带去别处（另一台设备换了词或步骤、跳转还没完成）：不收新作答。追踪器这时不建，作答会留在补发队列里，
    // 跳走时随页面一起丢掉
    if (followingAwayRef.current) return;
    // 这一轮已经收尾（会话结束了）：不再收作答，写进去的会落在结束时间之后（见 handleCopyAgain）
    if (finishedOwnerRef.current === ownerKey({ userId, wordId })) return;
    // 正在离开（目标页的代码还在加载）：离开的提醒已经问过，这时新答的没存上就没有机会再提醒
    if (leavingRef.current || reloadingRef.current) return;
    // 上一次 CHECK 还在判分：连点不重复记。按身份和词判断：旧词还在等笔画数据时换到了新词，
    // 新词的 CHECK 不能被旧词卡住（旧词的结果回来时 stillHere() 不成立，会被丢掉）
    const key = ownerKey({ userId, wordId });
    if (gradingRef.current === key) return;
    // 只打了拼音，或者汉字里还夹着拼音（「sheng生」）：不判分。当场全选，接着打的汉字直接换掉它。
    // 要赶在判分禁用输入框之前：iPhone 上一禁用键盘就收起来，之后再聚焦也弹不出来
    if (!gaveUp && currentQuestion && isFillNow && !wholeWord && fillMode === 'type' && needsHanzi(fillInAnswer, currentQuestion.correctAnswer)) {
      setNeedHanzi(true);
      fillInputRef.current?.focus({ preventScroll: true });
      fillInputRef.current?.select();
      return;
    }
    // 打整词：打成也说得通的另一个词，清空、请他换一个，不交、不算错；只打了拼音同上
    if (currentQuestion && wholeWord) {
      const verdict = gradeWholeWord(fillInAnswer, currentQuestion);
      if (verdict === 'empty') return;
      if (verdict === 'also' || verdict === 'pinyin') {
        if (verdict === 'also') {
          trackEvent('also_right', 'fill-input', { questionId: currentQuestion.id, answer: fillInAnswer.trim() });
          setFillInAnswer('');
        }
        setTypedNotice(verdict);
        fillInputRef.current?.focus({ preventScroll: true });
        if (verdict === 'pinyin') fillInputRef.current?.select();
        return;
      }
    }
    gradingRef.current = key;
    setGradingKey(key);
    let submitted: { saved: Promise<void> } | undefined;
    try {
      submitted = await gradeAndQueue(gaveUp);
    } finally {
      if (gradingRef.current === key) gradingRef.current = null;
      if (mountedRef.current) setGradingKey(current => (current === key ? null : current));
    }
    await submitted?.saved;
  };

  /** 判分、排进上报队列。返回存完以后的那一步（包在对象里，免得被 await 一起等掉） */
  const gradeAndQueue = async (gaveUp: boolean): Promise<{ saved: Promise<void> } | undefined> => {
    if (!currentQuestion || !questionStartTime) {
      return;
    }
    // 下面要等（手写判分取笔画数据、存作答）：等完先确认还是这一轮、这个人、这个词，页面也还在
    const owner = { userId, wordId };
    const round = roundRef.current;
    const stillHere = () => mountedRef.current && round === roundRef.current && isCurrentOwner(owner);

    // 检查用户是否已作答
    const writing = isFillNow && fillMode === 'write';
    const hasAnswer = gaveUp ? true : isFillNow ? (writing ? handStrokes.length > 0 : fillInAnswer.trim())
      : ordering ? wrote !== '' && !eliminated.includes(wrote) : selectedOption;
    if (!hasAnswer) {
      return;
    }
    // 用时在点 CHECK 这一刻定下：手写判分要等笔画数据，等的时候切到后台也不算进这道题
    const endTime = new Date();
    // 作答日也在这一刻定下（手写判分要等的时候跨了午夜也不变）；是不是第一次作答要到下面判完分才知道
    const answerDay = todayReviewKey(endTime);
    const activeSeconds = getActiveSeconds();
    const waitFrom = activeNow();
    // 填字题的 options 放的是另一种也对的写法（如「师傅 / 师父」的「父」，见 学习资料制作/工具/step7_build.py 的 ALSO_CORRECT）
    const alsoCorrect = currentQuestion.type === 'fill_word' ? currentQuestion.options ?? [] : [];
    // 手写：按笔画判分（见 gradeWritten），第一次要等笔画数据。取不到、判不了就改用打字
    let written: { result: HandwritingResult; writtenAs: string; instead: WroteInstead | null } | null = null;
    if (writing && !gaveUp) {
      const graded = await gradeWritten(handStrokes, currentQuestion.correctAnswer, alsoCorrect, stillHere, fillPinyin(currentQuestion));
      if (graded.status === 'stale') return;
      if (graded.status === 'unavailable') {
        // 改打字，这道题接着计时：等笔画数据（最长 20 秒）的这段不算进用时
        excludeSince(waitFrom);
        setModeNow('type');
        setWriteUnavailable(true);
        return;
      }
      written = graded;
    }

    const pressed = gaveUp ? 'show-me-button' : 'submit-button';
    trackButtonClick(pressed, gaveUp ? 'Show me' : 'CHECK', {
      questionId: currentQuestion.id
    });

    submitAnswer();
    const currentHesitations = hesitationCount;
    
    // 根据题目类型判断答案是否正确
    let correct = false;
    let userAnswer = '';
    
    if (gaveUp) {
      userAnswer = SHOWN_ANSWER;
    } else if (written) {
      correct = written.result.correct;
      userAnswer = writtenAnswerText(written);
    } else if (isFillNow) {
      userAnswer = fillInAnswer.trim();
      correct = wholeWord ? gradeWholeWord(userAnswer, currentQuestion) === 'right' : gradeTyped(userAnswer, currentQuestion.correctAnswer, alsoCorrect);
    } else {
      const chosen = ordering ? wrote : selectedOption;
      userAnswer = asPart ? partAnswerText(currentQuestion, chosen) : chosen;
      correct = isRightChoice(currentQuestion, chosen, asPart);
    }

    const attemptCount = (attemptsRef.current[currentQuestion.id] ?? 0) + 1;
    attemptsRef.current[currentQuestion.id] = attemptCount;
    if (attemptCount === 1) {
      // 听音、连词成句不排复习，不算今天练过这个词
      if (!isExtraType(currentQuestion.type)) lastAnswerDayRef.current = answerDay;
      firstTryRef.current[currentQuestion.originIndex] = correct;
    }
    // 第一次就答错的题（再练、再选都不算）一轮最后再考一次；再考的题本身不再排队
    if (!correct && attemptCount === 1 && !isRepeat) {
      repeatQueueRef.current = [...repeatQueueRef.current, withChoices(currentQuestion, mixedChoices(currentQuestion, shuffled))];
    }
    // 选择题第一次选错：先不揭晓，划掉这一项再选（剩下至少两项才有得选）
    const canChooseAgain = !isFillNow && !correct && eliminated.length === 0 && (practice?.options.length ?? 0) - 1 >= 2;
    const segment = currentQuestion.originIndex;
    if (canChooseAgain) {
      // 连词成句：排错的留在原处，自己改
      setEliminated([ordering ? wrote : selectedOption]);
      setSelectedOption('');
      setStreak(0);
      setResults(prev => {
        if (prev[segment] !== undefined) return prev;
        const marked = [...prev];
        marked[segment] = false;
        return marked;
      });
      startTimer();
    } else {
      setIsCorrect(correct);
      setHandwritingHint(written && !correct ? describeHandwriting(written.result) : null);
      setWrittenInstead(written?.instead ?? null);
      // 连对只算第一次就答对的：划掉一项后改选对的、再考一次答对的都不加也不清零，和进度条的颜色一致
      setStreak(prev => (correct ? (attemptCount === 1 ? prev + 1 : prev) : 0));
      setResults(prev => {
        const marked = [...prev];
        if (isRepeat) {
          if (correct) marked[segment] = true;
        } else if (marked[segment] === undefined) {
          marked[segment] = correct;
        }
        return marked;
      });
      if (gaveUp) {
        setCopyMode(true);
        setHandStrokes([]);
        startTimer();
      } else {
        setShowFeedback(true);
      }
    }

    const confidenceLevel = currentHesitations === 0 ? 5 : Math.max(1, 5 - currentHesitations);

    const record: ExerciseData = {
      questionId: currentQuestion.id,
      questionType: currentQuestion.type,
      questionContent: currentQuestion.question,
      userAnswer: userAnswer,
      correctAnswer: currentQuestion.correctAnswer,
      isCorrect: correct,
      startTime: questionStartTime,
      endTime,
      tzOffset: endTime.getTimezoneOffset(),
      responseTimeSeconds: activeSeconds,
      hesitationCount: currentHesitations,
      confidenceLevel,
      attemptCount,
      attemptId: newAttemptId(),
      // 照着再打的那次答案就在眼前，不算用了提示
      ...(wholeWord ? { hintUsed: hintShown && !copyMode, contentVersion: currentQuestion.contentVersion } : {}),
      ...(isExtraType(currentQuestion.type) ? { extra: { selectedAnswer: userAnswer, options: currentQuestion.options } } : {})
    };
    const recordOwner = owner;
    changeInFlight(recordOwner, 1);
    const recordTask = pendingRecordRef.current.then(async () => {
      // 排在前面的作答还没存完时身份或词变了（登录失效退回访客等）：这条不再发
      if (!isCurrentOwner(recordOwner)) return;
      // 前面有没存上的作答：先按顺序重传；还传不上，这条也排到它们后面，不抢先入库。
      // 后端按到达顺序认一道题的第一次作答，抢先入库会把第二次当成第一次，掌握度和复习日程都算错
      // 刚传失败过（RECORD_RETRY_GAP_MS 内）就不再试，直接排到后面，收尾时统一再试
      const recentlyFailed = failedRecordsRef.current.some(f => f.userId === recordOwner.userId && f.wordId === recordOwner.wordId)
        && performance.now() - lastRecordFailAtRef.current < RECORD_RETRY_GAP_MS;
      if (recentlyFailed || !(await flushFailedRecords(recordOwner))) {
        if (isCurrentOwner(recordOwner)) failedRecordsRef.current.push({ ...recordOwner, record });
        return;
      }
      const saved = await trackExercise(record).catch(() => false);
      if (!saved) lastRecordFailAtRef.current = performance.now();
      if (!saved && isCurrentOwner(recordOwner)) failedRecordsRef.current.push({ ...recordOwner, record });
    }).finally(() => {
      changeInFlight(recordOwner, -1);
    });
    pendingRecordRef.current = recordTask;
    const question = currentQuestion;
    const responseTime = activeSeconds;
    return {
      saved: recordTask.then(() => {
        // 存的时候换了人或词、离开了页面：事件也别记进新会话
        if (!stillHere()) return;
        trackEvent('exercise_submit', pressed, {
          questionId: question.id,
          questionType: question.type,
          isCorrect: correct,
          responseTime,
          hesitationCount: currentHesitations,
          selectedAnswer: userAnswer,
          correctAnswer: question.correctAnswer,
          attemptCount,
          copy: copyMode,
          repeat: isRepeat
        });
      })
    };
  };

  // 填字题答错后照着再写（打）一遍：收起反馈，答案字放在题目卡里对照
  const handleCopyAgain = () => {
    // 收尾（存作答、结束会话、跳转）进行中：再进入作答，几百毫秒后页面会突然跳走。
    // 已经点了 Continue、下一题还没换上：再进入照写会盖掉切题时的复位，重考同一道题时直接显示答案
    if (finishingRef.current || advancingRef.current) return;
    // 这一轮已经收尾：作答都存好、会话已经结束，只是跳转没成（被取消、整页跳转还没完成）。这时只能点 Continue 再走，
    // 不能再作答：新作答会写进已经结束的会话，时间在结束之后、也不算进它的时长
    if (finishedOwnerRef.current === ownerKey(ownerRef.current)) return;
    trackButtonClick('copy-again-button', fillMode === 'write' ? 'Write it again' : 'Type it again', {
      questionId: currentQuestion?.id
    });
    flushSync(() => {
      setCopyMode(true);
      setShowFeedback(false);
      // 收尾没存上后又去再写一遍：再写的那次提交会先补传没存上的作答，旧提示留着会在传成功后仍说「没存上」。
      // 没存上的作答还在 failedRecordsRef 里，下次收尾还传不上会再提示
      setSaveError(null);
      setIsCorrect(false);
      setHandStrokes([]);
      setFillInAnswer('');
      setTypedNotice(null);
    });
    // 再打一遍：直接进框里，同 typeInstead（手写时没有输入框，这句不起作用）
    fillInputRef.current?.focus();
    startTimer();
  };

  /**
   * 听音题：现在不方便听（这次打开期间后面的词、复习里也不再出），或者录音放不出来（failed）。它不排复习，直接去掉，不换别的题。
   * 它总是第一道；最后重考时又放不出来，就当看过了往下走
   */
  const skipListening = (failed = false) => {
    if (showFeedback || advancingRef.current) return;
    if (!failed) goQuiet();
    if (isRepeat) {
      void handleContinue();
      return;
    }
    const rest = exerciseQuestions.filter(question => question.type !== 'listen');
    if (rest.length === 0) return;
    advancingRef.current = true;
    repeatQueueRef.current = repeatQueueRef.current.filter(question => question.type !== 'listen');
    missedListeningRef.current = exerciseQuestions.filter(question => question.type === 'listen' && firstTryRef.current[question.originIndex] === false);
    firstTryRef.current = [];
    setResults([]);
    setSkippedAudio(failed);
    setBaseCount(rest.length);
    setExerciseQuestions(rest.map((question, originIndex) => ({ ...question, originIndex })));
  };

  const handleContinue = async () => {
    if (advancingRef.current) return;
    trackButtonClick('continue-button', 'CONTINUE', {
      questionIndex: questionIndex + 1,
      totalQuestions: exerciseQuestions.length
    });

    // 一轮做完：第一次答错的题接在后面再考一次
    if (questionIndex === exerciseQuestions.length - 1 && repeatQueueRef.current.length > 0) {
      const repeats = repeatQueueRef.current;
      repeatQueueRef.current = [];
      trackEvent('repeat_round', 'continue-button', { questionIds: repeats.map(q => q.id) });
      advancingRef.current = true;
      setExerciseQuestions([...exerciseQuestions, ...repeats]);
      setQuestionIndex(questionIndex + 1);
      return;
    }

    if (questionIndex < exerciseQuestions.length - 1) {
      trackEvent('next_question', 'continue-button', {
        completedQuestionIndex: questionIndex + 1,
        remainingQuestions: exerciseQuestions.length - questionIndex - 1
      });
      advancingRef.current = true;
      setQuestionIndex(questionIndex + 1);
      return;
    }

    if (finishingRef.current) return;
    finishingRef.current = true;
    setFinishing(true);
    // 「没存上」的提示留到真的存上再撤（见 finishWord）：先撤的话，重试时底栏换成另一组按钮、又换回来
    let navigating = false;
    try {
      navigating = await finishWord();
    } finally {
      // 跳走了：按钮一直锁到页面卸载，不让「再写一次」在跳走前又能点
      if (!navigating && mountedRef.current) {
        finishingRef.current = false;
        setFinishing(false);
      }
    }
  };

  /**
   * 把没存上的作答按作答顺序逐条重传，遇到传不上的就停（后面的不越过它）。
   * 全部传上返回 true。只传这个人、这个词的：别的已经发不出去了（追踪器换成了新会话）
   */
  const flushFailedRecords = async (owner: { userId: string; wordId: number }): Promise<boolean> => {
    failedRecordsRef.current = failedRecordsRef.current.filter(f => f.userId === owner.userId && f.wordId === owner.wordId);
    for (const item of [...failedRecordsRef.current]) {
      const saved = await trackExercise(item.record).catch(() => false);
      if (!saved) lastRecordFailAtRef.current = performance.now();
      if (!isCurrentOwner(owner) || !saved) return false;
      failedRecordsRef.current = failedRecordsRef.current.filter(f => f !== item);
    }
    return true;
  };

  /** 本级学了几个词（同首页的进度）。查不到、等太久就不显示 */
  const fetchLevelProgress = async (owner: { userId: string; wordId: number }): Promise<WordSummary['level']> => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), NEXT_REVIEW_WAIT_MS);
    try {
      const result = await fetchJson<{ success: boolean; data: { overallProgress: { hskLevel?: number; levels?: Record<string, { words: number; studied: number }> } } }>(
        `/api/analytics/user/${owner.userId}/dashboard?maxLevel=${MAX_LEVEL}`, { cache: 'no-store', signal: controller.signal });
      const { hskLevel, levels } = result.data.overallProgress;
      const progress = hskLevel ? levels?.[String(hskLevel)] : undefined;
      return hskLevel && progress && progress.studied > 0 ? { hskLevel, ...progress } : null;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  };

  /** 复习时：今天还有几个词没复习（同复习列表：今天复习过的不算，混合复习里没做完的也算）。查不到、等太久为 null */
  const fetchDueLeft = async (owner: { userId: string; wordId: number }, reviewed: number[]): Promise<number | null> => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), NEXT_REVIEW_WAIT_MS);
    try {
      const result = await fetchJson<{ success: boolean; data: { word_id: number }[] }>(
        `/api/review/user/${owner.userId}/due?limit=200`, { cache: 'no-store', signal: controller.signal });
      return stillToReview(unfinishedRound(owner.userId), result.data.map(item => item.word_id), reviewed)
        // 刚做完的这个词正好也在没做完的轮里（混合复习中途关掉了）：不算
        .filter(id => id !== owner.wordId || !reviewed.includes(id)).length;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  };

  /** 收尾。返回是否已经跳转离开本页（没跳成、被取消都是 false，按钮要解开） */
  const finishWord = async (): Promise<boolean> => {
    // 先等在途的作答存完，再把没存上的逐条重传；仍有没存上的就停在这里，
    // 不结束会话、不记成今天已复习：作答丢了，复习日程和掌握度都会算错。
    // 每等一次都核对页面还在、身份和词没变：变了就到此为止，不往新会话里重传、不结束新会话、不跳转
    const owner = { userId, wordId };
    const alive = () => mountedRef.current && !leavingRef.current && isCurrentOwner(owner);
    await pendingRecordRef.current;
    if (!alive()) return false;
    const flushed = await flushFailedRecords(owner);
    if (!alive()) return false;
    if (!flushed) {
      setSaveError('Couldn’t save your answers. Check your connection and try again.');
      setSaveFailures(n => n + 1);
      return false;
    }
    setSaveError(null);
    // 这一轮的「做完了」只记一次：收尾以后跳转没成（被别的跳转取消）、再点 Continue 会再走一遍收尾
    const firstFinish = finishedOwnerRef.current !== ownerKey(owner);
    finishedOwnerRef.current = ownerKey(owner);
    setRoundFinished(true);
    firstPractice.set(null);

    if (firstFinish) {
      trackEvent('exercise_complete', 'exercise-end', {
        totalQuestions: exerciseQuestions.length,
        totalTime: Date.now() - roundStartRef.current,
        sessionId: sessionInfo?.sessionId
      });
    }

    // 主线收尾环节：若本词存在易混淆词，先进入辨析再看学习分析。
    // 必须在 endSession 之前查询并埋点：endSession 会发出最后一批事件并把追踪器
    // 标记为已结束，之后记的事件只在关页时补发一次（站内跳走就丢了）。
    let confusablePairId: number | null = null;
    let confusableAttempted = false;
    try {
      // 带上身份：后端只在两个词分别掌握到一定程度、这一对还没练过关时才带出（论文 2.2.4）
      const resp = await authenticatedGet(`/api/confusable/for-word/${wordId}`);
      const result = await resp.json();
      if (!alive()) return false;
      if (result.success && result.pair_id) {
        confusablePairId = result.pair_id;
        confusableAttempted = result.attempted === true;
        if (confusableTrackedRef.current !== ownerKey(owner)) {
          confusableTrackedRef.current = ownerKey(owner);
          trackEvent('confusable_step', 'exercise-end', { wordId, pairId: result.pair_id });
        }
      }
    } catch {
      // 查询失败不阻塞主流程
    }
    if (!alive()) return false;

    // 结束会话没得到确认就再试一次；还不行也往下走（作答都存好了），页面卸载时追踪器会再结束一次
    if (!(await endSession(true)) && alive()) await endSession(true);
    if (!alive()) return false;

    // 复习模式下这个词的练习做完了：今天的复习列表不再显示它（作答万一没记下，也不会一直重复同一个词）。
    // 只在做完时记，点开始复习时不记：中途退出的词还要留在列表里。
    // 最后一道题是今天答的才记：收尾拖过午夜（停在反馈界面过夜）时，这是昨天的复习，服务器按昨天的作答排期，
    // 今天到期时不能被当成「今天已复习」藏起来（同 App）
    // 日期只取一次：判断和写入用同一个（恰好在中间跨过午夜时不会一个按昨天、一个按今天）
    const today = todayReviewKey();
    let reviewed = learningSession.reviewDate === today ? learningSession.reviewedWordIds ?? [] : [];
    if (learningSession.reviewMode && lastAnswerDayRef.current === today) {
      reviewed = [...reviewed.filter(id => id !== wordId), wordId];
      updateLearningSession({ reviewedWordIds: reviewed, reviewDate: today });
    }

    if (confusablePairId) {
      // 等跳转的结果：没跳成（页面代码加载失败、被别的跳转取消）时按钮要解开，不能一直转圈。
      // 以前做过这一对的辨析题、没全对才再带出：辨析页直接展开讲解。
      // 换掉练习页这一条历史（同小结）：从辨析页按后退不会回来又从头练一遍刚做完的词
      return router.replace(`/confusable-words?pair=${confusablePairId}&from=exercise${confusableAttempted ? '&revisit=1' : ''}`)
        .catch(() => false);
    }

    const [nextReviewAt, level, dueLeft] = await Promise.all([
      fetchNextReview(owner).then(next => next ?? null),
      learningSession.reviewMode ? null : fetchLevelProgress(owner),
      learningSession.reviewMode ? fetchDueLeft(owner, [...reviewed, ...reviewedInRounds(owner.userId)]) : null
    ]);
    if (!alive()) return false;
    const round = exerciseQuestions.slice(0, baseCount);
    setSummary({
      owner: ownerKey(owner),
      firstTries: [...missedListeningRef.current.map(() => false), ...round.map(question => firstTryRef.current[question.originIndex] === true)],
      missed: [...missedListeningRef.current, ...round.filter(question => firstTryRef.current[question.originIndex] !== true)],
      nextReviewAt,
      level,
      dueLeft
    });
    return false;
  };

  // 有作答没存上时离开（顶栏、返回、关页面）：先问一句。留下来点 Continue 还能重传；
  // 执意离开，这些作答就丢了，会话也按没做完结束（见下面追踪器配置里的 isComplete）
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const leavingSummaryRef = useRef(false);
  const confirmLeave = useLeaveGuard({
    hasUnsaved: () => hasUnsavedAnswers(),
    prompt: LEAVE_UNSAVED_PROMPT,
    onLeaving: () => {
      leavingRef.current = true;
    },
    // 改用整页跳转时马上复位：一轮做完以后跳转没成，要能再点 Continue。但不再接受作答（页面马上换掉，见 handleSubmit）
    onStay: reloading => {
      leavingRef.current = false;
      reloadingRef.current = reloading;
      if (!reloading) leavingSummaryRef.current = false;
    }
  });

  // 左上角退出（同 App）：复习时回今天的复习列表，平时回首页。已经答过的题都已提交，照常算。
  // 先问再走：等到 routeChangeStart 再拦的话，router.push 会带着取消的错误拒绝，收尾、按钮都得另外处理这个拒绝
  const reviewing = Boolean(learningSession.reviewMode);
  const exitLabel = reviewing ? 'Back to reviews' : 'Back to home';
  const handleExit = () => {
    trackButtonClick('leave-button', exitLabel);
    if (confirmLeave()) router.push(reviewing ? afterWordRoute(learningSession) : '/');
  };

  // 从小结离开（同 App）：换掉这一条历史，之后按后退不会回到练习页、又从头练刚做完的词。只跳转，不改学习位置
  // （停在小结期间别的设备可能已经学到别处），复习状态由首页自己收。跳转途中再点、再按回车不算，没跳成再解开。
  // 目标页的代码没取到时 Next 改成整页跳转、同时告诉这里「没跳成」：页面马上就换，不解开（等太久没换由 onStay 解开）；
  // 整页跳转会多一条历史，紧接着用 replace 跳同一个地址盖掉它（同自评页）
  const leaveSummary = (path: string) => {
    if (leavingSummaryRef.current) return;
    leavingSummaryRef.current = true;
    void router.replace(path).catch(() => false).then(ok => {
      if (ok) return;
      if (reloadingRef.current) window.location.replace(path);
      else leavingSummaryRef.current = false;
    });
  };

  const handleRetry = () => {
    // 正被带去别处（学习位置换了词、或被清空正回首页）：不取这一页的题
    if (followingAway || !desiredWordId) return;
    trackButtonClick('retry-button', 'Try again');
    // 用会话里的目标词：加载失败时本地 wordId 没有更新，可能还是初始值 1
    loadExercises(desiredWordId, learningSession.word);
  };

  if (noWord) return <NoWordNotice />;

  // 恢复还没完、这个身份还没开始取题（上一个身份的报错、题目还在）、或手上的题不是这个身份这个词的（身份或词刚变、
  // 新题还没回来的那一帧）：都先显示加载中，不让人答别的身份、别的词的题
  const waiting = loading || !sessionRestored || questionsForRef.current !== userId || (exerciseQuestions.length > 0 && !questionsReady);
  if (waiting || error || !currentQuestion) {
    return (
      <Screen nav={<NavBar left={<NavIconButton kind="close" label={exitLabel} onClick={handleExit} />} />}>
        {waiting ? <Loading>Loading the exercises…</Loading> : <LoadError title={error ?? 'Couldn’t load the exercises'} onRetry={handleRetry} />}
      </Screen>
    );
  }

  if (summary) {
    return (
      <PracticeSummary
        result={summary}
        wordLabel={wordLabel}
        word={word}
        definition={wordDefinition}
        audioRef={answerAudioRef}
        primaryRef={primaryButtonRef}
        onPlay={() => trackAudioPlay(wordLabel, 'summary-audio')}
        reviewing={reviewing}
        hiddenToday={reviewing && reviewedToday(learningSession).includes(wordId)}
        fullMeaning={beginnerWord}
        exitLabel={exitLabel}
        onExit={() => {
          trackButtonClick('leave-button', exitLabel);
          leaveSummary(reviewing ? afterWordRoute(learningSession) : '/');
        }}
        onNextWord={() => leaveSummary('/word-learning-entrance')}
        onProgress={() => leaveSummary('/learning-dashboard')}
        // next=1：直接开始下一个到期的词；都做完了就停在那一页
        onContinueReview={() => leaveSummary('/today-review?next=1')}
        onHome={() => leaveSummary('/')}
      />
    );
  }

  const isFill = isFillNow;
  const isWriting = isFill && fillMode === 'write';
  // 听音题：答完以前按空格是再听一遍
  const listening = currentQuestion.type === 'listen';
  // 说听不了就收尾、没存上：这道还没答，底栏给「Try again」；选了一项就还是 Check
  const retryHere = saveError !== null && listening && !selectedOption;
  const retried = (attemptsRef.current[currentQuestion.id] ?? 1) > 1;
  const filledSentence = isFill && practice ? answerSentence(practice, word) : null;
  // 填字题答错：先照着再写一遍，也可以直接往下
  const copyFirst = isFill && showFeedback && !isCorrect;
  // 回车点哪个：平时先再写一遍。已经收尾只是没跳成（不能再写）时是 Continue；收尾没存上时只有「Try again」一个按钮
  const enterContinues = !copyFirst || roundFinished;
  const canHear = isFill || asPart || isHanzi(currentQuestion.correctAnswer);
  // 正在答的那一段：第一次选错后再选、一轮最后再考时是琥珀色（results 里已经记了错），揭晓以后按结果上色
  const states = Array.from({ length: baseCount }, (_, i): QuestionState => {
    if (i === currentQuestion.originIndex && !showFeedback) return results[i] === false ? 'again' : 'now';
    return results[i] === undefined ? 'todo' : results[i] ? 'right' : 'wrong';
  });

  // 打整词：给出来的第一个字（点了按钮，或者上次答错、一打开就给）
  const hint = wholeWord && !copyMode && (hintShown || currentQuestion.startWithHint) ? firstCharacter(currentQuestion) : null;

  return (
    <Screen
      wide
      nav={(
        <PracticeNav
          exitLabel={exitLabel}
          onExit={handleExit}
          states={states}
          again={isRepeat}
          at={isRepeat ? questionIndex - baseCount + 1 : questionIndex + 1}
          total={isRepeat ? exerciseQuestions.length - baseCount : baseCount}
        />
      )}
      footer={(
        <>
          {/* 用 onClickCapture：onClick 会被主按钮的防连点拦半秒（离上一次点 Continue 太近）。没作答时 Check 本来就是灰的，
              连点的第二下落不到它上面；再考认得的词时有人选得很快，第一下 Check 不能没反应 */}
          {/* 收尾没存上时一般停在结果面板上（见下面的 action）。最后只剩重考的听音题、学习者说听不了时没有结果面板：在这里说、在这里再试 */}
          {saveError && <NoticeLine key={saveFailures} role="alert" data-save-error="" className="mb-3">{saveError}</NoticeLine>}
          {retryHere ? (
            <PrimaryButton ref={primaryButtonRef} onClick={() => void handleContinue()} loading={finishing}>Try again</PrimaryButton>
          ) : <PrimaryButton
            ref={primaryButtonRef}
            onClickCapture={() => void handleSubmit()}
            loading={grading || finishing}
            disabled={followingAway || (isFill ? (isWriting ? handStrokes.length === 0 : !fillInAnswer.trim())
              : ordering ? wrote === '' || eliminated.includes(wrote) : !selectedOption)}
          >
            Check
          </PrimaryButton>}
          <KeyHint>{choosing && <><Key>1</Key> to <Key>{practice!.options.length}</Key> choose, </>}{ordering && <><Key>⌫</Key> undo, </>}<Key>Enter</Key> {retryHere ? 'try again' : 'check'}{listening && <>, <Key>Space</Key> listen</>}</KeyHint>
        </>
      )}
      sheet={showFeedback && (
        <AnswerSheet
          ref={feedbackRef}
          question={practice!}
          wordLabel={wordLabel}
          word={word}
          definition={wordDefinition}
          correct={isCorrect}
          retried={retried}
          streak={streak}
          comesBack={!isRepeat && firstTryRef.current[currentQuestion.originIndex] === false}
          wrongPick={isFill || ordering ? undefined : isCorrect ? eliminated[0] : selectedOption}
          {...(asPart ? { about: currentQuestion.part?.note, wrongOne: currentQuestion.part && wrongPart(currentQuestion.part, isCorrect ? eliminated[0] : selectedOption, parts.data) } : {})}
          whole={sentenceToSay(currentQuestion, wrote)}
          speak={asPart || Boolean(ordering)}
          fill={isFill ? { mode: fillMode, strokes: handStrokes, text: fillInAnswer, hint: handwritingHint, instead: writtenInstead } : undefined}
          notes={notesFrom(word?.notes, wordNotes)}
          onPlay={playAudio}
          action={(
            <>
              {/* 收尾没存上：提示下面只留一个「Try again」，不让人在「再写一次」和 Continue 之间猜该点哪个 */}
              {saveError && <NoticeLine key={saveFailures} role="alert" data-save-error="" className="mb-3">{saveError}</NoticeLine>}
              {copyFirst && !saveError ? (
                // 竖屏上下排；横过来的手机上按钮在右边一栏，照样上下排。又窄又矮的（320×568）左右排：上下排时释义被按钮盖住
                <div className="flex flex-col gap-2.5 short:gap-2 short:narrow:flex-row-reverse short:narrow:[&>button]:px-2">
                  <PrimaryButton ref={enterContinues ? undefined : primaryButtonRef} {...settle(handleCopyAgain)} disabled={finishing || roundFinished} data-copy-again="">
                    {isWriting ? 'Write it again' : 'Type it again'}
                  </PrimaryButton>
                  <SecondaryButton onCard ref={enterContinues ? primaryButtonRef : undefined} {...settle(handleContinue)} loading={finishing} data-feedback-continue="">Continue</SecondaryButton>
                </div>
              ) : (
                <PrimaryButton ref={primaryButtonRef} {...settle(handleContinue)} loading={finishing} data-feedback-continue="">{saveError ? 'Try again' : 'Continue'}</PrimaryButton>
              )}
              <KeyHint onCard><Key>Enter</Key> {saveError ? 'try again' : enterContinues ? 'continue' : isWriting ? 'write it again' : 'type it again'}{canHear && <>, <Key>Space</Key> listen</>}</KeyHint>
            </>
          )}
        />
      )}
    >
      {asPart && currentQuestion.part ? (
        <PartQuestion
          key={shownIndex}
          question={{ ...currentQuestion, part: currentQuestion.part }}
          parts={parts}
          word={wordLabel}
          pinyin={word?.pinyin ?? wordPinyin}
          definition={wordDefinition}
          selected={selectedOption}
          eliminated={eliminated}
          revealed={showFeedback}
          correct={isCorrect}
          onChoose={handleOptionChange}
          onUnavailable={() => {
            trackEvent('part_failed', 'part-question', { questionId: currentQuestion.id });
            insteadOfPart();
            setPartsFailed(true);
          }}
          onWriteInstead={() => {
            trackButtonClick('write-instead-button', 'Write it instead', { questionId: currentQuestion.id });
            insteadOfPart();
          }}
          gridRef={optionsRef}
          noticeRef={tryAgainRef}
        />
      ) : ordering ? (
        <OrderCard
          key={shownIndex}
          puzzle={ordering}
          tiles={currentQuestion.options}
          placed={placed}
          onPlace={setPlaced}
          wrongAnswer={eliminated[0]?.split(' ') ?? null}
          revealed={showFeedback}
          correct={isCorrect}
          checkRef={primaryButtonRef}
          lineRef={optionsRef}
          onPlay={() => playAudio('order-hint')}
        />
      ) : (
        <QuestionCard
          question={practice!}
          word={wordLabel}
          mode={fillMode}
          revealed={showFeedback}
          selected={selectedOption}
          beginner={beginnerWord}
          copying={copyMode && !tracing}
          copyPinyin={word?.pinyin ?? wordPinyin}
          tracing={tracing}
          sentence={filledSentence}
          // 空格键：填字题放整句，选择题放选项里正确的那个词
          sentenceAudioRef={isFill ? answerAudioRef : undefined}
          onPlaySentence={() => playAudio('answer-sentence')}
          prompt={listening ? {
            title: 'Which word do you hear?',
            stem: <ListenStem key={shownIndex} id={currentQuestion.id} audio={currentQuestion.audio ?? ''} buttonRef={showFeedback ? undefined : answerAudioRef as React.RefObject<HTMLSpanElement>} onPlay={() => playAudio('listen-question')} onFailed={() => skipListening(true)} />
          } : undefined}
        >
          {/* 填字题答完以后作答区收起：写的（打的）字缩小放进结果面板，和标准写法并排 */}
          {!isFill ? (
            <>
              <OptionGrid
                options={currentQuestion.options}
                answer={currentQuestion.correctAnswer}
                selected={selectedOption}
                eliminated={eliminated}
                revealed={showFeedback}
                optionAudio={currentQuestion.optionAudio}
                wrongOf={option => wrongOption(practice!, option)}
                onChoose={handleOptionChange}
                onPlay={index => playAudio(`option-${index}`)}
                gridRef={optionsRef}
                noticeRef={tryAgainRef}
                answerAudioRef={listening && !showFeedback ? undefined : answerAudioRef}
              />
              {skippedAudio && questionIndex === 0 && !showFeedback && eliminated.length === 0 && (
                <InfoLine role="status" className="mt-4 px-1">The recording didn’t play, so we skipped that question.</InfoLine>
              )}
              {listening && !showFeedback && (
                <TextButton disabled={finishing} onClick={() => {
                  trackButtonClick('cannot-listen-button', 'I can’t listen right now', { questionId: currentQuestion.id });
                  skipListening();
                }}
                >
                  I can’t listen right now
                </TextButton>
              )}
            </>
          ) : !showFeedback && (wholeWord ? (
            <WholeWordAnswer
              text={fillInAnswer}
              onText={(text) => { setFillInAnswer(text); setTypedNotice(null); }}
              onSubmit={() => void handleSubmit()}
              notice={typedNotice}
              hint={hint}
              onShowHint={copyMode ? undefined : () => {
                trackButtonClick('show-hint-button', 'Show the first character', { questionId: currentQuestion.id });
                setHintShown(true);
                fillInputRef.current?.focus({ preventScroll: true });
              }}
              inputRef={fillInputRef}
            />
          ) : (
            <FillAnswer
              mode={fillMode}
              strokes={handStrokes}
              onStrokes={setHandStrokes}
              text={fillInAnswer}
              onText={setFillInAnswer}
              onSubmit={() => void handleSubmit()}
              onTypeInstead={typeInstead}
              onWriteInstead={() => chooseFillMode('write')}
              locked={grading}
              needHanzi={needHanzi}
              writeUnavailable={writeUnavailable}
              inputRef={fillInputRef}
              trace={tracing ? traced.data?.[currentQuestion.correctAnswer]?.strokes ?? [] : null}
              onShowMe={beginner && !tracing && !copyMode ? () => void handleSubmit(true) : undefined}
              beginner={beginner}
            />
          ))}
        </QuestionCard>
      )}
      {partsFailed && !showFeedback && (
        <div ref={partsFailedRef} className="mt-4 short:mt-3 scroll-mb-5"><InfoLine role="status" className="px-1">The parts didn’t load, so write it instead.</InfoLine></div>
      )}
    </Screen>
  );
};

export default Exercise;
