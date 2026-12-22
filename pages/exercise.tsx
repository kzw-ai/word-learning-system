import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/router';
import { Button } from "@/components/ui/button";
import { AlertCircle } from 'lucide-react';
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Label } from "@/components/ui/label";
import { useComprehensiveTracking } from '@/hooks/useTimeTracking';
import { fetchWordExercises } from '@/src/lib/apiClient';
import { authenticatedGet } from '@/src/lib/authClient';
import type { ExerciseQuestionPayload } from '@/src/lib/types';
import { useLearningContext } from '@/src/context/LearningContext';
import { afterWordRoute, todayReviewKey, useFollowingAway, useLearningSession, useStudyingMark } from '@/src/context/LearningSessionContext';
import { isSingleCharacter, useLearningNavigation, resolveModuleLabel } from '@/src/hooks/useLearningNavigation';
import { useWordData } from '@/hooks/useWordData';
import AudioPlayer from '@/components/AudioPlayer';
import StepProgress from '@/components/learning/StepProgress';
import { completeSentence, parseFillHint } from '@/src/lib/fillHint';
import { gradeHandwriting, loadCharacterData, type Stroke } from '@/src/lib/handwriting';
import { activeNow } from '@/src/lib/activeClock';
import type { ExerciseData } from '@/utils/timeTracker';
import HandwritingPad, { HandwritingThumb } from '@/components/learning/HandwritingPad';
import StrokeOrderAnimation from '@/components/learning/StrokeOrderAnimation';

const DEFAULT_WORD_ID = 1;
const DEFAULT_WORD_NAME = '发生';

/** 收尾时作答没存上的提示。放在答对 / 答错的反馈卡里面：白底小框加警示图标，文字用正文色，免得被当成答题反馈的一部分 */
function SaveErrorNotice({ message, className = '' }: { message: string; className?: string }) {
  return (
    <p role="alert" data-save-error="" className={`flex items-start gap-2 rounded-xl bg-white border border-slate-200 px-3 py-2.5 text-sm font-semibold text-slate-800 ${className}`}>
      <AlertCircle size={18} className="shrink-0 mt-px text-rose-600" aria-hidden="true" />
      <span>{message}</span>
    </p>
  );
}

const LEAVE_UNSAVED_PROMPT = 'Some of your answers haven’t been saved yet. Leave anyway? They will be lost.';
// 作答传不上之后多久内的新作答不逐题重试前面没存上的（见 lastRecordFailAtRef，同 App）
const RECORD_RETRY_GAP_MS = 15_000;

/** 一次作答的编号：重传沿用同一个，服务器据此认出重复，不多记一条 */
const newAttemptId = (): string =>
  typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;

type ExerciseType = ExerciseQuestionPayload['type'];
type ExerciseQuestion = ExerciseQuestionPayload;

/**
 * 归一化作答后再比对：去首尾空白、全角转半角、英文统一小写。
 * 只吸收输入法差异，不放宽正确性判定。
 */
const normaliseAnswer = (value: string): string =>
  value
    .trim()
    .replace(/[！-～]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0))
    .replace(/　/g, ' ')
    .toLowerCase();

/** 再考时选项换个顺序，不能靠记位置 */
const shuffled = <T,>(items: T[]): T[] => {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
};

const Exercise = () => {
  const router = useRouter();
  const isReviewMode = router.query.mode === 'review';
  const isTestMode = router.query.mode === 'test';
  const { userId } = useLearningContext();
  const { session: learningSession, hydrated: sessionHydrated, restored: sessionRestored, serverStateLoaded, updateSession: updateLearningSession } = useLearningSession();
  const initialWordId = learningSession.wordId ?? DEFAULT_WORD_ID;
  const initialWordLabel = learningSession.word ?? DEFAULT_WORD_NAME;
  const { previous, next, goTo } = useLearningNavigation('exercise');
  const [exerciseQuestions, setExerciseQuestions] = useState<ExerciseQuestion[]>([]);
  const [currentQuestion, setCurrentQuestion] = useState<ExerciseQuestion | null>(null);
  // 填字题括号里的拼音提示，单独说明（见 src/lib/fillHint.ts）
  const fillHint = currentQuestion?.type === 'fill_word' ? parseFillHint(currentQuestion.question) : null;
  const [selectedOption, setSelectedOption] = useState('');
  const [fillInAnswer, setFillInAnswer] = useState(''); // 填空题答案
  // 填字题默认手写（论文 3.2 节）；也可以改用打字（电脑上用鼠标不好写），选择记在本机
  const [fillMode, setFillMode] = useState<'write' | 'type'>('write');
  const [handStrokes, setHandStrokes] = useState<Stroke[]>([]);
  useEffect(() => {
    try {
      if (localStorage.getItem('fill-input-mode') === 'type') setFillMode('type');
    } catch {
      /* 读不了就用默认的手写 */
    }
  }, []);
  // 填字题一出来就预先取答案字的笔画数据，点 CHECK 时不用等
  useEffect(() => {
    if (currentQuestion?.type === 'fill_word') loadCharacterData(currentQuestion.correctAnswer).catch(() => undefined);
  }, [currentQuestion]);
  // 取不到答案字的笔画数据、没法判手写：这一页先改用打字并说明原因（不改记在本机的选择，下次照旧手写）
  const [writeUnavailable, setWriteUnavailable] = useState(false);
  const chooseFillMode = (mode: 'write' | 'type') => {
    setWriteUnavailable(false);
    setFillMode(mode);
    try {
      localStorage.setItem('fill-input-mode', mode);
    } catch {
      /* 存不了就只在这一页有效 */
    }
  };
  const [showFeedback, setShowFeedback] = useState(false);
  const [isCorrect, setIsCorrect] = useState(false);
  // 答完以后反馈区（含 CONTINUE）在小屏手机上可能排到屏幕外：只滚到刚好露出它，放得下就不滚，
  // 免得把上面的题干推出屏幕（选择题答完只留选中的和正确的选项，填字题收起大手写格，大多不用滚）
  const feedbackRef = useRef<HTMLDivElement>(null);
  // 矮屏（和 Tailwind 的 short 断点一致）：反馈卡里对照用的两个小方格缩小一号
  const [compactScreen, setCompactScreen] = useState(false);
  useEffect(() => {
    const query = window.matchMedia('(max-height: 700px)');
    const update = () => setCompactScreen(query.matches);
    update();
    query.addEventListener('change', update);
    return () => query.removeEventListener('change', update);
  }, []);
  useEffect(() => {
    if (showFeedback) feedbackRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }, [showFeedback]);
  const [questionIndex, setQuestionIndex] = useState(0);
  // 换到下一题：收起这条说明，回到本机记住的方式（下一个字的笔画数据可能取得到）。
  // 看题号不只看题目：最后再考的填字题用的是同一个题目对象
  useEffect(() => {
    if (!writeUnavailable) return;
    setWriteUnavailable(false);
    let saved: 'write' | 'type' = 'write';
    try {
      if (localStorage.getItem('fill-input-mode') === 'type') saved = 'type';
    } catch {
      /* 读不了就用默认的手写 */
    }
    setFillMode(saved);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentQuestion, questionIndex]);
  // 答错再练：选择题第一次选错先不揭晓，划掉选错的项再选一次（eliminated）；填字题揭晓后可以照着再写一遍
  // （copyMode）；第一次就答错的题在这一轮最后再考一次（repeatQueue，选项换顺序）。
  // 同一道题每交一次都记一条作答（attemptCount），复习日程只看第一次（后端 session_first_answers）
  const [baseCount, setBaseCount] = useState(0);
  const [eliminated, setEliminated] = useState<string[]>([]);
  const [copyMode, setCopyMode] = useState(false);
  const attemptsRef = useRef<Record<string, number>>({});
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
  // 用户已经在顶栏、步骤条上确认离开：跳转时不再问第二遍
  const leaveConfirmedRef = useRef(false);
  // 每加载一次题目加一：手写判分等异步结果回来时题目已经换了，就不再用它
  const roundRef = useRef(0);
  const finishingRef = useRef(false);
  // Continue 已经点过、下一题还没换上：再点不算（两次点击拿的是同一份旧状态，会跳过一道题或整轮重考，同 App）。
  // 新题换上、反馈收起时（切题 effect 下面那个）、换题集（loadExercises）时清掉
  const advancingRef = useRef(false);
  const [finishing, setFinishing] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  // 收尾没存上：提示插在 Continue 上面，矮屏上会把 Continue 挤出屏幕，而提示正是让人点 Continue 重试。
  // 往下滚到露出 Continue（连同它的 scroll-mb：停在底部安全区、Home 横条上方，反馈出现时底栏收起，滚动区一直到屏幕最底），
  // 但最多滚到提示顶端贴住视野上沿：横屏加大字号时两个放不下，先保证看得到提示，Continue 就在它正下方
  useEffect(() => {
    if (!saveError) return;
    const note = document.querySelector<HTMLElement>('[data-save-error]');
    const cont = document.querySelector<HTMLElement>('[data-feedback-continue]');
    const area = note?.closest<HTMLElement>('.overflow-y-auto');
    if (!note || !cont || !area) return;
    const view = area.getBoundingClientRect();
    const margin = parseFloat(getComputedStyle(cont).scrollMarginBottom) || 0;
    const toShowContinue = cont.getBoundingClientRect().bottom + margin - view.bottom;
    const toKeepNote = note.getBoundingClientRect().top - view.top;
    const delta = Math.min(Math.max(toShowContinue, 0), toKeepNote);
    if (delta !== 0) area.scrollBy({ top: delta, behavior: 'smooth' });
  }, [saveError]);
  const repeatQueueRef = useRef<ExerciseQuestion[]>([]);
  const isRepeat = questionIndex >= baseCount && baseCount > 0;
  // 这一轮题开始的时刻：页面不卸载、换了词（学习位置换了）时，「做完了」的总用时从新一轮算起
  const roundStartRef = useRef(Date.now());
  const [wordId, setWordId] = useState(initialWordId);
  const grading = gradingKey !== null && gradingKey === ownerKey({ userId, wordId });
  const [wordLabel, setWordLabel] = useState(initialWordLabel);
  // 手上这套题是替哪个身份取到的。身份变了（登录失效退回访客）、新题还没取到时，旧题还在 exerciseQuestions 里：
  // 不能拿它给新身份开练习会话、记学习位置（这时的词形还是取题前的占位，可能是兜底的「发生」）
  const [questionsOwner, setQuestionsOwner] = useState<string | null>(null);
  // 也要是现在要练的那个词的：学习位置刚换了词、新词的题还没回来时，手上是上一个词的题
  const questionsReady = exerciseQuestions.length > 0 && questionsOwner === userId && wordId === (learningSession.wordId ?? DEFAULT_WORD_ID);
  const [wordDefinition, setWordDefinition] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  ownerRef.current = { userId, wordId };

  // Need the full word data to render the detailed feedback (character breakdown, pinyin, etc)
  const { word } = useWordData({ initialWordId: wordId });
  // 例句题答完显示这道题的那一句（答案填回题干），在这个词的例句里找到同一句就带上拼音和翻译
  const answeredSentence = (() => {
    if (currentQuestion?.type !== 'choose_word') return null;
    const sentence = completeSentence(currentQuestion.question, currentQuestion.correctAnswer);
    const plain = (text: string) => text.replace(/\s+/g, '');
    return word?.examples?.find(example => plain(example.sentence) === plain(sentence))
      ?? { sentence, pinyin: '', translation: '' };
  })();
  // 题目显示出来了：登记「正在学」。没有学习词时练的是兜底的默认词，也算：服务器位置重试才到、又是另一个词时，
  // 不能把做到一半的练习换掉。切到后台久了也还算的：正在收尾、有作答没存上、这道题已经填了答案还没判（换词都会丢掉）
  // 正被带去别处（见 useFollowingAway）：CHECK 先不能点
  const followingAway = useFollowingAway(learningSession.wordId, 'exercise');
  const followingAwayRef = useRef(followingAway);
  followingAwayRef.current = followingAway;
  useStudyingMark(questionsReady ? wordId : null, () =>
    finishingRef.current || hasUnsavedAnswers()
    || (!showFeedback && (selectedOption !== '' || fillInAnswer.trim() !== '' || handStrokes.length > 0)));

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
    // wordId 首帧是默认词（会话状态还没读出），题目加载完才是真正要练的词。
    // 提前建追踪器会先给默认词写一条 0 秒的幽灵会话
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
      const data = await fetchWordExercises(targetWordId, { limit: 5, options: 4 });
      // 已经离开练习页：不能再把学习位置写回「练习」
      if (requestId !== loadRequestRef.current || !mountedRef.current) return;
      const normalizedQuestions: ExerciseQuestion[] = data.questions;

      if (!normalizedQuestions.length) {
        throw new Error('No exercises came back for this word');
      }

      setWordId(data.wordId);
      // 接口按这个词的字拼出的词形为准；学习位置里记的可能是空的，或是别的词留下的
      const effectiveWordLabel = data.word ?? overrideLabel ?? DEFAULT_WORD_NAME;
      setWordLabel(effectiveWordLabel);
      setWordDefinition(data.definition ?? '');
      finishedOwnerRef.current = null;
      setRoundFinished(false);
      confusableTrackedRef.current = null;
      roundStartRef.current = Date.now();
      setExerciseQuestions(normalizedQuestions);
      setQuestionsOwner(owner);
      setBaseCount(normalizedQuestions.length);
      attemptsRef.current = {};
      repeatQueueRef.current = [];
      advancingRef.current = false;
      lastAnswerDayRef.current = null;
      setSaveError(null);
      setQuestionIndex(0);
      setCurrentQuestion(normalizedQuestions[0]);
      setSelectedOption('');
      setFillInAnswer(''); // 重置填空答案
      setHandStrokes([]);
      setShowFeedback(false);
      setIsCorrect(false);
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
      setError('Couldn’t load the exercises. Check your connection and tap Reload.');
    } finally {
      if (requestId === loadRequestRef.current) {
        setLoading(false);
      }
    }
  }, [trackEvent]);

  // 取到题以后记学习位置（练习这一步）。等服务器上的位置取到了再记：提前记会把本地旧位置的时间刷成现在，
  // 另一台设备上的新进度随后到了会被丢掉。只记学习位置里的那个词：没有学习词时取的是兜底的默认词，不记
  useEffect(() => {
    if (!serverStateLoaded || !learningSession.wordId || learningSession.wordId !== wordId || !questionsReady) return;
    updateLearningSession({ wordId, word: wordLabel, module: 'exercise' });
  }, [serverStateLoaded, learningSession.wordId, wordId, wordLabel, questionsReady, updateLearningSession]);

  const desiredWordId = useMemo(() => learningSession.wordId ?? DEFAULT_WORD_ID, [learningSession.wordId]);
  const desiredWordLabel = useMemo(() => learningSession.word ?? DEFAULT_WORD_NAME, [learningSession.word]);

  useEffect(() => {
    // 等会话从 localStorage 恢复后再加载：恢复前 desiredWordId 是默认词 1，
    // 提前请求会先拿到「发生」并写回会话。也等服务器上的位置取回（最多 3 秒）：本机的可能是旧词，
    // 先按它出了题、用户答了几道，随后取到另一台设备上更新的词就得打断或者先存着
    if (!sessionHydrated || !sessionRestored) return;
    // 正被带去别处（另一台设备上的位置换了词或步骤，见 useFollowingAway）：不取新词的题，跳走就卸载；没跳成、守卫解除后再看（同 App）
    if (followingAway) return;
    // 这套题是给谁取的也要对上：登录失效退回访客时词可能相同，旧身份下选的、写的答案不能留给新身份提交
    if (desiredWordId !== wordId || exerciseQuestions.length === 0 || questionsForRef.current !== userId) {
      questionsForRef.current = userId;
      // 取题之前先拿学习位置里的词形占位，取到题以后以接口返回的为准。不能每次都拿学习位置里的覆盖：
      // 上面「取到题以后记学习位置」把这里的词形写进学习位置，两边不一致时（学习位置里没有词形，
      // 或是别的词留下的）就你写我、我写你，每一帧都在改，一直停不下来
      setWordLabel(desiredWordLabel);
      // 只传学习位置里真有的词形作后备：传兜底的「发生」会把它当成这个词的词形记下来
      loadExercises(desiredWordId, learningSession.word);
    }
  }, [sessionHydrated, sessionRestored, followingAway, desiredWordId, desiredWordLabel, learningSession.word, wordId, exerciseQuestions.length, loadExercises, userId]);

  // 按本轮原有的题数：一轮最后补上再考的题时题数变了，不能当成又开始了一节
  useEffect(() => {
    if (!baseCount) {
      return;
    }

    trackPageEnter('exercise');
    trackEvent('exercise_session_start', 'exercise', {
      wordId,
      word: wordLabel,
      totalQuestions: baseCount,
      // 这一轮题开始的时刻：页面不卸载、换了词时不沿用第一次打开的时刻
      startTime: new Date(roundStartRef.current).toISOString()
    });

    return () => {
      trackPageLeave('exercise');
    };
  }, [baseCount, trackEvent, trackPageEnter, trackPageLeave, wordId, wordLabel]);

  useEffect(() => {
    if (!exerciseQuestions.length) {
      return;
    }

    const nextQuestion = exerciseQuestions[questionIndex];
    if (!nextQuestion) {
      return;
    }

    setCurrentQuestion(nextQuestion);
    setSelectedOption('');
    setFillInAnswer(''); // 重置填空答案
    setHandStrokes([]);
    setShowFeedback(false);
    setIsCorrect(false);
    setEliminated([]);
    setCopyMode(false);
    startTimer();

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

  const handleSubmit = async () => {
    // 这一页正被带去别处（另一台设备换了词或步骤、跳转还没完成）：不收新作答。追踪器这时不建，作答会留在补发队列里，
    // 跳走时随页面一起丢掉
    if (followingAwayRef.current) return;
    // 这一轮已经收尾（会话结束了）：不再收作答，写进去的会落在结束时间之后（见 handleCopyAgain）
    if (finishedOwnerRef.current === ownerKey({ userId, wordId })) return;
    // 上一次 CHECK 还在判分：连点不重复记。按身份和词判断：旧词还在等笔画数据时换到了新词，
    // 新词的 CHECK 不能被旧词卡住（旧词的结果回来时 stillHere() 不成立，会被丢掉）
    const key = ownerKey({ userId, wordId });
    if (gradingRef.current === key) return;
    gradingRef.current = key;
    setGradingKey(key);
    let submitted: { saved: Promise<void> } | undefined;
    try {
      submitted = await gradeAndQueue();
    } finally {
      if (gradingRef.current === key) gradingRef.current = null;
      if (mountedRef.current) setGradingKey(current => (current === key ? null : current));
    }
    await submitted?.saved;
  };

  /** 判分、排进上报队列。返回存完以后的那一步（包在对象里，免得被 await 一起等掉） */
  const gradeAndQueue = async (): Promise<{ saved: Promise<void> } | undefined> => {
    if (!currentQuestion || !questionStartTime) {
      return;
    }
    // 下面要等（手写判分取笔画数据、存作答）：等完先确认还是这一轮、这个人、这个词，页面也还在
    const owner = { userId, wordId };
    const round = roundRef.current;
    const stillHere = () => mountedRef.current && round === roundRef.current && isCurrentOwner(owner);

    // 检查用户是否已作答
    const writing = currentQuestion.type === 'fill_word' && fillMode === 'write';
    const hasAnswer = currentQuestion.type === 'fill_word' ? (writing ? handStrokes.length > 0 : fillInAnswer.trim()) : selectedOption;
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
    // 手写：按笔画和答案字的标准笔画配对判分（不限笔顺）；没对上时再和也算对的字比。取不到答案字的笔画数据时改用打字
    let handwriting: ReturnType<typeof gradeHandwriting> | null = null;
    let writtenAs = currentQuestion.correctAnswer;
    if (writing) {
      const data = await loadCharacterData(currentQuestion.correctAnswer).catch(() => null);
      if (!stillHere()) return;
      if (!data) {
        // 改打字，这道题接着计时：等笔画数据（最长 20 秒）的这段不算进用时
        excludeSince(waitFrom);
        setFillMode('type');
        setWriteUnavailable(true);
        return;
      }
      handwriting = gradeHandwriting(handStrokes, data);
      let altMissing = false;
      for (const alt of alsoCorrect) {
        if (handwriting.correct) break;
        const altData = await loadCharacterData(alt).catch(() => null);
        if (!stillHere()) return;
        if (!altData) altMissing = true;
        const altResult = altData && gradeHandwriting(handStrokes, altData);
        if (altResult?.correct) {
          handwriting = altResult;
          writtenAs = alt;
        }
      }
      if (!handwriting.correct && altMissing) {
        // 没对上答案字，另一种也对的写法的笔画又取不到：判不了是不是写的它，不能按错记。
        // 同取不到答案字时：改打字，这道题接着计时，等笔画数据的这段不算进用时
        excludeSince(waitFrom);
        setFillMode('type');
        setWriteUnavailable(true);
        return;
      }
    }

    trackButtonClick('submit-button', 'CHECK', {
      questionId: currentQuestion.id
    });

    submitAnswer();
    const currentHesitations = hesitationCount;
    
    // 根据题目类型判断答案是否正确
    let correct = false;
    let userAnswer = '';
    
    if (handwriting) {
      correct = handwriting.correct;
      // 手写没有识别成具体的字：对了记答案字，错了记笔画配对情况
      userAnswer = correct
        ? writtenAs
        : `[handwriting ${handwriting.matched}/${handwriting.expected} strokes, ${handwriting.extra} extra]`;
    } else if (currentQuestion.type === 'fill_word') {
      userAnswer = fillInAnswer.trim();
      // 填空题：严格相等比对。此前用双向子串匹配，正确答案「改变」时只写「改」、
      // 正确答案 'happen; occur' 时只输入 'a' 都会判对，正确率被系统性高估。
      correct = [currentQuestion.correctAnswer, ...alsoCorrect].some(a => normaliseAnswer(userAnswer) === normaliseAnswer(a));
    } else {
      userAnswer = selectedOption;
      correct = selectedOption === currentQuestion.correctAnswer;
    }

    const attemptCount = (attemptsRef.current[currentQuestion.id] ?? 0) + 1;
    attemptsRef.current[currentQuestion.id] = attemptCount;
    if (attemptCount === 1) lastAnswerDayRef.current = answerDay;
    // 第一次就答错的题（再练、再选都不算）一轮最后再考一次；再考的题本身不再排队
    if (!correct && attemptCount === 1 && !isRepeat) {
      const repeat = currentQuestion.type === 'fill_word'
        ? currentQuestion
        : { ...currentQuestion, options: shuffled(currentQuestion.options) };
      repeatQueueRef.current = [...repeatQueueRef.current, repeat];
    }
    // 选择题第一次选错：先不揭晓，划掉这一项再选（剩下至少两项才有得选）
    const isChoice = currentQuestion.type !== 'fill_word';
    const canChooseAgain = isChoice && !correct && eliminated.length === 0
      && currentQuestion.options.length - 1 >= 2;
    if (canChooseAgain) {
      setEliminated([selectedOption]);
      setSelectedOption('');
      startTimer();
    } else {
      setIsCorrect(correct);
      setShowFeedback(true);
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
      responseTimeSeconds: activeSeconds,
      hesitationCount: currentHesitations,
      confidenceLevel,
      attemptCount,
      attemptId: newAttemptId()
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
        trackEvent('exercise_submit', 'submit-button', {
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
    setCopyMode(true);
    setShowFeedback(false);
    // 收尾没存上后又去再写一遍：再写的那次提交会先补传没存上的作答，旧提示留着会在传成功后仍说「没存上」。
    // 没存上的作答还在 failedRecordsRef 里，下次收尾还传不上会再提示
    setSaveError(null);
    setIsCorrect(false);
    setHandStrokes([]);
    setFillInAnswer('');
    startTimer();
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
    setSaveError(null);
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
      setSaveError('Couldn’t save your answers. Check your connection and tap Continue to try again.');
      return false;
    }
    // 这一轮的「做完了」只记一次：收尾以后跳转没成（被别的跳转取消）、再点 Continue 会再走一遍收尾
    const firstFinish = finishedOwnerRef.current !== ownerKey(owner);
    finishedOwnerRef.current = ownerKey(owner);
    setRoundFinished(true);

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
    if (learningSession.reviewMode && lastAnswerDayRef.current === today) {
      const earlier = learningSession.reviewDate === today ? learningSession.reviewedWordIds ?? [] : [];
      updateLearningSession({
        reviewedWordIds: [...earlier.filter(id => id !== wordId), wordId],
        reviewDate: today
      });
    }

    // 等跳转的结果：没跳成（页面代码加载失败、被别的跳转取消）时按钮要解开，不能一直停在 SAVING
    if (confusablePairId) {
      // 以前做过这一对的辨析题、没全对才再带出：辨析页直接展开讲解
      return router.push(`/confusable-words?pair=${confusablePairId}&from=exercise${confusableAttempted ? '&revisit=1' : ''}`)
        .catch(() => false);
    }

    // 复习模式先回复习列表：练习的 next 恒为 dashboard，不能交给它
    if (learningSession.reviewMode) {
      return router.push(afterWordRoute(learningSession)).catch(() => false);
    }
    if (next) return goTo(next.key);
    return router.push(afterWordRoute(learningSession)).catch(() => false);
  };

  // 有作答没存上时离开（顶栏、步骤条、返回、关页面）：先问一句。留下来点 Continue 还能重传；
  // 执意离开，这些作答就丢了，会话也按没做完结束（见下面追踪器配置里的 isComplete）
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (!hasUnsavedAnswers()) return;
      e.preventDefault();
      e.returnValue = '';
    };
    const leaveCancels = new WeakSet<Error>();
    const onRouteChangeStart = () => {
      if (leaveConfirmedRef.current || !hasUnsavedAnswers() || window.confirm(LEAVE_UNSAVED_PROMPT)) {
        leavingRef.current = true;
        return;
      }
      // pages router 没有取消跳转的接口：在 routeChangeStart 里抛错就停在本页（地址、页面都还没动）。
      // 这个错误不会被路由当成「取消」吞掉，router.push 会带着它拒绝：本页自己的跳转都先问过（confirmLeave），
      // 走到这里的是别处发起的跳转（如 Link），没人接这个拒绝，由下面的 unhandledrejection 认领
      const cancel = new Error('Navigation cancelled: unsaved answers');
      leaveCancels.add(cancel);
      throw cancel;
    };
    // 只认领上面抛出的那几个错误，别的没人接的报错照常报
    const onUnhandledRejection = (e: PromiseRejectionEvent) => {
      if (e.reason instanceof Error && leaveCancels.has(e.reason)) e.preventDefault();
    };
    const onRouteChangeError = () => {
      leaveConfirmedRef.current = false;
      leavingRef.current = false;
    };
    // 浏览器的返回、前进键：地址先变了才轮到 routeChangeStart，抛错拦下后地址和页面对不上。
    // 在 beforePopState 里先问；选留下时浏览器已经移到了别的历史记录（后退还是前进、一次跳了几格都不知道），
    // 不猜方向，把本页这条记录重新推回去，地址栏和页面一致（历史里多一条本页记录）
    const ownEntry = {
      state: window.history.state,
      url: window.location.pathname + window.location.search + window.location.hash
    };
    router.beforePopState(() => {
      if (leaveConfirmedRef.current || !hasUnsavedAnswers()) return true;
      if (window.confirm(LEAVE_UNSAVED_PROMPT)) {
        leaveConfirmedRef.current = true;
        return true;
      }
      window.history.pushState(ownEntry.state, '', ownEntry.url);
      return false;
    });
    window.addEventListener('beforeunload', onBeforeUnload);
    window.addEventListener('unhandledrejection', onUnhandledRejection);
    router.events.on('routeChangeStart', onRouteChangeStart);
    router.events.on('routeChangeError', onRouteChangeError);
    return () => {
      window.removeEventListener('beforeunload', onBeforeUnload);
      window.removeEventListener('unhandledrejection', onUnhandledRejection);
      router.events.off('routeChangeStart', onRouteChangeStart);
      router.events.off('routeChangeError', onRouteChangeError);
      router.beforePopState(() => true);
    };
  }, [router]);

  /** 有作答没存上时先问；用户确认离开（或本来就没有）返回 true，之后的跳转不再问第二遍 */
  const confirmLeave = (): boolean => {
    if (!hasUnsavedAnswers()) return true;
    if (!window.confirm(LEAVE_UNSAVED_PROMPT)) return false;
    leaveConfirmedRef.current = true;
    return true;
  };

  /**
   * 顶栏、步骤条离开本页。先问再走：等到 routeChangeStart 再拦的话，router.push 会带着取消的错误拒绝，
   * 收尾、按钮都得另外处理这个拒绝
   */
  const leaveTo = (targetKey: string) => {
    if (confirmLeave()) goTo(targetKey);
  };

  const handleRetry = () => {
    // 正被带去别处（学习位置换了词、或被清空正回首页）：不取这一页的题
    if (followingAway) return;
    trackButtonClick('retry-button', 'Reload');
    // 用会话里的目标词：加载失败时本地 wordId 没有更新，可能还是初始值 1
    loadExercises(desiredWordId, learningSession.word);
  };

  const handleLeave = () => {
    trackButtonClick('leave-button', 'Back to dashboard');
    if (confirmLeave()) router.push(afterWordRoute(learningSession));
  };

  const getQuestionTypeTitle = (type: ExerciseType) => {
    switch (type) {
      case 'definition':
        return 'Meaning';
      case 'collocation':
        return 'Collocation';
      case 'choose_word':
        return 'Easily confused words';
      case 'fill_word':
        return 'Fill in the character';
      default:
        return 'Practice';
    }
  };

  // 恢复还没完、这个身份还没开始取题（上一个身份的报错、题目还在）、或手上的题不是这个身份这个词的（身份或词刚变、
  // 新题还没回来的那一帧）：都先显示加载中，不让人答别的身份、别的词的题
  if (loading || !sessionRestored || questionsForRef.current !== userId || (exerciseQuestions.length > 0 && !questionsReady)) {
    return (
      <div className="min-h-[100dvh] flex items-center justify-center bg-gray-50">
        <div className="w-full max-w-[430px] h-[100dvh] modern-gradient-bg flex items-center justify-center">
          <p className="text-base text-gray-600">Loading the exercises…</p>
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="min-h-[100dvh] flex items-center justify-center bg-gray-50">
        <div className="w-full max-w-[430px] h-[100dvh] modern-gradient-bg flex flex-col items-center justify-center space-y-4 px-5 pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] text-center">
        <p className="text-red-600 flex items-start gap-2" role="alert"><AlertCircle size={20} className="shrink-0 mt-0.5" aria-hidden="true" /><span>{error}</span></p>
        <div className="flex gap-3">
          <Button onClick={handleRetry}>Reload</Button>
          <Button variant="outline" onClick={handleLeave}>{learningSession.reviewMode ? 'Back to reviews' : 'Back to dashboard'}</Button>
        </div>
        </div>
      </div>
    );
  }

  if (!currentQuestion) {
    return (
      <div className="min-h-[100dvh] flex items-center justify-center bg-gray-50">
        <div className="w-full max-w-[430px] h-[100dvh] modern-gradient-bg flex flex-col items-center justify-center space-y-3 px-5 text-center">
          <p className="text-base text-gray-600">No exercises available</p>
          <div className="flex gap-3">
            <Button onClick={handleRetry}>Try again</Button>
            <Button variant="outline" onClick={handleLeave}>{learningSession.reviewMode ? 'Back to reviews' : 'Back to dashboard'}</Button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="flex items-center justify-center min-h-[100dvh] bg-gray-50">
      <div className="w-full max-w-[430px] h-[100dvh] overflow-hidden modern-gradient-bg relative">
        {/* Content */}
        <div className="h-full pt-[calc(env(safe-area-inset-top)+1rem)] short:pt-[calc(env(safe-area-inset-top)+0.75rem)] flex flex-col relative z-20">
          <div className="px-5 mb-3 short:mb-1">
            <div className="flex justify-between items-center">
              <Button
                variant="ghost"
                size="sm"
                disabled={!previous}
                className="h-9 px-3 rounded-xl bg-white/80 hover:bg-white border border-slate-200/70 shadow-sm text-indigo-700 text-sm font-semibold"
                onClick={() => {
                  if (!previous) return;
                  trackEvent('nav_previous', 'navigation', { targetModule: previous.key });
                  leaveTo(previous.key);
                }}
              >
                ← {previous ? previous.label : 'Back'}
              </Button>
              <h1 className="text-xl font-extrabold text-slate-900 tracking-tight pt-1 leading-none">
                {/* 从今日复习进来的走会话里的 reviewMode（地址里不带 mode=review），和右边的 Reviews 按钮一致 */}
                {isTestMode ? 'Test' : (isReviewMode || learningSession.reviewMode ? 'Review' : 'Practice')}
              </h1>
              <Button
                variant="ghost"
                size="sm"
                disabled={!next && !learningSession.reviewMode}
                className="h-9 px-3 rounded-xl bg-white/80 hover:bg-white border border-slate-200/70 shadow-sm text-indigo-700 text-sm font-semibold"
                onClick={() => {
                  // 复习模式下这个出口回复习列表，否则会绕过剩下的到期词
                  if (learningSession.reviewMode) {
                    trackEvent('nav_next', 'navigation', { targetModule: 'today-review' });
                    if (confirmLeave()) router.push(afterWordRoute(learningSession));
                    return;
                  }
                  if (!next) return;
                  trackEvent('nav_next', 'navigation', { targetModule: next.key });
                  leaveTo(next.key);
                }}
              >
                {learningSession.reviewMode ? 'Reviews' : (next ? next.label : 'Finish')} →
              </Button>
            </div>
            <div className="mt-3">
              <StepProgress
                current="exercise"
                entry={learningSession.entryModule}
                skipCharacter={isSingleCharacter(word)}
                ready={Boolean(word)}
                // 练习中点回学习页：这一节练习照常算（做了几道算几道）
                onSelect={key => {
                  trackButtonClick('step-progress', key);
                  trackEvent('module_navigate', 'exercise', { direction: 'step', to: key });
                  leaveTo(key);
                }}
              />
            </div>
          </div>
          
          <div className="flex-1 min-h-0 px-5 overflow-y-auto custom-scrollbar scroll-fade relative z-20">
                <div className="space-y-3">
                  
                {/* 题目卡：上面一行小字是题型说明和题号，题干放大，拼音提示跟在题干下面 */}
                <div className="glass-panel rounded-2xl p-4 short:p-3">
                  <div className="flex items-start justify-between gap-3 mb-1.5">
                    <h2 className="text-sm font-semibold text-indigo-700 leading-snug">
                      {currentQuestion.type === 'definition' ?
                        'Choose the word that matches the meaning.' :
                        currentQuestion.type === 'collocation' ?
                          (currentQuestion.gloss ? 'Choose the word that makes this phrase.' : 'Choose the word that fits the blank.') :
                        currentQuestion.type === 'choose_word' ? 'Choose the right word.' :
                        // 缺的总是刚学的这个词里的一个字（单字词就是这个词本身，多字词是最后一个字）
                        `${fillMode === 'write' ? 'Write' : 'Type'} the missing character of the word you just learned.`
                      }
                    </h2>
                    {isRepeat ? (
                      // 一轮最后再考的题：不接着原来的题号往上数，单独标出来
                      <span className="text-sm font-semibold text-amber-800 bg-amber-50 border border-amber-200 rounded-full px-2 shrink-0 tabular-nums"
                        aria-label={`Once more: ${questionIndex - baseCount + 1} of ${exerciseQuestions.length - baseCount}`}>
                        Once more · {questionIndex - baseCount + 1}/{exerciseQuestions.length - baseCount}
                      </span>
                    ) : (
                      <span className="text-sm font-semibold text-slate-500 shrink-0 tabular-nums" aria-label={`Question ${questionIndex + 1} of ${baseCount}`}>
                        {questionIndex + 1} / {baseCount}
                      </span>
                    )}
                  </div>
                  <div className="flex gap-2 items-center">
                    {/* 释义题的题干是英文释义，学习者自己读；不给朗读（以前用浏览器朗读，iPhone 静音时不出声，对学中文也帮助不大） */}
                    <p className="text-lg short:text-base font-bold text-slate-900 leading-snug">{fillHint ? fillHint.stem : currentQuestion.question}</p>
                  </div>
                  {/* 搭配的英文意思：「知道 ( )」后面几乎什么词都能接上，按意思选才只有一个答案 */}
                  {currentQuestion.type === 'collocation' && currentQuestion.gloss && (
                    <p className="mt-1 text-sm text-slate-600" lang="en">{currentQuestion.gloss}</p>
                  )}
                  {/* 括号里的字母是答案那个字的拼音提示（还能填别的字时才给），单独说明，学习者才看得懂 */}
                  {fillHint?.hint && (
                    <p className="mt-1.5 text-sm text-slate-600">
                      Hint: the pinyin {fillHint.initialOnly ? 'starts with' : 'is'}{' '}
                      <span className="font-semibold text-indigo-700">“{fillHint.hint}”</span>
                    </p>
                  )}
                  {/* 照着再写：答案字放在这里对照（反馈卡已收起） */}
                  {copyMode && currentQuestion.type === 'fill_word' && !showFeedback && (
                    <p className="mt-2 flex items-center gap-3 text-sm font-semibold text-slate-700">
                      {fillMode === 'write' ? 'Copy this character:' : 'Type this character:'}
                      <span className="text-4xl font-bold text-slate-900 leading-none" lang="zh-CN">{currentQuestion.correctAnswer}</span>
                    </p>
                  )}
                </div>

                {/* Option / Input Area */}
                {currentQuestion.type === 'fill_word' && fillMode === 'write' ? (
                  // 答完以后收起大手写格：写的字缩小放进反馈卡，和标准写法并排
                  !showFeedback && (
                  <div className="flex flex-col items-center gap-2">
                    <HandwritingPad
                      strokes={handStrokes}
                      onChange={setHandStrokes}
                      disabled={showFeedback || grading}
                      result={showFeedback ? (isCorrect ? 'correct' : 'wrong') : null}
                    />
                    {!showFeedback && (
                      <div className="flex gap-2">
                        <Button variant="ghost" className="h-9 px-3.5 rounded-xl bg-white border border-slate-200 shadow-sm text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-40" disabled={grading || handStrokes.length === 0}
                          onClick={() => setHandStrokes(handStrokes.slice(0, -1))}>
                          Undo
                        </Button>
                        <Button variant="ghost" className="h-9 px-3.5 rounded-xl bg-white border border-slate-200 shadow-sm text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-40" disabled={grading || handStrokes.length === 0}
                          onClick={() => setHandStrokes([])}>
                          Clear
                        </Button>
                        <Button variant="ghost" className="h-9 px-3.5 rounded-xl bg-indigo-50 border border-indigo-100 text-sm font-semibold text-indigo-700 hover:bg-indigo-100 disabled:opacity-40" disabled={grading} onClick={() => chooseFillMode('type')}>
                          Type instead
                        </Button>
                      </div>
                    )}
                  </div>
                  )
                ) : currentQuestion.type === 'fill_word' ? (
                  // 答完以后收起输入框：打的字放进反馈卡，和标准写法并排（同手写）
                  !showFeedback && (
                  <div className="flex flex-col items-center gap-2">
                    {/* 打字作答：可用系统输入法（拼音或手写输入） */}
                    <div className="relative w-full max-w-[260px]">
                      <input
                        type="text"
                        value={fillInAnswer}
                        onChange={(e) => setFillInAnswer(e.target.value)}
                        onKeyDown={(e) => {
                          // 拼音输入法用回车确认候选词时不算提交（Safari 上这次回车 isComposing 为真，或 keyCode 是 229）
                          if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                          if (e.key === 'Enter' && fillInAnswer.trim() && !showFeedback && !grading) handleSubmit();
                        }}
                        disabled={showFeedback || grading}
                        autoComplete="off"
                        enterKeyHint="go"
                        aria-label="Type the missing character"
                        placeholder="Type here"
                        data-fill-input
                        className={`w-full h-16 p-3 text-center text-3xl font-bold rounded-2xl border-2 outline-none transition-colors placeholder:text-base placeholder:font-normal placeholder:text-gray-400 ${
                          showFeedback
                            ? isCorrect ? 'border-emerald-600 bg-emerald-50 text-emerald-800' : 'border-red-500 bg-red-50 text-red-800'
                            : 'border-indigo-200 bg-white/80 text-gray-900 focus:border-indigo-500'
                        }`}
                      />
                      {showFeedback && (
                        <span className={`absolute top-1/2 -translate-y-1/2 right-4 text-xl font-bold ${isCorrect ? 'text-emerald-700' : 'text-red-700'}`} aria-hidden="true">
                          {isCorrect ? '✓' : '✗'}
                        </span>
                      )}
                    </div>
                    {!showFeedback && writeUnavailable && (
                      <p className="text-sm text-rose-700 text-center" role="alert">Couldn’t check handwriting right now. Type the character instead.</p>
                    )}
                    {!showFeedback && (
                      <Button variant="ghost" className="h-9 px-3.5 rounded-xl bg-indigo-50 border border-indigo-100 text-sm font-semibold text-indigo-700 hover:bg-indigo-100" onClick={() => chooseFillMode('write')}>
                        Write instead
                      </Button>
                    )}
                  </div>
                  )
                ) : (
                  // Multiple Choice Selection
                  <div className="space-y-3 short:space-y-2 mt-2 short:mt-0">
                    {currentQuestion.options.map((option, index) => {
                      // 答完只留选中的和正确的选项（字母保持原来的位置），题干、答案和反馈小屏上也能同时看到
                      if (showFeedback && option !== currentQuestion.correctAnswer && option !== selectedOption) return null;
                      let btnClass = `w-full text-left min-h-[48px] short:min-h-[44px] py-3.5 short:py-2.5 pl-5 pr-14 rounded-2xl transition-colors duration-200 flex items-center justify-between focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 `;
                      const isSelected = selectedOption === option;
                      // 第一次选错的那项：划掉，不能再选
                      const isEliminated = !showFeedback && eliminated.includes(option);

                      if (isEliminated) {
                        // 删除线只加在选项文字上：加在按钮上会穿透到字母和右边的 ✗（子元素去不掉祖先的删除线）
                        btnClass += "bg-rose-50/70 border border-rose-200 text-rose-900/70 font-semibold";
                      } else if (showFeedback) {
                        if (option === currentQuestion.correctAnswer) {
                          btnClass += "bg-emerald-700 border border-emerald-700 shadow-sm z-10 text-white font-bold";
                        } else if (isSelected) {
                          btnClass += "bg-rose-50 border-rose-300 shadow-sm text-rose-900 border font-bold";
                        } else {
                          btnClass += "glass-card text-slate-500 font-semibold";
                        }
                      } else {
                        btnClass += isSelected 
                          ? "bg-indigo-50 border border-indigo-500 ring-1 ring-indigo-500/20 z-10 text-indigo-950 font-bold" 
                          : "glass-card hover:border-indigo-200 text-slate-800 font-semibold";
                      }
                      
                      const letter = String.fromCharCode(65 + index);
                      // Custom rendering if the option is the Chinese Word (like '发生') vs english options
                      const isHanziOption = /[\u4e00-\u9fa5]/.test(option);

                      const isCorrectOption = option === currentQuestion.correctAnswer;

                      return (
                        <div key={index} className="relative">
                          <button
                            disabled={showFeedback || isEliminated}
                            onClick={() => handleOptionChange(option)}
                            className={btnClass}
                            aria-label={isEliminated ? `${letter}. ${option}: not this one` : undefined}
                          >
                            <span className="text-base leading-snug break-words flex items-center">
                              <span className={`mr-3 ${showFeedback && isCorrectOption ? 'text-white' : 'text-indigo-600'}`}>{letter}.</span>
                              <span className={isEliminated ? 'line-through decoration-rose-400' : undefined}>{option}</span>
                            </span>
                            {isEliminated && (
                              <span className="text-lg font-bold text-rose-700" aria-hidden="true">✗</span>
                            )}
                            {showFeedback && (isCorrectOption || isSelected) && (
                              <span className="text-lg font-bold" aria-label={isCorrectOption ? 'Correct answer' : 'Your answer'}>
                                {isCorrectOption ? '✓' : '✗'}
                              </span>
                            )}
                          </button>
                          {/* 与选项按钮并列而非嵌套：<button> 里不能再放 <button>。
                              答完才给发音（正确答案和自己选的那项）：答题前能听，释义题就能凭读音选、绕过认字，
                              第一次作答的正确率偏高，复习次数跟着变少。先凭字形作答，答完再把音和形连起来 */}
                          {isHanziOption && showFeedback && (isCorrectOption || isSelected) && (
                            // 正确答案是深绿底，灰色喇叭看不清：垫一块白底
                            <div className={`absolute right-3 top-1/2 -translate-y-1/2 z-20 ${isCorrectOption ? 'rounded-xl bg-white/90' : ''}`}>
                              <AudioPlayer
                                text={option.replace(/（[^）]*）/g, '')}
                                audioUrl={currentQuestion.optionAudio?.[option]}
                                language="zh-CN"
                                buttonSize="sm"
                                onPlay={() => playAudio(`option-${index}`)}
                              />
                            </div>
                          )}
                        </div>
                      );
                    })}
                    {eliminated.length > 0 && !showFeedback && (
                      <p className="text-sm font-semibold text-rose-800" role="status">
                        Not quite. Think again and choose another one.
                      </p>
                    )}
                  </div>
                )}
                
                {/* 统一的大画幅知识点嵌入式反馈面板 */}
                {showFeedback && (
                    <div ref={feedbackRef} className={`mt-4 p-4 short:p-3 rounded-2xl border animate-in fade-in slide-in-from-bottom-2 duration-300 ${isCorrect ? 'bg-emerald-50 border-emerald-200' : 'bg-rose-50 border-rose-200'}`}>
                       
                       <div className="flex items-center gap-2 mb-3 short:mb-2">
                          <div className={`w-7 h-7 rounded-full flex items-center justify-center ${isCorrect ? 'bg-emerald-700' : 'bg-rose-600'}`}>
                            <span className="text-white text-lg font-bold">{isCorrect ? '✓' : '✗'}</span>
                          </div>
                          <span className={`font-extrabold text-lg ${isCorrect ? 'text-emerald-800' : 'text-rose-800'}`}>
                             {isCorrect ? ((attemptsRef.current[currentQuestion.id] ?? 1) > 1 ? 'That’s it!' : 'Excellent!') : 'Incorrect'}
                          </span>
                       </div>
                       
                       {!isCorrect && (
                          <div className="text-rose-800 font-bold text-base mb-3">
                             Correct answer: {currentQuestion.type === 'fill_word'
                               ? currentQuestion.correctAnswer
                               : `${String.fromCharCode(65 + currentQuestion.options.indexOf(currentQuestion.correctAnswer))}. ${currentQuestion.correctAnswer}`}
                          </div>
                       )}
                       {/* 填字题另一种也对的写法（options），对错都告诉学习者 */}
                       {currentQuestion.type === 'fill_word' && currentQuestion.options.length > 0 && (
                          <div className="text-slate-700 text-sm mb-3">
                             Also accepted: {currentQuestion.options.join(', ')}
                          </div>
                       )}

                       {/* 内嵌知识点（取当前词的真实例句/搭配） */}
                       {word && (
                         <div className="mb-4">
                           {fillHint ? (
                              // 填字题：显示刚填完的这一句（不是学习页上那句例句），再给这个词的拼音和释义
                              <>
                                 <p className="text-[14px] font-bold text-gray-800 leading-snug mb-1.5">
                                   {completeSentence(fillHint.stem, currentQuestion.correctAnswer)}
                                 </p>
                                 <p className="text-base font-medium text-gray-700 leading-snug mb-3">
                                   <span className="mr-2 text-indigo-700">{wordLabel}</span>{word.pinyin}
                                   <span className="text-slate-600"> · {wordDefinition}</span>
                                 </p>
                                 {/* 自己写的（或打的）字和标准写法（笔顺动画）并排对照 */}
                                 <div className="flex items-start gap-4">
                                   {fillMode === 'write' && handStrokes.length > 0 && (
                                     <div className="flex flex-col items-center gap-1">
                                       <HandwritingThumb strokes={handStrokes} size={compactScreen ? 80 : 96} result={isCorrect ? 'correct' : 'wrong'} />
                                       <span className="h-9 inline-flex items-center text-sm font-medium text-slate-700">Your writing</span>
                                     </div>
                                   )}
                                   {fillMode === 'type' && fillInAnswer.trim() && (
                                     <div className="flex flex-col items-center gap-1">
                                       <div
                                         className={`rounded-xl bg-white border-2 flex items-center justify-center text-5xl font-bold text-slate-900 ${isCorrect ? 'border-emerald-600' : 'border-rose-500'}`}
                                         style={{ width: compactScreen ? 80 : 96, height: compactScreen ? 80 : 96 }}
                                       >
                                         {fillInAnswer.trim()}
                                       </div>
                                       <span className="h-9 inline-flex items-center text-sm font-medium text-slate-700">Your answer</span>
                                     </div>
                                   )}
                                   <StrokeOrderAnimation character={currentQuestion.correctAnswer} size={compactScreen ? 80 : 96} />
                                 </div>
                              </>
                           ) : currentQuestion.type === 'choose_word' && answeredSentence ? (
                              // 这道题的那一句（把答案填回题干），不是这个词的第一条例句
                              <>
                                 <p className="text-[14px] font-bold text-gray-800 leading-snug mb-1.5">
                                   {answeredSentence.sentence}
                                 </p>
                                 {answeredSentence.pinyin && (
                                   <p className="text-base font-medium text-gray-700 leading-snug tracking-wider mb-1.5">
                                     {answeredSentence.pinyin}
                                   </p>
                                 )}
                                 {answeredSentence.translation && (
                                   <p className="text-base font-normal text-gray-500 leading-snug">
                                     {answeredSentence.translation}
                                   </p>
                                 )}
                              </>
                           ) : currentQuestion.type === 'collocation' ? (
                              // 这道题的那条搭配和它的英文意思，不是这个词的第一条搭配
                              <p className="text-[14px] font-bold text-gray-800 leading-relaxed tracking-wide">
                                 {completeSentence(currentQuestion.question, currentQuestion.correctAnswer)}{currentQuestion.gloss ? ` ${currentQuestion.gloss}` : ''}
                              </p>
                           ) : (
                             <p className="text-[14px] font-bold text-gray-800 leading-relaxed tracking-wide">
                               <span className="mr-2 text-indigo-700">{wordLabel}</span> {word.pinyin}
                               {/* 释义题的题干就是这句释义，不再重复 */}
                               {currentQuestion.type !== 'definition' && (
                                 <><br/><span className="text-base font-medium text-slate-600 mt-1 inline-block">{wordDefinition}</span></>
                               )}
                             </p>
                           )}
                         </div>
                       )}

                       {/* 填字题答错：先照着再写一遍（主按钮），也可以直接往下。
                           收尾没存上的提示紧挨在 Continue 上面（它说的就是点 Continue 重试）：放在两个按钮之间，
                           矮屏、放大字号时把 Continue 滚进视野，提示也跟着在视野里 */}
                       {!isCorrect && currentQuestion.type === 'fill_word' ? (
                         <div className="flex flex-col gap-2">
                           <Button
                             onClick={handleCopyAgain}
                             disabled={finishing || roundFinished}
                             data-copy-again
                             className="w-full h-12 short:h-11 rounded-2xl border-none font-bold text-base text-white shadow-md bg-rose-600 hover:bg-rose-700 shadow-rose-600/20 active:scale-[0.99]"
                           >
                             {fillMode === 'write' ? 'Write it again' : 'Type it again'}
                           </Button>
                           {saveError && <SaveErrorNotice message={saveError} />}
                           <Button
                             onClick={handleContinue}
                             disabled={finishing}
                             data-feedback-continue
                             variant="ghost"
                             className="w-full h-11 rounded-2xl bg-white border border-rose-200 text-rose-800 font-bold tracking-wider text-base hover:bg-rose-50 scroll-mb-[calc(env(safe-area-inset-bottom)+1.5rem)]"
                           >
                             {finishing ? 'SAVING…' : 'CONTINUE'}
                           </Button>
                         </div>
                       ) : (
                         <>
                         {saveError && <SaveErrorNotice message={saveError} className="mb-3 short:mb-2" />}
                         <Button
                           onClick={handleContinue}
                           disabled={finishing}
                           data-feedback-continue
                           className={`w-full h-12 short:h-11 rounded-2xl border-none font-bold tracking-wider text-base transition-all duration-200 text-white shadow-md active:scale-[0.99] scroll-mb-[calc(env(safe-area-inset-bottom)+1.5rem)] ${
                              isCorrect ? 'bg-emerald-700 hover:bg-emerald-800 shadow-emerald-700/20' : 'bg-rose-600 hover:bg-rose-700 shadow-rose-600/20'
                           }`}
                         >
                           {finishing ? 'SAVING…' : 'CONTINUE'}
                         </Button>
                         </>
                       )}
                    </div>
                )}
              </div>
              
              {/* 滚到底时留点空：判题后没有底栏，要让出底部安全区；判题前底栏自己带安全区内边距 */}
              <div className={`${showFeedback ? 'h-[calc(env(safe-area-inset-bottom)+1rem)]' : 'h-4'} w-full shrink-0`}></div>

            </div>

              {/* 未判题时底部只有 CHECK；贴底栏在滚动区外面（同学习页、今日复习页），按钮和卡片左右对齐 */}
              {!showFeedback && (
                <div className="shrink-0 relative bg-slate-100/95 backdrop-blur-sm border-t border-slate-200/70 shadow-[0_-8px_16px_-12px_rgba(15,23,42,0.25)] pt-3 z-30 px-5 pb-[calc(env(safe-area-inset-bottom)+1rem)] short:pb-[calc(env(safe-area-inset-bottom)+0.75rem)]">
                  <Button 
                    onClick={handleSubmit}
                    disabled={grading || followingAway || (currentQuestion.type === 'fill_word' ? (fillMode === 'write' ? handStrokes.length === 0 : !fillInAnswer.trim()) : !selectedOption)}
                    className="w-full h-12 rounded-2xl border-none shadow-md shadow-indigo-500/20 bg-gradient-to-r from-indigo-600 to-violet-600 hover:from-indigo-500 hover:to-violet-500 active:scale-[0.99] disabled:opacity-100 disabled:from-slate-200 disabled:to-slate-200 disabled:text-slate-500 disabled:shadow-none text-white font-bold tracking-wider text-base transition-all duration-200"
                  >
                    {grading ? 'CHECKING…' : 'CHECK'}
                  </Button>
                </div>
              )}

            {/* Decorative blurs */}
            <div className="absolute top-1/4 -right-12 w-48 h-48 bg-indigo-300 rounded-full mix-blend-multiply filter blur-3xl opacity-20 pointer-events-none z-10"></div>
            <div className="absolute bottom-1/4 -left-12 w-48 h-48 bg-purple-300 rounded-full mix-blend-multiply filter blur-3xl opacity-20 pointer-events-none z-10"></div>

        </div>
      </div>
    </div>
  );
};

export default Exercise;
