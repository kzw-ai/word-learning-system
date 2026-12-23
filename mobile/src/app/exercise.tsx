import { router, useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useRef, useState, type ComponentRef } from 'react';
import {
  AccessibilityInfo,
  Alert,
  Animated,
  Keyboard,
  KeyboardAvoidingView,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  useWindowDimensions,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { fetchWordExercises } from '@/lib/apiClient';
import { authenticatedFetch, authenticatedGet } from '@/lib/authClient';
import { completeSentence, parseFillHint } from '@/lib/fillHint';
import { hapticError, hapticLight, hapticSelection, hapticSuccess, hapticWarning } from '@/lib/haptics';
import { gradeHandwriting, type Stroke } from '@/lib/handwriting';
import { curly, definitionPlain } from '@/lib/definition';
import { pinyinLine } from '@/lib/pinyinLine';
import { formatHiddenReviewTime, formatReviewTime } from '@/lib/reviewTime';
import { announce } from '@/lib/announce';
import { loadCharacterData } from '@/lib/strokeData';
import { activeNow } from '@/lib/activeClock';
import { isRealWordForm } from '@/lib/wordForm';
import { spokenOption } from '@/lib/spokenOption';
import type { ExerciseQuestionPayload } from '@/lib/types';
import type { ExerciseData } from '@/lib/timeTracker';
import HandwritingPad, { HandwritingThumb } from '@/components/HandwritingPad';
import StrokeOrderAnimation from '@/components/StrokeOrderAnimation';
import AudioPlayer from '@/components/AudioPlayer';
import Icon from '@/components/Icon';
import NavBar, { NavButton, NavNote } from '@/components/NavBar';
import PrimaryButton from '@/components/PrimaryButton';
import Screen from '@/components/Screen';
import ScrollArea from '@/components/ScrollArea';
import SecondaryButton from '@/components/SecondaryButton';
import { Senses, spokenSenses } from '@/components/Senses';
import Stem, { stemLabel } from '@/components/Stem';
import { cleanCollocation, TextWithTarget } from '@/components/CollocationText';
import { LoadError, Loading } from '@/components/LoadState';
import NoticeLine from '@/components/NoticeLine';
import NoWordNotice from '@/components/NoWordNotice';
import { useLearningContext } from '@/context/LearningContext';
import { reviewedToday, todayReviewKey, useFollowingAway, useLearningSession, useStudyingMark } from '@/context/LearningSessionContext';
import { useComprehensiveTracking } from '@/hooks/useTimeTracking';
import { useTapSettle } from '@/hooks/useTapSettle';
import { useWordData } from '@/hooks/useWordData';
import { caret, fontSize, hanzi, hasHanzi, ios, MAX_SCALE, pinyinColor, spacing, textStyle, tidyText, useScale, warm } from '@/theme';
import { addBackListener, isExpiredPromptVisible } from '@/lib/expiredPrompt';
import { flushOutbox, recordOutcome } from '@/lib/answerOutbox';

const DEFAULT_WORD_ID = 1;

const NEED_HANZI = 'Type a Chinese character, not pinyin.';
const WRITE_UNAVAILABLE = 'Couldn’t check handwriting right now. Type the character instead.';
const UNSAVED_SUMMARY = 'Some of your answers couldn’t be saved, so this word isn’t marked as done. It will come up again.';
const CHOOSE_AGAIN = 'Not quite. Try another one.';

/** 一次作答的编号：重传沿用同一个，服务器据此认出重复，不多记一条 */
let attemptSeq = 0;
const newAttemptId = (): string =>
  `${Date.now().toString(36)}-${(attemptSeq++).toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
const DEFAULT_WORD_NAME = '发生';
/** 答题工具按钮高 36：点按范围上下各多 4 */
const TOOL_SLOP = { top: 4, bottom: 4 };

// 小结里要查的（下次复习、本级进度、还剩几个到期）最多等这么久：查得慢就不显示那一行，不让 Continue 一直转圈（同网页）
const SUMMARY_WAIT_MS = 3_000;
// 作答传不上之后多久内的新作答不逐题重试（见 lastRecordFailAtRef）
const RECORD_RETRY_GAP_MS = 15_000;

type ExerciseQuestion = ExerciseQuestionPayload;
type RoundQuestion = ExerciseQuestion & { originIndex: number };

/** 再考一遍时选项打乱顺序，避免靠位置蒙对 */
const shuffled = <T,>(items: T[]): T[] => {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
};

interface WordSummary {
  correctFirstTry: number;
  totalBase: number;
  nextReviewAt: string | null;
  /** 本级学过几个词、一共几个（算上这个词）；复习时不查，没查到不显示 */
  level: { hskLevel: number; studied: number; words: number } | null;
  /** 复习时：今天还剩几个到期的词；没查到、不在复习时为 null */
  dueLeft: number | null;
  /** 有作答被服务器拒收、没存上：不说「做完了」，告诉学习者这个词还会再出现 */
  unsaved: boolean;
  /** 做完时是不是在复习：离开时会清掉复习模式，跳转途中按钮不跟着换 */
  reviewing: boolean;
  /** 哪天记成复习过了（不是复习、没记就是 null）：那天的复习列表里不再有它，过了那天又会出现 */
  hiddenOn: string | null;
}

const HAS_HANZI = /[\u3400-\u9fff]/;
/** 拉丁字母，带声调的也算（sheng、shēng） */
const HAS_LATIN = /[a-z\u00c0-\u024f]/i;

/** 归一化作答后再比对：去首尾空白、全角转半角、英文统一小写。 */
const normaliseAnswer = (value: string): string =>
  value
    .trim()
    .replace(/[！-～]/g, ch => String.fromCharCode(ch.charCodeAt(0) - 0xfee0))
    .replace(/　/g, ' ')
    .toLowerCase();

// 缺的总是正在学（或正在复习）的这个词里的一个字，题干上面不再解释一遍
const getQuestionTitle = (q: ExerciseQuestion, isWriting: boolean) => ({
  definition: 'Which word means this?',
  collocation: 'Which word completes the phrase?',
  choose_word: 'Which word completes the sentence?',
  fill_word: `${isWriting ? 'Write' : 'Type'} the missing character.`,
})[q.type] ?? 'Practice';

const plain = (text: string) => text.replace(/\s+/g, '');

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
  const [loadedWord, setLoadedWord] = useState<{ wordId: number; word: string } | null>(null);
  const wordLabel = (loadedWord && loadedWord.wordId === wordId ? loadedWord.word : null) ?? session.word ?? DEFAULT_WORD_NAME;
  const { word } = useWordData({ initialWordId: wordId });

  const exitRoute = session.reviewMode ? '/today-review' : '/';
  const exitLabel = session.reviewMode ? 'Review' : 'Home';
  const leavingRef = useRef(false);

  const scrollRef = useRef<ComponentRef<typeof ScrollView>>(null);
  const [questions, setQuestions] = useState<RoundQuestion[]>([]);
  // 原始题数：一轮最后追加「再考一遍」的题时，用来区分原轮与再考轮
  const [baseCount, setBaseCount] = useState(0);
  const [index, setIndex] = useState(0);
  const [selected, setSelected] = useState('');
  const [fillAnswer, setFillAnswer] = useState('');
  const [fillMode, setFillMode] = useState<'write' | 'type'>('write');
  // 打字只打了拼音（或汉字里还夹着拼音）就点了 Check：不判分，提示要打汉字。记下是哪串字，改了就收起提示
  const [rejectedText, setRejectedText] = useState<string | null>(null);
  const fillInputRef = useRef<ComponentRef<typeof TextInput>>(null);
  // 取不到答案字的笔画数据、没法判手写：这道题先改打字并说明原因；换下一题回到手写（同网页）。
  // 只复位这种被迫的改打字，学习者自己点的 Type instead 照旧
  const [writeUnavailable, setWriteUnavailable] = useState(false);
  const forcedTypeRef = useRef(false);
  const [handStrokes, setHandStrokes] = useState<Stroke[]>([]);
  const [writing, setWriting] = useState(false);
  const [inputFocused, setInputFocused] = useState(false);
  // 自己点了 Type instead 或 Type it again：输入框一出来就聚焦、弹出键盘。只管这一次，下一题不自己弹
  const [openKeyboard, setOpenKeyboard] = useState(false);
  const [showFeedback, setShowFeedback] = useState(false);
  const [isCorrect, setIsCorrect] = useState(false);
  // 答错再练（对齐网页版）：选择题第一次选错先划掉这一项再选一次；填字题写错可照着再写一遍；
  // 第一次就答错的题记进 repeatQueueRef，一轮最后再考一次（选项打乱顺序）
  const [eliminated, setEliminated] = useState<string[]>([]);
  const [copyMode, setCopyMode] = useState(false);
  const [handwritingHint, setHandwritingHint] = useState<string | null>(null);
  const attemptsRef = useRef<Record<string, number>>({});
  const repeatQueueRef = useRef<RoundQuestion[]>([]);
  const firstTryRef = useRef<(boolean | undefined)[]>([]);
  // 基础轮每题进度条的状态（按 originIndex 存）：答对绿、答错红；Once more 答对后红条修成绿条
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

  // 小屏（iPhone SE 这类高 667 的屏）收紧卡片内边距和选项行高，判题后题目、选项、反馈卡尽量一屏放下
  const { height, fontScale } = useWindowDimensions();
  const compact = height < 700;
  const bigText = fontScale > 1.3;
  // 圆圈里的字母、对照格里的字：圆圈、格子和字用同一个倍率，系统字号调大时字不会被切掉
  const badge = 30 * useScale(MAX_SCALE.badge);

  const current = questions[index] ?? null;
  const isRepeat = baseCount > 0 && index >= baseCount;
  const fillHint = current?.type === 'fill_word' ? parseFillHint(current.question) : null;
  const isFill = current?.type === 'fill_word';
  const isWriting = isFill && fillMode === 'write';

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
    setSaveError(null);
    setWriteUnavailable(false);
    if (forcedTypeRef.current) {
      forcedTypeRef.current = false;
      setFillMode('write');
    }
  }, []);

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
    fetchWordExercises(wordId, { limit: 5, options: 4 })
      .then(data => {
        if (cancelled) return;
        attemptsRef.current = {};
        repeatQueueRef.current = [];
        firstTryRef.current = [];
        setSummary(null);
        setResults([]);
        setStreak(0);
        setBaseCount(data.questions.length);
        setIndex(0);
        setRoundId(r => r + 1);
        setQuestions(data.questions.map((q, i) => ({ ...q, originIndex: i })));
        setLoadedWord(data.word ? { wordId: data.wordId, word: data.word } : null);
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
  const loadedLabel = loadedWord && loadedWord.wordId === wordId ? loadedWord.word : null;
  // 已经做完、停在小结页的不再补记：那时补记的时间是现在，会盖过这期间另一台设备上更新的进度
  useEffect(() => {
    if (!serverStateLoaded || !stateIsCurrent || !wordId || questions.length === 0 || summary) return;
    updateSession({ module: 'exercise', ...(isRealWordForm(loadedLabel) ? { word: loadedLabel } : {}) });
  }, [serverStateLoaded, stateIsCurrent, wordId, questions.length, loadedLabel, summary, updateSession]);

  // 点了 Continue、切题还没生效：同一批送到的第二次点击还拿着旧的 index 和 showFeedback（闭包），不再往下走。
  // 「再考一次」那一支第一次就把重考队列清空了，第二次会直接收尾、跳过整轮重考。切题生效后（下面的 effect）复位
  const advancingRef = useRef(false);

  // 切题或换新题集（roundId 变更，哪怕题数和 index 相同）时重置作答状态并计时
  useEffect(() => {
    advancingRef.current = false;
    if (!questions.length) return;
    clearAnswerState();
    // 上一题的反馈长、滚下去过的话，新题从头看（同网页）
    scrollRef.current?.scrollTo({ y: 0, animated: false });
    tracking.exerciseTimer.startTimer();
  }, [roundId, index, clearAnswerState]);

  // 打字时键盘弹出来、内容区变矮：题干长的话（小屏上），系统只把输入框滚到刚好贴着底栏，下边被渐隐盖住。滚到底让整个框露出来。
  // 等键盘完全出来再滚，早了会被系统自己滚的那一次盖掉
  useEffect(() => {
    if (!inputFocused) return;
    const sub = Keyboard.addListener('keyboardDidShow', () => scrollRef.current?.scrollToEnd({ animated: true }));
    return () => sub.remove();
  }, [inputFocused]);

  const needHanzi = isFill && !isWriting && !showFeedback && rejectedText !== null && rejectedText === fillAnswer;
  const hasAnswer = isFill ? (isWriting ? handStrokes.length > 0 : fillAnswer.trim().length > 0) : selected.length > 0;
  // 要保护的是题上还留着的所有内容，不只是当前输入方式的：手写了几笔再切到打字（或反过来），切回去还在（同网页）
  // 渲染时就更新（不等 effect）：刚写下第一笔的那一帧里取到服务器位置，也知道题上有内容
  answerPendingRef.current = !showFeedback && (selected.length > 0 || fillAnswer.trim().length > 0 || handStrokes.length > 0);

  const handleSubmit = async () => {
    if (!current || !hasAnswer || showFeedback || submittingRef.current || finishingRef.current || followingAway) return;
    // 登录失效提示开着（键盘的 Done、读屏还能点到底下）：先等学习者在提示里选
    if (isExpiredPromptVisible()) return;
    // 只打了拼音，或者汉字里还夹着拼音（「sheng生」）：不判分，提示要打汉字（同网页）。
    // 输入框里的字不动：拼音键盘还没选字的，候选还在，接着选就行
    if (isFill && !isWriting && HAS_HANZI.test(current.correctAnswer)
      && (!HAS_HANZI.test(fillAnswer) || HAS_LATIN.test(fillAnswer))) {
      hapticWarning();
      setRejectedText(fillAnswer);
      // 选中打错的（同网页）：直接打汉字就换掉，不会接成「sheng生」
      fillInputRef.current?.setSelection(0, fillAnswer.length);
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
    setWriting(false);
    try {
      const startTime = tracking.exerciseTimer.startTime;
      // 用时在点 Check 这一刻定下：手写判分要等笔画数据，等的时候切到后台、等下载都不算进这道题
      const endTime = new Date();
      // 作答算哪天和用时一样在这一刻定：手写判分等下载跨过午夜的，仍是昨天的作答
      const answerDay = todayReviewKey();
      const activeSeconds = tracking.exerciseTimer.getActiveSeconds();
      const waitFrom = activeNow();

      let correct = false;
      let userAnswer = '';
      let writtenAs = current.correctAnswer;
      let handwriting: ReturnType<typeof gradeHandwriting> | null = null;

      if (isFill) {
        if (isWriting) {
          // 手写：按笔画和答案字的标准笔画配对判分（不限笔顺）
          const data = await loadCharacterData(current.correctAnswer).catch(() => null);
          if (isSubmitStale()) return;
          if (!data) {
            // 取不到笔画数据：这道题改打字作答，说明原因；接着计时，等数据的这段不算进用时
            tracking.exerciseTimer.excludeSince(waitFrom);
            forcedTypeRef.current = true;
            setWriteUnavailable(true);
            setFillMode('type');
            return;
          }
          handwriting = gradeHandwriting(handStrokes, data);
          const alsoCorrect = current.options ?? [];
          let altMissing = false;
          for (const alt of alsoCorrect) {
            if (handwriting.correct) break;
            const altData = await loadCharacterData(alt).catch(() => null);
            if (isSubmitStale()) return;
            if (!altData) altMissing = true;
            const altResult = altData && gradeHandwriting(handStrokes, altData);
            if (altResult?.correct) {
              handwriting = altResult;
              writtenAs = alt;
            }
          }
          if (!handwriting.correct && altMissing) {
            // 没对上答案字，另一种也对的写法的笔画又取不到：判不了是不是写的它，不能按错记。
            // 同取不到答案字时：这道题改打字作答并说明，等数据的这段不算进用时
            tracking.exerciseTimer.excludeSince(waitFrom);
            forcedTypeRef.current = true;
            setWriteUnavailable(true);
            setFillMode('type');
            return;
          }
          correct = handwriting.correct;
          userAnswer = correct
            ? writtenAs
            : `[handwriting ${handwriting.matched}/${handwriting.expected} strokes, ${handwriting.extra} extra]`;
        } else {
          userAnswer = fillAnswer.trim();
          const alsoCorrect = current.options ?? [];
          correct = [current.correctAnswer, ...alsoCorrect].some(a => normaliseAnswer(userAnswer) === normaliseAnswer(a));
        }
      } else {
        userAnswer = selected;
        correct = selected === current.correctAnswer;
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
        const repeat: RoundQuestion = isFill
          ? current
          : { ...current, options: shuffled(current.options) };
        repeatQueueRef.current = [...repeatQueueRef.current, repeat];
      }

      // 选择题第一次选错：先不揭晓，划掉这一项再选一次（剩下至少两项才有得选）
      const canChooseAgain = !isFill && !correct && eliminated.length === 0 && current.options.length - 1 >= 2;
      if (canChooseAgain) {
        hapticWarning();
        setEliminated([selected]);
        setSelected('');
        setStreak(0);
        setResults(prev => {
          const next = [...prev];
          if (next[current.originIndex] === undefined) next[current.originIndex] = false;
          return next;
        });
        tracking.exerciseTimer.startTimer();
      } else {
        if (correct) {
          hapticSuccess();
        } else {
          hapticError();
        }
        if (handwriting && !correct) {
          if (handwriting.extra > 0 && handwriting.matched < handwriting.expected) {
            setHandwritingHint('Check the stroke count and shape.');
          } else if (handwriting.matched < handwriting.expected) {
            setHandwritingHint(`Matched ${handwriting.matched} of ${handwriting.expected} strokes.`);
          } else if (handwriting.extra > 0) {
            setHandwritingHint('Looks like there are extra strokes.');
          } else {
            setHandwritingHint(null);
          }
        } else {
          setHandwritingHint(null);
        }
        setIsCorrect(correct);
        // 连对只算第一次就答对的：划掉一项后改选对的、再考一次答对的都不加（也不清零），和进度条的颜色一致
        setStreak(prev => (correct ? (attemptCount === 1 ? prev + 1 : prev) : 0));
        setResults(prev => {
          const next = [...prev];
          // 原轮按首次结果标红/绿；Once more 轮答对后，把对应的红条修成绿条（答错维持红条）
          if (isRepeat) {
            if (correct) next[current.originIndex] = true;
          } else if (next[current.originIndex] === undefined) {
            next[current.originIndex] = correct;
          }
          return next;
        });
        setShowFeedback(true);
        // 对错、正确答案在屏幕上靠图标和颜色标出来，读屏器听不到：念一遍
        announce(correct ? 'Correct.' : `Not quite. The answer is ${current.correctAnswer}.`);
      }

      tracking.exerciseTimer.submitAnswer();
      tracking.trackEvent('exercise_submit', 'exercise', {
        questionId: current.id,
        isCorrect: correct,
        attemptCount,
        copy: copyMode,
        repeat: isRepeat,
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
        hesitationCount: tracking.exerciseTimer.hesitationCount,
        confidenceLevel: tracking.exerciseTimer.hesitationCount === 0 ? 5 : Math.max(1, 5 - tracking.exerciseTimer.hesitationCount),
        attemptCount,
        attemptId: newAttemptId(),
        responseTimeSeconds: activeSeconds,
      };

      // 判完分就记进本机待传队列，不等前面的作答存上：网络发送照旧串行，但前面的没传上、页面被关、
      // App 被回收时，这一条也不丢（下次打开补传）
      void tracking.persistExercise(recordPayload).then(kept => {
        if (kept) keptRecordsRef.current.add(recordPayload);
      });
      // 只看每道题的第一次作答（同网页）：服务器按它排复习。照写、最后再考拖过午夜的，复习仍排在今天，不能记成今天复习过
      if (attemptCount === 1) lastAnswerDayRef.current = answerDay;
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
    setHandStrokes([]);
    setFillAnswer('');
    // 再打一遍：键盘直接出来
    setInputFocused(false);
    setOpenKeyboard(fillMode === 'type');
    tracking.exerciseTimer.startTimer();
  };

  const handleContinue = async () => {
    // 还没判的题上没有 Continue：这次渲染以后才到的点击（连点）不再往下翻
    if (finishingRef.current || advancingRef.current || !showFeedback) return;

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
      // 同复习列表：今天复习过的不算
      const dueLeft = Array.isArray(due) ? due.filter((item: { word_id: number }) => !reviewed.includes(item.word_id)).length : null;
      const progressRow = Array.isArray(progressRows)
        ? progressRows.find((item: { wordId?: number; nextReview?: string | null }) => item.wordId === wordId) : null;
      const nextReviewAt: string | null = progressRow?.nextReview ?? null;
      const hskLevel: number | undefined = dashboard?.overallProgress?.hskLevel;
      const levelRow = hskLevel ? dashboard?.overallProgress?.levels?.[String(hskLevel)] : undefined;
      const level = hskLevel && levelRow?.studied > 0 ? { hskLevel, studied: levelRow.studied, words: levelRow.words } : null;

      if (isStale()) return;
      const totalBase = baseCount || questions.length;
      const correctFirstTry = firstTryRef.current.slice(0, totalBase).filter(v => v === true).length;
      if (allSaved) hapticSuccess();
      setSummary({ correctFirstTry, totalBase, nextReviewAt, level, dueLeft, unsaved: !allSaved, reviewing: Boolean(session.reviewMode), hiddenOn: hiddenToday ? lastAnswerDayRef.current : null });
    } finally {
      // 换了人或换了一轮：新一轮开始时已经复位过这把锁，之后它自己的收尾可能正锁着，这里不替它解开
      const otherRound = userIdRef.current !== startUserId || roundIdRef.current !== startRoundId;
      if (!navigated && !otherRound) {
        finishingRef.current = false;
        if (mountedRef.current) setFinishing(false);
      }
    }
  };

  // Check 和答完以后的 Continue、Write it again 在底栏同一个位置；小结换上来的主按钮又在 Continue 的位置
  const settle = useTapSettle(showFeedback);
  const settleSummary = useTapSettle(Boolean(summary));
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

  // 小结里「没存上」：要自己念（底栏的提示见 NoticeLine）
  const summaryUnsaved = Boolean(summary?.unsaved);
  useEffect(() => {
    if (summaryUnsaved) announce(UNSAVED_SUMMARY);
  }, [summaryUnsaved]);

  const goHome = () => {
    router.replace('/');
    if (session.reviewMode) updateSession({ reviewMode: null });
  };

  // 学习位置还没恢复完（含身份刚切换）也显示加载中：不显示上一个身份的题，也不抢先显示「没有要练的词」
  if (loading || !hydrated || !restored || !stateIsCurrent) {
    return (
      <Screen>
        {/* 弱网下可能要等很久：加载中也能离开（iOS 关了边缘右滑返回） */}
        <NavBar
          title="Practice"
          left={
            <NavButton
              label={exitLabel}
              direction="back"
              onPress={requestExit}
              accessibilityLabel={session.reviewMode ? 'Back to review list' : 'Back to home'}
            />
          }
        />
        <View style={styles.pane}>
          <Loading>Loading the exercises…</Loading>
        </View>
      </Screen>
    );
  }

  if (error) {
    return (
      <Screen>
        <NavBar
          title="Practice"
          left={
            <NavButton
              label={exitLabel}
              direction="back"
              onPress={requestExit}
              accessibilityLabel={session.reviewMode ? 'Back to review list' : 'Back to home'}
            />
          }
        />
        <View style={styles.pane}>
          <LoadError title={error} onRetry={() => setReloadKey(k => k + 1)} />
        </View>
      </Screen>
    );
  }

  if (summary) {
    // 全部一次答对才给成就徽章；有错的（已经补练过）是普通的绿勾。一边发徽章一边写「0 / 2 (0%)」，两样都不可信
    const perfect = summary.totalBase > 0 && summary.correctFirstTry === summary.totalBase;
    // 复习时答错的词又排在今天，但今天的复习列表不再出现复习过的词：下一次见到它是明天
    const nextReview = !summary.nextReviewAt ? null
      : summary.hiddenOn === todayReviewKey() ? formatHiddenReviewTime(summary.nextReviewAt) : formatReviewTime(summary.nextReviewAt);
    // 这是最后一个到期的：按钮不能还写「接着复习」，点下去是「今天都复习完了」
    const lastReview = summary.reviewing && summary.dueLeft === 0;
    const rows = [
      // 一道都没一次答对的不写「0 of 3」：错过的后面都重新练过了，这时最要紧的是下次什么时候再来
      summary.correctFirstTry > 0
        ? ['Right on the first try', `${summary.correctFirstTry} of ${summary.totalBase}`]
        : ['Practiced', `${summary.totalBase} ${summary.totalBase === 1 ? 'question' : 'questions'}`],
      // 单独一行显示：句子里用的「on Dec 24 at 4:00 PM」「tomorrow」去掉 on、改成大写开头
      ...(nextReview ? [['Next review', nextReview.replace(/^on /, '').replace(/^./, c => c.toUpperCase())]] : []),
      ...(summary.reviewing && summary.dueLeft ? [['Still due today', `${summary.dueLeft} ${summary.dueLeft === 1 ? 'word' : 'words'}`]] : []),
      ...(summary.level ? [[`HSK ${summary.level.hskLevel} words studied`, `${summary.level.studied} of ${summary.level.words}`]] : []),
    ];
    return (
      <Screen>
        <NavBar
          title="Practice"
          left={
            <NavButton
              label={summary.reviewing ? 'Review' : 'Home'}
              direction="back"
              onPress={() => leaveSummary(() => router.replace(summary.reviewing ? '/today-review' : '/'))}
              accessibilityLabel={summary.reviewing ? 'Back to review list' : 'Back to home'}
            />
          }
        />

        <ScrollArea contentContainerStyle={[styles.summaryContent, compact && styles.contentInnerCompact]}>
          <View style={[styles.summaryHero, compact && styles.summaryHeroCompact]}>
            <Pop>
              <Icon
                name={summary.unsaved ? 'warning' : perfect ? 'done' : 'correct'}
                size={44}
                color={summary.unsaved ? ios.secondaryLabel : perfect ? warm.icon : ios.green}
              />
            </Pop>
            <Text style={styles.summaryTitle} accessibilityRole="header">
              {summary.unsaved ? 'Practice finished' : summary.reviewing ? 'Review done' : 'First round done'}
            </Text>
            <Text style={styles.summaryWord} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.5} maxFontSizeMultiplier={MAX_SCALE.hero} accessibilityLanguage="zh-CN">
              {word?.hanzi ?? wordLabel}
            </Text>
            {word?.pinyin ? (
              // 左边留出和喇叭一样宽的空：拼音和上面的字在同一条中线上
              <View style={styles.summaryPinyinRow}>
                <View style={styles.summaryAudio} />
                <Text style={styles.summaryPinyin}>{word.pinyin}</Text>
                <View style={styles.summaryAudio}>
                  <AudioPlayer text={word.hanzi || wordLabel} audioUrl={word.audio || undefined} language="zh-CN" label="Play the word" />
                </View>
              </View>
            ) : null}
            {word?.definition ? (
              <Text style={styles.summaryDef} numberOfLines={bigText ? undefined : 2} {...tidyText}>
                {definitionPlain(word.definition)}
              </Text>
            ) : null}
          </View>

          <View style={styles.summaryList}>
            {rows.map(([label, value], i) => (
              <View key={label} style={[styles.summaryRow, i > 0 && styles.summaryRowDivider]} accessible accessibilityLabel={`${label}: ${value}`}>
                <Text style={styles.summaryRowLabel}>{label}</Text>
                <Text style={styles.summaryRowValue} {...tidyText}>{value}</Text>
              </View>
            ))}
          </View>
          {summary.unsaved ? (
            <Text style={styles.summaryNote} accessibilityRole="alert" {...tidyText}>
              {UNSAVED_SUMMARY}
            </Text>
          ) : null}
        </ScrollArea>

        <View style={styles.summaryFooter}>
          {summary.reviewing ? (
            <>
              {/* next=1：直接开始下一个到期的词；都做完了就停在那一页 */}
              <PrimaryButton title={lastReview ? 'Finish' : 'Continue reviewing'} onPress={settleSummary(() => leaveSummary(() => router.replace({ pathname: '/today-review', params: { next: '1' } })))} />
              <SecondaryButton title="Back to home" onPress={settleSummary(() => leaveSummary(goHome))} />
            </>
          ) : (
            <>
              <PrimaryButton title="Next word" onPress={settleSummary(() => leaveSummary(() => router.replace('/word-learning-entrance')))} />
              <SecondaryButton title="See my progress" onPress={settleSummary(() => leaveSummary(() => router.replace('/learning-dashboard')))} />
            </>
          )}
        </View>
      </Screen>
    );
  }

  if (!wordId) {
    return (
      <Screen center>
        <View style={styles.wide}>
          <NoWordNotice />
        </View>
      </Screen>
    );
  }

  if (!current) {
    return (
      <Screen>
        <NavBar title="Practice" left={<NavButton label="Home" direction="back" onPress={goHome} accessibilityLabel="Back to home" />} />
        <View style={styles.pane}>
          <LoadError title="Couldn’t load the exercises" onRetry={() => setReloadKey(k => k + 1)} />
        </View>
      </Screen>
    );
  }

  // 进度条始终保持原轮题数（不跳变、不洗成黑条）：Once more 轮保留红/绿条，当前正在重做的那段红条加粗，答对后翻绿
  const totalBase = baseCount || questions.length;
  const repeatTotal = Math.max(1, questions.length - baseCount);
  // 答完给出的整句、整条搭配：正好是这个词的例句、搭配就用那条录音，不是就用系统朗读
  const filledSentence = fillHint ? completeSentence(fillHint.stem, current.correctAnswer) : '';
  const chosenSentence = current.type === 'choose_word' ? completeSentence(current.question, current.correctAnswer) : '';
  const example = filledSentence || chosenSentence
    ? word?.examples?.find(item => plain(item.sentence) === plain(filledSentence || chosenSentence)) : undefined;
  const filledPhrase = current.type === 'collocation' ? completeSentence(current.question, current.correctAnswer) : '';
  const phraseAudio = word?.collocations?.find(item => plain(cleanCollocation(item.collocation)) === plain(filledPhrase))?.audio;
  const typed = fillAnswer.trim();

  return (
    <View style={styles.root}>
    <SafeAreaView style={styles.safe}>
      <NavBar
        title="Practice"
        // 左上「‹ Home / ‹ Review」退出：iOS 关了边缘右滑返回，没有它练习页中途出不去。
        // 已经答过的题都已提交，照常算；中间不放词，免得提示答案
        left={
          <NavButton
            label={exitLabel}
            direction="back"
            onPress={requestExit}
            accessibilityLabel={session.reviewMode ? 'Back to review list' : 'Back to home'}
          />
        }
        right={
          isRepeat ? (
            <View style={styles.repeatBadge} accessible accessibilityLabel={`Once more: ${index - baseCount + 1} of ${repeatTotal}`}>
              <Text style={styles.repeatBadgeText} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.85} maxFontSizeMultiplier={MAX_SCALE.nav}>
                Once more · {index - baseCount + 1}/{repeatTotal}
              </Text>
            </View>
          ) : (
            <NavNote accessibilityLabel={`Question ${index + 1} of ${totalBase}`}>
              {index + 1} of {totalBase}
            </NavNote>
          )
        }
      />
      {/* 一题一段：答对绿、答错红；Once more 轮保持原段红绿颜色，当前正在重做的红段略加粗，答对即翻绿 */}
      <View style={styles.progress} accessible={false}>
        {Array.from({ length: totalBase }, (_, i) => {
          const isActive = i === current.originIndex;
          return (
            <View
              key={i}
              style={[
                styles.progressSeg,
                results[i] === true && styles.progressSegRight,
                results[i] === false && styles.progressSegWrong,
                isActive && results[i] === undefined && styles.progressSegOn,
                isRepeat && isActive && results[i] === false && styles.progressSegActiveRetry,
              ]}
            />
          );
        })}
      </View>

      <ScrollArea
        ref={scrollRef}
        contentContainerStyle={[styles.contentInner, compact && styles.contentInnerCompact]}
        keyboardShouldPersistTaps="handled"
        scrollEnabled={!writing}
        // 判题后反馈卡出现在选项下面；小屏（iPhone SE）上会落到按钮后面，内容变高时滚到底让它露出来
        onContentSizeChange={() => {
          if (showFeedback || needHanzi) scrollRef.current?.scrollToEnd({ animated: true });
        }}
      >
        <View style={[styles.card, compact && styles.cardCompact]}>
          <Text style={styles.questionTitle}>{getQuestionTitle(current, isWriting)}</Text>
          {/* 题干统一使用系统黑体，中英文混排干净利落、小字号扫读更清晰。
              答完把答案填回空位（绿色），看到的是完整的句子。填字题、搭配题的发音就在这里：下面的反馈卡里不再把同一句印一遍 */}
          <View style={styles.stemRow}>
            <Text
              style={[styles.questionStem, styles.flex]}
              {...tidyText}
              accessibilityLanguage={current.type === 'definition' ? undefined : 'zh-CN'}
              accessibilityLabel={current.type === 'definition' ? spokenSenses(current.question) : stemLabel(fillHint ? fillHint.stem : current.question, showFeedback ? current.correctAnswer : null)}
            >
              {current.type === 'definition'
                ? <Senses definition={current.question} />
                : <Stem text={fillHint ? fillHint.stem : current.question} answer={showFeedback ? current.correctAnswer : null} word={wordLabel} size={22} oneChar={isFill} />}
            </Text>
            {/* 答题前就占住喇叭的位置：答完句子不重新折行，字不挪地方 */}
            {filledSentence || filledPhrase ? (
              <View style={[styles.lineAudio, styles.stemAudio]}>
                {showFeedback && (filledSentence
                  ? <AudioPlayer text={filledSentence} audioUrl={example?.audio || undefined} language="zh-CN" label="Play the sentence" />
                  : <AudioPlayer text={filledPhrase} audioUrl={phraseAudio || undefined} language="zh-CN" label="Play the phrase" />)}
              </View>
            ) : null}
          </View>
          {/* 填字题答完给整句的英文：答题前不给，不然不用想就知道缺哪个字 */}
          {showFeedback && filledSentence && example?.translation ? (
            <Text style={styles.gloss} {...tidyText}>{curly(example.translation)}</Text>
          ) : null}
          {current.type === 'collocation' && current.gloss ? (
            <Text style={styles.gloss}>{curly(current.gloss)}</Text>
          ) : null}
          {/* 答完就用不着了 */}
          {fillHint?.hint && !showFeedback ? (
            <Text style={styles.hint}>
              Hint: the pinyin {fillHint.initialOnly ? 'starts with' : 'is'}{' '}
              <Text style={styles.hintStrong}>“{fillHint.hint}”</Text>
            </Text>
          ) : null}
          {/* 填字答错后「照着再写/再打」：大号展示标准答案字作对照 */}
          {copyMode && isFill && !showFeedback ? (
            <View style={styles.copyPrompt}>
              <Text style={styles.copyPromptLabel}>{isWriting ? 'Copy this character:' : 'Type this character:'}</Text>
              <Text style={styles.copyPromptChar} accessibilityLanguage="zh-CN">{current.correctAnswer}</Text>
            </View>
          ) : null}
        </View>

        {/* 作答区。填字题答完以后收起：写的（打的）字缩小放进反馈卡，和标准写法并排 */}
        {isFill && showFeedback ? null : isFill && isWriting ? (
          <View style={styles.writeArea}>
            {/* 判分（等笔画数据）期间不能再改：反馈卡显示的笔迹、输入方式要和判的那份一致 */}
            <HandwritingPad
              strokes={handStrokes}
              onChange={setHandStrokes}
              disabled={submitting}
              onWritingChange={setWriting}
            />
            <View style={styles.writeTools}>
              <Pressable style={styles.toolBtn} hitSlop={TOOL_SLOP} onPress={() => { hapticLight(); setHandStrokes(handStrokes.slice(0, -1)); }} disabled={handStrokes.length === 0 || submitting} accessibilityRole="button" accessibilityState={{ disabled: handStrokes.length === 0 || submitting }}>
                <Text style={[styles.toolText, handStrokes.length === 0 && styles.toolTextDisabled]}>Undo</Text>
              </Pressable>
              <Pressable style={styles.toolBtn} hitSlop={TOOL_SLOP} onPress={() => { hapticLight(); setHandStrokes([]); }} disabled={handStrokes.length === 0 || submitting} accessibilityRole="button" accessibilityState={{ disabled: handStrokes.length === 0 || submitting }}>
                <Text style={[styles.toolText, handStrokes.length === 0 && styles.toolTextDisabled]}>Clear</Text>
              </Pressable>
              <Pressable style={[styles.toolBtn, styles.toolBtnPrimary]} hitSlop={TOOL_SLOP} accessibilityRole="button" disabled={submitting} onPress={() => { hapticLight(); setWriting(false); setOpenKeyboard(true); setFillMode('type'); }}>
                <Text style={[styles.toolText, styles.toolTextPrimary]}>Type instead</Text>
              </Pressable>
            </View>
          </View>
        ) : isFill ? (
          <View style={styles.writeArea}>
            <View>
              <TextInput
                {...caret}
                style={[styles.fillInput, inputFocused && styles.fillInputFocused]}
                value={fillAnswer}
                ref={fillInputRef}
                // 一改字就收起提示：再用拼音键盘打同样的字母、还没选字时不提前说「要打汉字」
                onChangeText={text => { setFillAnswer(text); setRejectedText(null); }}
                autoFocus={openKeyboard}
                onFocus={() => { setInputFocused(true); setOpenKeyboard(false); }}
                onBlur={() => setInputFocused(false)}
                editable={!submitting}
                autoCapitalize="none"
                autoCorrect={false}
                returnKeyType="done"
                maxFontSizeMultiplier={MAX_SCALE.hero}
                accessibilityLabel="Type the missing character"
                // 按 Done 不收键盘：打的是拼音时要接着打。判完分输入框撤掉，键盘跟着收起
                submitBehavior="submit"
                onSubmitEditing={() => {
                  // 键盘上的 Done 不经过 Check 按钮：自己告诉学习位置「用户动了」
                  noteUserActivity();
                  handleSubmit();
                }}
              />
              {/* 不用 placeholder：它按输入文字的大字号画，比题干还抢眼。光标进了框就收起：居中的光标会压在这行字上 */}
              {!fillAnswer && !inputFocused && (
                <View style={styles.fillPlaceholder} accessible={false} importantForAccessibility="no-hide-descendants">
                  <Text style={styles.fillPlaceholderText}>Type here</Text>
                </View>
              )}
            </View>
            {needHanzi && <NoticeLine>{NEED_HANZI}</NoticeLine>}
            {writeUnavailable && <NoticeLine>{WRITE_UNAVAILABLE}</NoticeLine>}
            <Pressable
              style={[styles.toolBtn, styles.toolBtnPrimary]}
              hitSlop={TOOL_SLOP}
              accessibilityRole="button"
              disabled={submitting}
              onPress={() => { hapticLight(); forcedTypeRef.current = false; setWriteUnavailable(false); setInputFocused(false); setFillMode('write'); }}
            >
              <Text style={[styles.toolText, styles.toolTextPrimary]}>Write instead</Text>
            </Pressable>
          </View>
        ) : (
          <View style={[styles.options, compact && styles.optionsCompact]} accessibilityRole="radiogroup">
            {current.options.map((option, i) => {
              const letter = String.fromCharCode(65 + i);
              const isSelected = selected === option;
              const isEliminated = !showFeedback && eliminated.includes(option);
              const showCorrect = showFeedback && option === current.correctAnswer;
              const showWrong = showFeedback && isSelected && option !== current.correctAnswer;
              const faded = showFeedback && !showCorrect && !isSelected;
              // 给读屏器念的对错（屏幕上靠颜色和图标）
              const verdict = showCorrect ? (isSelected ? 'Your answer, correct' : 'The correct answer')
                : showWrong ? 'Your answer, not correct'
                  : isEliminated ? 'Not this one' : undefined;
              const language = hasHanzi(option) ? 'zh-CN' : undefined;
              return (
                <Pressable
                  key={i}
                  style={[
                    styles.option,
                    compact && styles.optionCompact,
                    isSelected && !showFeedback && styles.optionSelected,
                    isEliminated && styles.optionWrong,
                    showCorrect && styles.optionCorrect,
                    showWrong && styles.optionWrong,
                    faded && styles.optionFaded,
                  ]}
                  onPress={() => {
                    if (showFeedback || isEliminated) return;
                    hapticSelection();
                    // 已经选了一项又改选别的：记一次犹豫（同网页），上报的信心由犹豫次数推出
                    if (selected && selected !== option) tracking.exerciseTimer.recordHesitation();
                    setSelected(option);
                  }}
                  disabled={showFeedback || isEliminated}
                  // 判完以后这一行里有发音按钮：整行不再是一个元素，对错写在下面选项文字的标签里
                  accessible={!showFeedback}
                  accessibilityRole="radio"
                  accessibilityState={{ selected: isSelected, disabled: showFeedback || isEliminated }}
                  {...spokenOption(option, verdict, language)}
                >
                  <View
                    style={[
                      styles.letterBadge,
                      { width: badge, height: badge, borderRadius: badge / 2 },
                      isSelected && !showFeedback && styles.letterBadgeSelected,
                      (showCorrect || showWrong || isEliminated) && styles.letterBadgeOnTint,
                      // 揭晓以后，第一次选错的那项字母还是红的：看得出自己先选过它
                      faded && eliminated.includes(option) && styles.optionWrong,
                    ]}
                  >
                    <Text
                      maxFontSizeMultiplier={MAX_SCALE.badge}
                      style={[
                        styles.optionLetter,
                        isSelected && !showFeedback && styles.optionLetterOn,
                        showCorrect && styles.optionLetterCorrect,
                        (showWrong || isEliminated) && styles.optionLetterWrong,
                        faded && (eliminated.includes(option) ? styles.optionLetterWrong : styles.optionTextFaded),
                      ]}
                    >
                      {letter}
                    </Text>
                  </View>
                  <Text
                    style={[
                      styles.optionText,
                      // 选错的那项只调浅，不加删除线：横线划在汉字上像多了一笔
                      isEliminated && styles.optionTextEliminated,
                      faded && styles.optionTextFaded,
                    ]}
                    {...spokenOption(option, verdict, language)}
                  >
                    {option}
                  </Text>
                  {/* 答完才给发音（正确项和自己选的那项）：先凭字形作答，答完再把音和形连起来。
                      对错图标一直在最右边：第一次选错和揭晓以后停在同一处 */}
                  {showFeedback && (showCorrect || isSelected) && language && (
                    <View style={styles.optionAudio}>
                      <AudioPlayer
                        text={option.replace(/（[^）]*）/g, '')}
                        audioUrl={current.optionAudio?.[option]}
                        language="zh-CN"
                        label={showCorrect ? 'Play the correct answer' : 'Play your answer'}
                      />
                    </View>
                  )}
                  {(showCorrect || showWrong || isEliminated) && (
                    <Icon name={showCorrect ? 'correct' : 'wrong'} size={22} color={showCorrect ? ios.green : ios.red} />
                  )}
                </Pressable>
              );
            })}
            {eliminated.length > 0 && !showFeedback && <NoticeLine style={styles.notice}>{CHOOSE_AGAIN}</NoticeLine>}
          </View>
        )}

        {showFeedback && (
          <View style={[styles.feedback, compact && styles.cardCompact]}>
            <FeedbackHead
              correct={isCorrect}
              streak={streak}
              retrySuccess={isCorrect && (attemptsRef.current[current.id] ?? 1) > 1}
            />
            {/* 正确答案不再写一遍：选择题那一项已经标成绿色带对勾；填字题的答案填进了上面的句子，下面还有标准写法。
                读屏器由上面的 announce 念 */}
            {!isCorrect && isFill && handwritingHint ? (
              <Text style={styles.feedbackHint}>{handwritingHint}</Text>
            ) : null}
            {isFill && current.options.length > 0 ? (
              <Text style={styles.feedbackHint}>Also accepted: {current.options.join(', ')}</Text>
            ) : null}
            {/* 例句题的那一句和它的拼音、英文、录音；填字题的整句、搭配题的整条在上面的题目卡里 */}
            {chosenSentence ? (
              <AnswerLine
                text={chosenSentence}
                segmentedPinyin={example?.pinyin}
                audio={example?.audio}
                label="Play the sentence"
                translation={example?.translation}
              />
            ) : null}
            {/* 词、拼音、释义。例句题上面已经有整句的拼音和翻译；释义题的题干就是这句释义，不重复 */}
            {word && !(chosenSentence && example?.pinyin) && (
              <Text style={styles.feedbackWordInfo}>
                <Text style={styles.feedbackWordLabel}>{wordLabel}</Text>{' '}
                <Text style={styles.feedbackPinyin}>{word.pinyin}</Text>
                {current.type !== 'definition' && (
                  <Text style={styles.feedbackWordDef}> · {definitionPlain(word.definition)}</Text>
                )}
              </Text>
            )}
            {/* 填字题：自己写（或打）的字和标准写法（笔顺动画）并排对照 */}
            {isFill && (
              <View style={styles.compareRow}>
                {isWriting && handStrokes.length > 0 && (
                  <View style={styles.compareItem}>
                    <HandwritingThumb strokes={handStrokes} size={88} result={isCorrect ? 'correct' : 'wrong'} />
                    <Text style={styles.compareLabel}>Your writing</Text>
                  </View>
                )}
                {/* 打的就是答案字时不放：和右边的标准写法一模一样 */}
                {!isWriting && typed.length > 0 && normaliseAnswer(typed) !== normaliseAnswer(current.correctAnswer) && (
                  <View style={styles.compareItem}>
                    <View style={[styles.typedThumb, { borderColor: isCorrect ? ios.green : ios.red }]}>
                      <Text style={styles.typedThumbText} allowFontScaling={false} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.25} accessibilityLanguage="zh-CN">
                        {typed}
                      </Text>
                    </View>
                    <Text style={styles.compareLabel}>Your answer</Text>
                  </View>
                )}
                <View style={styles.compareItem}>
                  <StrokeOrderAnimation character={current.correctAnswer} size={88} />
                </View>
              </View>
            )}
          </View>
        )}
      </ScrollArea>

      <KeyboardAvoidingView behavior="padding">
        <View style={styles.footer}>
          {/* 收尾没存上：提示下面只留一个「Try again」，不让人在「再写一次」和 Continue 之间猜该点哪个 */}
          {saveError ? <NoticeLine key={saveFailures} style={styles.saveError}>{saveError}</NoticeLine> : null}
          {!showFeedback ? (
            <PrimaryButton title="Check" onPress={handleSubmit} disabled={!hasAnswer || submitting || finishing || followingAway} loading={submitting} />
          ) : saveError ? (
            <PrimaryButton title="Try again" onPress={settle(handleContinue)} loading={finishing} />
          ) : !isCorrect && isFill ? (
            <View style={styles.footerStack}>
              <PrimaryButton title={isWriting ? 'Write it again' : 'Type it again'} onPress={settle(handleCopyAgain)} disabled={finishing} />
              <SecondaryButton title="Continue" onPress={settle(handleContinue)} loading={finishing} />
            </View>
          ) : (
            <PrimaryButton title="Continue" onPress={settle(handleContinue)} loading={finishing} />
          )}
        </View>
      </KeyboardAvoidingView>
    </SafeAreaView>
    </View>
  );
}

/** 图标弹一下出现。系统开了「减弱动态效果」时不弹，直接显示 */
function Pop({ children }: { children: React.ReactNode }) {
  const pop = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    let cancelled = false;
    AccessibilityInfo.isReduceMotionEnabled().then(reduce => {
      if (cancelled) return;
      if (reduce) pop.setValue(1);
      else Animated.spring(pop, { toValue: 1, friction: 4, tension: 160, useNativeDriver: true }).start();
    });
    return () => {
      cancelled = true;
    };
  }, [pop]);
  const scale = pop.interpolate({ inputRange: [0, 1], outputRange: [0.4, 1] });
  return <Animated.View style={{ transform: [{ scale }], opacity: pop }}>{children}</Animated.View>;
}

/** 反馈卡的标题行：标题用黑字，颜色只在图标上（同微信 WeUI 结果页）；连对两题以上，右边一个小火苗加一行灰字 */
function FeedbackHead({ correct, streak, retrySuccess = false }: { correct: boolean; streak: number; retrySuccess?: boolean }) {
  return (
    <View style={styles.feedbackHead}>
      <Pop>
        <Icon name={correct ? 'correct' : 'wrong'} size={28} color={correct ? ios.green : ios.red} />
      </Pop>
      <Text style={styles.feedbackTitle}>{!correct ? 'Not quite' : retrySuccess ? 'That’s it!' : streak >= 3 ? 'Excellent!' : 'Correct'}</Text>
      {correct && !retrySuccess && streak >= 2 && (
        <View style={styles.streak} accessible accessibilityLabel={`${streak} correct in a row`}>
          <Icon name="flame" size={15} color={warm.icon} />
          <Text style={styles.streakText}>{streak} in a row</Text>
        </View>
      )}
    </View>
  );
}

/** 反馈卡里的整句：右边是发音，句子折成两行时和第一行对齐（同网页 AnswerLine） */
function AnswerLine({ text, audio, label, segmentedPinyin, translation }: {
  text: string;
  audio?: string | null;
  label: string;
  /** 例句的拼音素材（带分词） */
  segmentedPinyin?: string | null;
  translation?: string | null;
}) {
  return (
    <View style={styles.answerLine}>
      <View style={styles.answerText}>
        <TextWithTarget text={text} segmentedPinyin={segmentedPinyin} style={styles.feedbackWordInfo} />
        {segmentedPinyin ? <Text style={styles.answerPinyin} {...tidyText}>{pinyinLine(segmentedPinyin)}</Text> : null}
        {translation ? <Text style={styles.feedbackHint} {...tidyText}>{curly(translation)}</Text> : null}
      </View>
      <View style={styles.lineAudio}>
        <AudioPlayer text={text} audioUrl={audio || undefined} language="zh-CN" label={label} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: ios.groupedBg },
  safe: { flex: 1 },
  // 同学习页的导航栏：标题居中，右侧是题号
  progress: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: spacing.xl, marginTop: spacing.xs, marginBottom: spacing.xs, height: 6 },
  progressSeg: { flex: 1, height: 3, borderRadius: 999, backgroundColor: '#d1d1d6' },
  progressSegOn: { backgroundColor: ios.label },
  progressSegRight: { backgroundColor: ios.greenBar },
  progressSegWrong: { backgroundColor: ios.amberBar },
  progressSegActiveRetry: { height: 5 },
  contentInner: { paddingHorizontal: spacing.xl, paddingTop: spacing.xl, paddingBottom: spacing.xl, gap: spacing.lg },
  contentInnerCompact: { paddingTop: spacing.md, paddingBottom: spacing.md, gap: spacing.md },
  card: { backgroundColor: ios.surface, borderRadius: 20, padding: spacing.xl, gap: spacing.sm },
  cardCompact: { paddingHorizontal: spacing.lg, paddingVertical: spacing.md, gap: spacing.xs },
  questionTitle: { ...textStyle.subheadline, fontWeight: '500', color: ios.secondaryLabel },
  questionStem: { fontSize: 22, fontWeight: '600', color: ios.label, lineHeight: 30 },
  stemRow: { flexDirection: 'row', alignItems: 'flex-start', gap: spacing.sm },
  // 喇叭和第一行字对齐，右边缘和学习页的列表一样（按钮四周有留白）
  lineAudio: { marginRight: -spacing.sm, marginVertical: -4 },
  stemAudio: { minWidth: 36, minHeight: 36 },
  gloss: { ...textStyle.subheadline, color: ios.secondaryLabel },
  hint: { ...textStyle.subheadline, color: ios.secondaryLabel },
  hintStrong: { fontWeight: '700', color: ios.label },
  options: { gap: spacing.md },
  optionsCompact: { gap: spacing.sm },
  // 所有选项都留 2pt 透明边框，选中时只换颜色，行高不跳
  option: {
    minHeight: 60,
    borderRadius: 16,
    borderWidth: 2,
    borderColor: 'transparent',
    backgroundColor: ios.surface,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
  },
  optionCompact: { minHeight: 52, paddingVertical: spacing.sm },
  optionSelected: { borderColor: ios.tint, backgroundColor: ios.tintBg },
  // 判题后：对的浅绿底、错的浅红底（同 iOS 的 tinted 样式，像荧光笔划重点），字仍是黑色；
  // 没选的项不整体变透明（会发灰发脏），只把字调浅
  optionCorrect: { backgroundColor: ios.greenBg },
  optionWrong: { backgroundColor: ios.redBg },
  optionFaded: {},
  letterBadge: {
    backgroundColor: ios.fill,
    alignItems: 'center',
    justifyContent: 'center',
  },
  letterBadgeSelected: { backgroundColor: ios.tint },
  letterBadgeOnTint: { backgroundColor: '#ffffff' },
  optionLetterCorrect: { color: ios.green },
  optionLetterWrong: { color: ios.red },
  optionTextFaded: { color: ios.tertiaryLabel },
  optionLetter: { fontSize: 15, fontWeight: '700', color: ios.secondaryLabel },
  optionLetterOn: { color: '#ffffff' },
  optionText: { flex: 1, fontSize: 20, fontWeight: '500', color: ios.label },
  optionTextEliminated: { color: ios.secondaryLabel },
  // 发音按钮比一行字高：不撑高这一行，揭晓时下面的选项不跳
  optionAudio: { marginVertical: -6, marginRight: -spacing.xs },
  notice: { paddingHorizontal: spacing.xs, paddingTop: 2 },
  repeatBadge: {
    backgroundColor: ios.fill,
    borderRadius: 999,
    paddingHorizontal: 8,
    paddingVertical: 4,
    // 有底色的块和下面的卡片右边对齐
    marginRight: spacing.xl - spacing.md,
  },
  repeatBadgeText: { fontSize: 14, textAlign: 'center', fontWeight: '600', color: ios.label, fontVariant: ['tabular-nums'] },
  copyPrompt: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    marginTop: spacing.xs,
    paddingTop: spacing.sm,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: ios.separator,
  },
  copyPromptLabel: { ...textStyle.subheadline, fontWeight: '600', color: ios.secondaryLabel },
  copyPromptChar: { fontSize: 38, lineHeight: 46, color: ios.label, ...hanzi },
  writeArea: { alignItems: 'center', gap: spacing.md },
  writeTools: { flexDirection: 'row', gap: spacing.sm },
  toolBtn: {
    minHeight: 36,
    paddingHorizontal: spacing.lg,
    borderRadius: 18,
    backgroundColor: ios.fill,
    alignItems: 'center',
    justifyContent: 'center',
  },
  toolBtnPrimary: { backgroundColor: ios.tintBg },
  toolText: { fontSize: 15, fontWeight: '600', color: ios.label },
  toolTextPrimary: { color: ios.tint },
  // 还没落笔时点不动，字变灰（同顶栏按钮的禁用色）
  toolTextDisabled: { color: ios.tertiaryLabel },
  fillInput: {
    minHeight: 64,
    minWidth: 200,
    maxWidth: '100%',
    paddingHorizontal: spacing.md,
    borderRadius: 16,
    borderWidth: 2,
    borderColor: ios.separator,
    backgroundColor: ios.surface,
    textAlign: 'center',
    fontSize: fontSize['3xl'],
    fontWeight: '600',
    color: ios.label,
  },
  fillInputFocused: { borderColor: ios.tint },
  fillPlaceholder: { ...StyleSheet.absoluteFill, alignItems: 'center', justifyContent: 'center', pointerEvents: 'none' },
  fillPlaceholderText: { ...textStyle.body, color: ios.secondaryLabel },
  feedback: { backgroundColor: ios.surface, borderRadius: 20, padding: spacing.xl, gap: spacing.sm },
  feedbackHead: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  feedbackTitle: { fontSize: 22, fontWeight: '700', color: ios.label, flexShrink: 1 },
  streak: { marginLeft: 'auto', flexDirection: 'row', alignItems: 'center', gap: 4 },
  streakText: { fontSize: 14, fontWeight: '600', color: ios.secondaryLabel, fontVariant: ['tabular-nums'] },
  flex: { flex: 1 },
  feedbackHint: { ...textStyle.subheadline, color: ios.secondaryLabel },
  answerLine: { flexDirection: 'row', alignItems: 'flex-start', gap: spacing.sm },
  answerText: { flex: 1, gap: 4 },
  answerPinyin: { ...textStyle.subheadline, color: pinyinColor },
  feedbackWordInfo: { ...textStyle.callout, color: ios.label },
  feedbackWordLabel: { color: ios.label, fontWeight: '600' },
  feedbackPinyin: { color: pinyinColor },
  feedbackWordDef: { color: ios.secondaryLabel },
  compareRow: { flexDirection: 'row', alignItems: 'flex-start', gap: spacing.lg, marginTop: spacing.sm },
  compareItem: { alignItems: 'center', gap: spacing.xs },
  // 行高同旁边的 Replay 按钮，两行字对齐
  compareLabel: { ...textStyle.subheadline, lineHeight: 36, fontWeight: '500', color: ios.secondaryLabel },
  typedThumb: {
    width: 88,
    height: 88,
    borderRadius: 12,
    borderWidth: 2,
    backgroundColor: ios.surface,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 6,
  },
  typedThumbText: { fontSize: 56, lineHeight: 68, color: ios.label, ...hanzi },
  footer: { paddingHorizontal: spacing.xl, paddingVertical: spacing.sm },
  footerStack: { gap: spacing.sm },
  saveError: { marginBottom: spacing.md, paddingHorizontal: spacing.xs },
  summaryContent: { paddingHorizontal: spacing.xl, paddingTop: spacing.xl, paddingBottom: spacing.xl, gap: spacing.lg },
  summaryHero: {
    backgroundColor: ios.surface,
    borderRadius: 22,
    paddingVertical: spacing['2xl'],
    paddingHorizontal: spacing.xl,
    alignItems: 'center',
    gap: spacing.sm,
  },
  summaryHeroCompact: { paddingVertical: spacing.lg },
  summaryTitle: { ...textStyle.subheadline, fontWeight: '600', color: ios.secondaryLabel, marginTop: spacing.xs },
  summaryWord: { fontSize: 48, lineHeight: 58, color: ios.label, ...hanzi },
  summaryPinyinRow: { flexDirection: 'row', alignItems: 'center', minHeight: 36 },
  summaryAudio: { width: 44, alignItems: 'center' },
  summaryPinyin: { fontSize: 20, fontWeight: '500', color: pinyinColor },
  summaryDef: { ...textStyle.subheadline, color: ios.secondaryLabel, textAlign: 'center', marginTop: 2 },
  summaryList: { backgroundColor: ios.surface, borderRadius: 16, paddingLeft: spacing.lg },
  summaryRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.md,
    minHeight: 52,
    paddingVertical: 10,
    paddingRight: spacing.lg,
  },
  summaryRowDivider: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: ios.separator },
  summaryRowLabel: { ...textStyle.callout, color: ios.secondaryLabel, flexShrink: 1 },
  summaryNote: { ...textStyle.subheadline, color: ios.secondaryLabel, textAlign: 'center', paddingHorizontal: spacing.lg },
  summaryRowValue: { ...textStyle.callout, fontWeight: '600', color: ios.label, fontVariant: ['tabular-nums'], flexShrink: 1, textAlign: 'right' },
  summaryFooter: { paddingHorizontal: spacing.xl, paddingVertical: spacing.sm, gap: spacing.sm },
  wide: { alignSelf: 'stretch' },
  // 加载、出错：和有内容时同一个左右留白，卡片在顶栏下面
  pane: { paddingHorizontal: spacing.xl, paddingTop: spacing.lg },
});
