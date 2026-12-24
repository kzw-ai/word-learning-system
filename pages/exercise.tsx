import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { useRouter } from 'next/router';
import { useComprehensiveTracking } from '@/hooks/useTimeTracking';
import { fetchJson, fetchWordExercises } from '@/src/lib/apiClient';
import { authenticatedFetch, authenticatedGet } from '@/src/lib/authClient';
import type { ExerciseQuestionPayload } from '@/src/lib/types';
import { useLearningContext } from '@/src/context/LearningContext';
import { afterWordRoute, todayReviewKey, useFollowingAway, useLearningSession, useStudyingMark, reviewedToday } from '@/src/context/LearningSessionContext';
import { useWordData } from '@/hooks/useWordData';
import AudioPlayer from '@/components/AudioPlayer';
import { cleanCollocation } from '@/components/CollocationText';
import ZhText from '@/components/ZhText';
import { Key, KeyHint } from '@/components/app/KeyHint';
import { LoadError, Loading } from '@/components/app/LoadState';
import Screen from '@/components/app/Screen';
import NavBar, { NavButton, NavNote } from '@/components/app/NavBar';
import { PrimaryButton, SecondaryButton } from '@/components/app/PillButton';
import { DoneIcon, FlameIcon, NoticeLine, ResultIcon } from '@/components/app/icons';
import { Card } from '@/components/app/Section';
import NoWordNotice from '@/components/learning/NoWordNotice';
import Stem from '@/components/learning/Stem';
import { Senses } from '@/components/learning/WordBlocks';
import { useLeaveGuard } from '@/src/hooks/useLeaveGuard';
import { pinyinLine } from '@/src/lib/pinyinLine';
import { formatHiddenReviewTime, formatReviewTime } from '@/src/lib/reviewTime';
import { completeSentence, parseFillHint } from '@/src/lib/fillHint';
import { curly, definitionPlain } from '@/src/lib/definition';
import { gradeHandwriting, loadCharacterData, type Stroke } from '@/src/lib/handwriting';
import { activeNow } from '@/src/lib/activeClock';
import type { ExerciseData } from '@/utils/timeTracker';
import { useAnswerKeys } from '@/src/hooks/useAnswerKeys';
import { useClickSettle } from '@/src/hooks/useClickSettle';
import HandwritingPad, { HandwritingThumb } from '@/components/learning/HandwritingPad';
import StrokeOrderAnimation from '@/components/learning/StrokeOrderAnimation';

const isDesk = () => window.matchMedia('(min-width: 768px) and (min-height: 500px)').matches;
const hasMouse = () => window.matchMedia('(hover: hover) and (pointer: fine)').matches;

/** 填字题用手写还是打字：学习者选过就按选的（记在本机）。没选过时手机、平板默认手写（论文 3.2 节），电脑上用鼠标不好写，默认打字 */
const preferredFillMode = (): 'write' | 'type' => {
  try {
    const saved = localStorage.getItem('fill-input-mode');
    if (saved === 'type' || saved === 'write') return saved;
  } catch {
    /* 读不了就按设备 */
  }
  return isDesk() && hasMouse() ? 'type' : 'write';
};

const LEAVE_UNSAVED_PROMPT = 'Some of your answers haven’t been saved yet. Leave anyway? They may be lost.';
// 作答传不上之后多久内的新作答不逐题重试前面没存上的（见 lastRecordFailAtRef，同 App）
const RECORD_RETRY_GAP_MS = 15_000;
// 小结里的「下次复习」最多等多久：查得慢就不显示这一行，不让 Continue 一直转圈
const NEXT_REVIEW_WAIT_MS = 3000;

/** 一次作答的编号：重传沿用同一个，服务器据此认出重复，不多记一条 */
const newAttemptId = (): string =>
  typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;

type ExerciseType = ExerciseQuestionPayload['type'];
type ExerciseQuestion = ExerciseQuestionPayload;

const HAS_HANZI = /[\u3400-\u9fff]/;
/** 拉丁字母，带声调的也算（sheng、shēng） */
const HAS_LATIN = /[a-z\u00c0-\u024f]/i;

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

/** 这一轮里的一道题。originIndex：在原来那几道题里排第几（从 0 起），最后再考的那次沿用，进度条按它找到自己那一段 */
type RoundQuestion = ExerciseQuestion & { originIndex: number };

/** 做完一个词的小结。owner：哪个人、哪个词的 */
interface WordSummary {
  owner: string;
  firstTry: number;
  total: number;
  /** 这个词刚排好的下次复习时间；没查到时不显示 */
  nextReviewAt: string | null;
  /** 本级学过几个词、一共几个（算上这个词）；没查到时不显示 */
  level: { hskLevel: number; studied: number; words: number } | null;
  /** 复习时：今天还剩几个到期的词；没查到、不在复习时为 null */
  dueLeft: number | null;
}

/** 手写判错时说清楚差在哪（同 App）：笔画没写全、多写了，还是形状不对 */
const describeHandwriting = ({ matched, expected, extra }: { matched: number; expected: number; extra: number }): string | null => {
  if (matched < expected) return extra > 0 ? 'Check the stroke count and shape.' : `Matched ${matched} of ${expected} strokes.`;
  return extra > 0 ? 'Looks like there are extra strokes.' : null;
};

/** 答题工具按钮（撤销、清空、换输入方式）：灰底小胶囊，换输入方式的用浅蓝 */
const ToolButton = ({ tint = false, className = '', ...props }: React.ButtonHTMLAttributes<HTMLButtonElement> & { tint?: boolean }) => (
  <button
    type="button"
    {...props}
    className={`h-9 desk:h-10 px-4 rounded-full text-[15px] desk:text-base font-semibold whitespace-nowrap transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-ios-tint ${tint
      ? 'bg-ios-tint-bg text-ios-tint hover:text-ios-tint-pressed disabled:opacity-50' : 'bg-ios-fill text-ios-label hover:bg-ios-separator disabled:text-ios-tertiary disabled:hover:bg-ios-fill'} ${className}`}
  />
);

/** 反馈卡里的整句（整条搭配）：右边是发音，句子折成两行时和第一行对齐，右边缘和学习页的列表一样（按钮四周有 8px 的点按范围） */
const AnswerLine = ({ text, audio, label, onPlay, pinyin, translation }: {
  text: string;
  audio?: string;
  label: string;
  onPlay: () => void;
  pinyin?: string;
  translation?: string | null;
}) => (
  <div className="flex items-start gap-2">
    <div className="flex-1 min-w-0 flex flex-col gap-1">
      <p className="text-balance" lang="zh-CN"><ZhText text={text} /></p>
      {pinyin && <p className="text-[15px] desk:text-[17px] text-tidy text-ios-pinyin">{pinyin}</p>}
      {translation && <p className="text-[15px] desk:text-[17px] text-tidy text-ios-secondary">{curly(translation)}</p>}
    </div>
    <span className="-my-[7px] -mr-2 inline-flex">
      <AudioPlayer text={text} audioUrl={audio} language="zh-CN" label={label} onPlay={onPlay} />
    </span>
  </div>
);

/** 做完一个词的小结（同 App）：词、几道一次答对、下次复习时间、本级学了几个词，往下学下一个词（复习时接着复习） */
const PracticeSummary = ({ summary, word, pinyin, definition, audio, audioRef, primaryRef, reviewing, hiddenToday, exitLabel, onExit, onNextWord, onProgress, onContinueReview, onHome }: {
  summary: WordSummary;
  word: string;
  pinyin?: string;
  definition: string;
  audio: React.ReactNode;
  audioRef: React.RefObject<HTMLDivElement>;
  primaryRef: React.RefObject<HTMLButtonElement>;
  reviewing: boolean;
  /** 记成今天复习过了：今天的复习列表里不再有它 */
  hiddenToday: boolean;
  exitLabel: string;
  onExit: () => void;
  onNextWord: () => void;
  onProgress: () => void;
  onContinueReview: () => void;
  onHome: () => void;
}) => {
  // 换成小结以后 Continue 按钮没了：焦点交给小结，读屏器接着读这里；电脑上滚回顶部
  const heroRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    heroRef.current?.focus({ preventScroll: true });
    if (isDesk()) window.scrollTo(0, 0);
  }, []);
  // 全部一次答对才给成就徽章；有错的（已经补练过）是普通的绿勾。一边发徽章一边写「0 / 2 (0%)」，两样都不可信
  const perfect = summary.total > 0 && summary.firstTry === summary.total;
  // 复习时答错的词又排在今天，但今天的复习列表不再出现复习过的词：下一次见到它是明天。
  // 收尾拖过了午夜、没记成今天复习过的照实写（今天的列表里还有它）
  const nextReview = !summary.nextReviewAt ? null
    : hiddenToday ? formatHiddenReviewTime(summary.nextReviewAt) : formatReviewTime(summary.nextReviewAt);
  // 这是最后一个到期的：按钮不能还写「接着复习」，点下去是「今天都复习完了」
  const lastReview = reviewing && summary.dueLeft === 0;
  // 小结换上来的主按钮和刚点的 Continue 在同一个位置
  const settle = useClickSettle(true);
  const rows = [
    // 一道都没一次答对的不写「0 of 3」：错过的后面都重新练过了，这时最要紧的是下次什么时候再来
    summary.firstTry > 0
      ? ['Right on the first try', `${summary.firstTry} of ${summary.total}`]
      : ['Practiced', `${summary.total} ${summary.total === 1 ? 'question' : 'questions'}`],
    // 单独一行显示：句子里用的「on Dec 24」「tomorrow」去掉 on、改成大写开头
    ...(nextReview ? [['Next review', nextReview.replace(/^on /, '').replace(/^./, c => c.toUpperCase())]] : []),
    ...(reviewing && summary.dueLeft ? [['Still due today', `${summary.dueLeft} ${summary.dueLeft === 1 ? 'word' : 'words'}`]] : []),
    ...(summary.level && !reviewing ? [[`HSK ${summary.level.hskLevel} words studied`, `${summary.level.studied} of ${summary.level.words}`]] : [])
  ];

  return (
    <Screen
      nav={<NavBar title="Practice" left={<NavButton direction="back" onClick={onExit} aria-label={exitLabel}>{reviewing ? 'Review' : 'Home'}</NavButton>} />}
      footer={
        <>
          <div className="flex flex-col landscape:flex-row-reverse gap-2 landscape:gap-3">
            <PrimaryButton ref={primaryRef} {...settle(reviewing ? onContinueReview : onNextWord)}>{lastReview ? 'Finish' : reviewing ? 'Continue reviewing' : 'Next word'}</PrimaryButton>
            <SecondaryButton {...settle(reviewing ? onHome : onProgress)}>{reviewing ? 'Back to home' : 'See my progress'}</SecondaryButton>
          </div>
          <KeyHint><Key>Enter</Key> {lastReview ? 'to finish' : reviewing ? 'to continue' : 'for the next word'}, <Key>Space</Key> to listen</KeyHint>
        </>
      }
    >
      <main className="flex flex-col gap-4 short:gap-3" data-summary="">
        <div
          ref={heroRef}
          tabIndex={-1}
          className="bg-ios-surface rounded-[22px] desk:rounded-3xl px-5 py-6 short:py-4 desk:py-9 laptop:py-6 flex flex-col items-center gap-2 text-center outline-none animate-in fade-in zoom-in-95 duration-300 motion-reduce:animate-none"
        >
          {/* 横过来的手机上图标和标题并成一行，下面的正确率才露得出来 */}
          <div className="flex flex-col short:landscape:flex-row desk:!flex-col items-center gap-2">
            {perfect ? <DoneIcon size={44} /> : <ResultIcon correct className="w-10 h-10" />}
            <h2 className="text-[15px] desk:text-[17px] font-semibold text-ios-secondary">{reviewing ? 'Review done' : 'First round done'}</h2>
          </div>
          <p className="font-hanzi text-5xl desk:text-[64px] leading-tight text-ios-label" lang="zh-CN">{word}</p>
          {/* 喇叭挂在拼音右边、不占位：拼音和上面的字在同一条中线上 */}
          <div className="relative flex items-center min-h-9" ref={audioRef}>
            {pinyin && <span className="text-xl desk:text-2xl font-medium text-ios-pinyin">{pinyin}</span>}
            <span className={pinyin ? 'absolute left-full ml-2 inline-flex' : 'inline-flex'}>{audio}</span>
          </div>
          {definition && <p className="text-[15px] desk:text-[17px] leading-snug text-ios-secondary text-balance line-clamp-2">{definition}</p>}
        </div>
        <Card>
          <dl className="pl-4 desk:pl-5 text-base desk:text-lg">
            {rows.map(([label, value]) => (
              <div key={label} className="min-h-[52px] desk:min-h-[60px] laptop:min-h-[52px] py-2 pr-4 desk:pr-5 flex items-center justify-between gap-3 border-t border-ios-separator first:border-t-0">
                <dt className="shrink-0 text-ios-secondary">{label}</dt>
                <dd className="text-right text-balance font-semibold tabular-nums text-ios-label">{value}</dd>
              </div>
            ))}
          </dl>
        </Card>
      </main>
    </Screen>
  );
};

const Exercise = () => {
  const router = useRouter();
  const isReviewMode = router.query.mode === 'review';
  const isTestMode = router.query.mode === 'test';
  const { userId } = useLearningContext();
  const { session: learningSession, hydrated: sessionHydrated, restored: sessionRestored, serverStateLoaded, updateSession: updateLearningSession } = useLearningSession();
  // 学习位置恢复完还是空的：没有要学的词，不取题、不建会话，提示回首页选词（见 NoWordNotice）
  const noWord = sessionHydrated && sessionRestored && !learningSession.wordId;
  const [exerciseQuestions, setExerciseQuestions] = useState<RoundQuestion[]>([]);
  const [currentQuestion, setCurrentQuestion] = useState<RoundQuestion | null>(null);
  // 填字题括号里的拼音提示，单独说明（见 src/lib/fillHint.ts）
  const fillHint = currentQuestion?.type === 'fill_word' ? parseFillHint(currentQuestion.question) : null;
  const [selectedOption, setSelectedOption] = useState('');
  const [fillInAnswer, setFillInAnswer] = useState(''); // 填空题答案
  const [fillMode, setFillMode] = useState<'write' | 'type'>('write');
  const [handStrokes, setHandStrokes] = useState<Stroke[]>([]);
  useEffect(() => setFillMode(preferredFillMode()), []);
  // 填字题一出来就预先取答案字的笔画数据，点 Check 时不用等
  useEffect(() => {
    if (currentQuestion?.type === 'fill_word') loadCharacterData(currentQuestion.correctAnswer).catch(() => undefined);
  }, [currentQuestion]);
  // 取不到答案字的笔画数据、没法判手写：这一页先改用打字并说明原因（不改记在本机的选择，下次照旧手写）
  const [writeUnavailable, setWriteUnavailable] = useState(false);
  // 打字作答时没切中文输入法、按了回车（「sheng」）：还没打出字来，不算一次作答，说一声
  const [needHanzi, setNeedHanzi] = useState(false);
  useEffect(() => setNeedHanzi(false), [fillInAnswer, fillMode, currentQuestion]);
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
  // 答完以后反馈卡在小屏上可能排到屏幕外：只滚到刚好露出它，放得下就不滚，免得把上面的题干推出屏幕
  const feedbackRef = useRef<HTMLDivElement>(null);
  // 反馈卡里对照用的两个小方格：高屏的电脑上大一号（分界和 Tailwind 的 desk、laptop 断点一致）
  const [compareSize, setCompareSize] = useState(88);
  useEffect(() => {
    const update = () => setCompareSize(isDesk() && window.innerHeight > 820 ? 112 : 88);
    update();
    window.addEventListener('resize', update);
    return () => window.removeEventListener('resize', update);
  }, []);
  useEffect(() => {
    if (!showFeedback) return;
    feedbackRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    // 刚点的选项答完就禁用了，焦点留在禁用的按钮上时有的浏览器收不到按键（回车继续、空格听发音都没反应）：交给反馈卡
    feedbackRef.current?.focus({ preventScroll: true });
  }, [showFeedback]);
  const [questionIndex, setQuestionIndex] = useState(0);
  // 换到下一题：收起这条说明，回到本机记住的方式（下一个字的笔画数据可能取得到）。
  // 看题号不只看题目：最后再考的填字题用的是同一个题目对象
  useEffect(() => {
    if (!writeUnavailable) return;
    setWriteUnavailable(false);
    setFillMode(preferredFillMode());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentQuestion, questionIndex]);
  // 答错再练：选择题第一次选错先不揭晓，划掉选错的项再选一次（eliminated）；填字题揭晓后可以照着再写一遍
  // （copyMode）；第一次就答错的题在这一轮最后再考一次（repeatQueue，选项换顺序）。
  // 同一道题每交一次都记一条作答（attemptCount），复习日程只看第一次（后端 session_first_answers）
  const [baseCount, setBaseCount] = useState(0);
  const [eliminated, setEliminated] = useState<string[]>([]);
  // 第一次选错的提示在选项下面，小屏上会被底部按钮挡住半行：滚到刚好露出它
  const tryAgainRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (eliminated.length === 0 || showFeedback) return;
    tryAgainRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    // 刚点的那一项划掉后就禁用了，焦点留在上面时有的浏览器收不到按键（同下面的反馈卡）
    tryAgainRef.current?.focus({ preventScroll: true });
  }, [eliminated, showFeedback]);
  const [copyMode, setCopyMode] = useState(false);
  const attemptsRef = useRef<Record<string, number>>({});
  // 进度条每一段的结果（按 originIndex 存）：按第一次作答定对错，最后再考答对了改成对
  const [results, setResults] = useState<(boolean | undefined)[]>([]);
  // 每道题第一次作答的对错（按 originIndex 存），小结算首次正确率用：results 会被最后再考的结果改掉，不能用它
  const firstTryRef = useRef<(boolean | undefined)[]>([]);
  // 连着几道第一次就答对
  const [streak, setStreak] = useState(0);
  const [handwritingHint, setHandwritingHint] = useState<string | null>(null);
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
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  ownerRef.current = { userId, wordId };
  const summary = summaryState && summaryState.owner === ownerKey({ userId, wordId }) ? summaryState : null;

  // Need the full word data to render the detailed feedback (character breakdown, pinyin, etc)
  const { word } = useWordData({ initialWordId: wordId || null });
  // 例句题答完显示这道题的那一句（答案填回题干），在这个词的例句里找到同一句就带上拼音和翻译
  const answeredSentence = (() => {
    if (currentQuestion?.type !== 'choose_word') return null;
    const sentence = completeSentence(currentQuestion.question, currentQuestion.correctAnswer);
    const plain = (text: string) => text.replace(/\s+/g, '');
    return word?.examples?.find(example => plain(example.sentence) === plain(sentence))
      ?? { sentence, pinyin: '', translation: '', audio: '' };
  })();
  // 题目显示出来了：登记「正在学」：服务器位置重试才到、又是另一个词时，
  // 不能把做到一半的练习换掉。切到后台久了也还算的：停在小结、正在收尾、有作答没存上、这道题已经填了答案还没判（换词都会丢掉）
  // 正被带去别处（见 useFollowingAway）：CHECK 先不能点
  const followingAway = useFollowingAway(learningSession.wordId, 'exercise');
  const followingAwayRef = useRef(followingAway);
  followingAwayRef.current = followingAway;
  useStudyingMark(questionsReady ? wordId : null, () =>
    Boolean(summary) || finishingRef.current || hasUnsavedAnswers()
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
      const data = await fetchWordExercises(targetWordId, { limit: 5, options: 4 });
      // 已经离开练习页：不能再把学习位置写回「练习」
      if (requestId !== loadRequestRef.current || !mountedRef.current) return;
      const normalizedQuestions: RoundQuestion[] = data.questions.map((question, originIndex) => ({ ...question, originIndex }));

      if (!normalizedQuestions.length) {
        throw new Error('No exercises came back for this word');
      }

      setWordId(data.wordId);
      // 接口按这个词的字拼出的词形为准；学习位置里记的可能是空的，或是别的词留下的
      const effectiveWordLabel = data.word ?? overrideLabel ?? '';
      setWordLabel(effectiveWordLabel);
      setWordDefinition(data.definition ?? '');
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
      setResults([]);
      setStreak(0);
      setHandwritingHint(null);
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
      // 只有一道题的词重新取题时，题号和题目都可能没变，切题的 effect 不一定跑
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
    // 上一题的反馈长、滚下去过的话，新题从头看。电脑上是整页滚动，手机上是中间那一块滚
    if (isDesk()) window.scrollTo(0, 0);
    else document.querySelector('[data-screen-scroll]')?.scrollTo(0, 0);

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
  // 正在重新取题时上一套题还在手上，但屏幕上没有：按键不能替它选答案
  const choosing = !loading && questionsReady && Boolean(currentQuestion) && currentQuestion?.type !== 'fill_word' && !showFeedback;
  useAnswerKeys({
    optionCount: choosing ? currentQuestion?.options.length ?? 0 : 0,
    onChoose: index => {
      const option = currentQuestion?.options[index];
      if (option && !eliminated.includes(option)) handleOptionChange(option);
    },
    primary: primaryButtonRef,
    audio: answerAudioRef
  });
  // 用鼠标的电脑上打字作答：题目一出来光标就在框里，不用先点一下。触屏设备不这么做，会突然弹出键盘
  const fillInputRef = useRef<HTMLInputElement>(null);
  const typing = currentQuestion?.type === 'fill_word' && fillMode === 'type' && !showFeedback;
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

  const handleSubmit = async () => {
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
    if (currentQuestion?.type === 'fill_word' && fillMode === 'type' && fillInAnswer.trim()
      && HAS_HANZI.test(currentQuestion.correctAnswer) && (!HAS_HANZI.test(fillInAnswer) || HAS_LATIN.test(fillInAnswer))) {
      setNeedHanzi(true);
      fillInputRef.current?.focus({ preventScroll: true });
      fillInputRef.current?.select();
      return;
    }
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
    if (attemptCount === 1) {
      lastAnswerDayRef.current = answerDay;
      firstTryRef.current[currentQuestion.originIndex] = correct;
    }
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
    const segment = currentQuestion.originIndex;
    if (canChooseAgain) {
      setEliminated([selectedOption]);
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
      setHandwritingHint(handwriting && !correct ? describeHandwriting(handwriting) : null);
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
      tzOffset: endTime.getTimezoneOffset(),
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
    flushSync(() => {
      setCopyMode(true);
      setShowFeedback(false);
      // 收尾没存上后又去再写一遍：再写的那次提交会先补传没存上的作答，旧提示留着会在传成功后仍说「没存上」。
      // 没存上的作答还在 failedRecordsRef 里，下次收尾还传不上会再提示
      setSaveError(null);
      setIsCorrect(false);
      setHandStrokes([]);
      setFillInAnswer('');
    });
    // 再打一遍：直接进框里，同 typeInstead（手写时没有输入框，这句不起作用）
    fillInputRef.current?.focus();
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

  /** 这个词刚排好的下次复习时间。查不到、等太久都算没有，不耽误看小结 */
  const fetchNextReview = async (owner: { userId: string; wordId: number }): Promise<string | null> => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), NEXT_REVIEW_WAIT_MS);
    try {
      const response = await authenticatedFetch(`/api/analytics/user/${owner.userId}/progress`, { cache: 'no-store', signal: controller.signal });
      const result = await response.json();
      if (!response.ok || !result?.success || !Array.isArray(result.data)) return null;
      const row = result.data.find((item: { wordId?: number; nextReview?: string | null }) => item.wordId === owner.wordId);
      return (row?.nextReview as string | null | undefined) ?? null;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  };

  /** 本级学了几个词（同首页的进度）。查不到、等太久就不显示 */
  const fetchLevelProgress = async (owner: { userId: string; wordId: number }): Promise<WordSummary['level']> => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), NEXT_REVIEW_WAIT_MS);
    try {
      const result = await fetchJson<{ success: boolean; data: { overallProgress: { hskLevel?: number; levels?: Record<string, { words: number; studied: number }> } } }>(
        `/api/analytics/user/${owner.userId}/dashboard`, { cache: 'no-store', signal: controller.signal });
      const { hskLevel, levels } = result.data.overallProgress;
      const progress = hskLevel ? levels?.[String(hskLevel)] : undefined;
      return hskLevel && progress && progress.studied > 0 ? { hskLevel, ...progress } : null;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  };

  /** 复习时：今天还有几个到期的词没复习（同复习列表：今天复习过的不算）。查不到、等太久为 null */
  const fetchDueLeft = async (owner: { userId: string; wordId: number }, reviewed: number[]): Promise<number | null> => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), NEXT_REVIEW_WAIT_MS);
    try {
      const result = await fetchJson<{ success: boolean; data: { word_id: number }[] }>(
        `/api/review/user/${owner.userId}/due?limit=200`, { cache: 'no-store', signal: controller.signal });
      return result.data.filter(item => !reviewed.includes(item.word_id)).length;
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
      fetchNextReview(owner),
      learningSession.reviewMode ? null : fetchLevelProgress(owner),
      learningSession.reviewMode ? fetchDueLeft(owner, reviewed) : null
    ]);
    if (!alive()) return false;
    setSummary({
      owner: ownerKey(owner),
      firstTry: firstTryRef.current.slice(0, baseCount).filter(Boolean).length,
      total: baseCount,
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

  const isFill = currentQuestion?.type === 'fill_word';
  const isWriting = isFill && fillMode === 'write';
  // 缺的总是正在学（或正在复习）的这个词里的一个字，题干上面不再解释一遍
  const instruction = (question: ExerciseQuestion) => ({
    definition: 'Which word means this?',
    collocation: 'Which word completes the phrase?',
    choose_word: 'Which word completes the sentence?',
    fill_word: `${isWriting ? 'Write' : 'Type'} the missing character.`
  })[question.type];

  if (noWord) return <NoWordNotice />;

  // 从今日复习进来的走会话里的 reviewMode（地址里不带 mode=review）
  // 左上角已经写着「‹ Review」，标题不再写一遍
  const title = isTestMode ? 'Test' : 'Practice';
  const back = <NavButton direction="back" onClick={handleExit} aria-label={exitLabel}>{reviewing ? 'Review' : 'Home'}</NavButton>;

  // 恢复还没完、这个身份还没开始取题（上一个身份的报错、题目还在）、或手上的题不是这个身份这个词的（身份或词刚变、
  // 新题还没回来的那一帧）：都先显示加载中，不让人答别的身份、别的词的题
  if (loading || !sessionRestored || questionsForRef.current !== userId || (exerciseQuestions.length > 0 && !questionsReady)) {
    return (
      <Screen
        wide
        nav={
          <>
            <NavBar title={title} left={back} />
            {/* 占住进度条的位置：题目出来时内容不往下跳 */}
            <div className="h-1.5 my-1 desk:mt-3 laptop:mt-1" aria-hidden="true" />
          </>
        }
      >
        <Loading>Loading the exercises…</Loading>
      </Screen>
    );
  }

  if (error || !currentQuestion) {
    return (
      <Screen nav={<NavBar title={title} left={back} />}>
        <LoadError title={error ?? 'Couldn’t load the exercises'} onRetry={handleRetry} />
      </Screen>
    );
  }

  const definitionText = definitionPlain(wordDefinition);

  if (summary) {
    return (
      <PracticeSummary
        summary={summary}
        word={wordLabel}
        pinyin={word?.pinyin}
        definition={definitionText}
        audio={<AudioPlayer text={wordLabel} audioUrl={word?.audio || undefined} language="zh-CN" label={word?.pinyin ? `Play ${word.pinyin}` : undefined} onPlay={() => trackAudioPlay(wordLabel, 'summary-audio')} />}
        audioRef={answerAudioRef}
        primaryRef={primaryButtonRef}
        reviewing={reviewing}
        hiddenToday={reviewing && reviewedToday(learningSession).includes(wordId)}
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

  const retried = (attemptsRef.current[currentQuestion.id] ?? 1) > 1;
  // 填字题答完给出的整句：正好是这个词的例句就用例句的录音，不是就用浏览器朗读
  const filledSentence = fillHint ? completeSentence(fillHint.stem, currentQuestion.correctAnswer) : '';
  const filledExample = filledSentence
    ? word?.examples?.find(example => example.sentence.replace(/\s+/g, '') === filledSentence.replace(/\s+/g, '')) : undefined;
  // 填字题答错：先照着再写一遍，也可以直接往下
  const copyFirst = isFill && showFeedback && !isCorrect;
  // 回车点哪个：平时先再写一遍。已经收尾只是没跳成（不能再写）时是 Continue；收尾没存上时只有「Try again」一个按钮
  const enterContinues = !copyFirst || roundFinished;
  // 搭配题答完填好的整条搭配：词条里有录音就用录音
  const filledPhrase = currentQuestion.type === 'collocation' ? completeSentence(currentQuestion.question, currentQuestion.correctAnswer) : '';
  const phraseAudio = word?.collocations?.find(item => cleanCollocation(item.collocation).replace(/\s+/g, '') === filledPhrase.replace(/\s+/g, ''))?.audio;
  const canHear = isFill ? Boolean(filledSentence) : /[\u4e00-\u9fa5]/.test(currentQuestion.correctAnswer);

  return (
    <Screen
      wide
      nav={
        <>
          <NavBar
            title={title}
            left={back}
            right={isRepeat ? (
              // 一轮最后再考的题：不接着原来的题号往上数，单独标出来
              <span
                className="mr-2 desk:mr-0 px-2.5 py-1 rounded-full bg-ios-fill text-sm desk:text-base font-semibold text-ios-label tabular-nums whitespace-nowrap"
                aria-label={`Once more: ${questionIndex - baseCount + 1} of ${exerciseQuestions.length - baseCount}`}
              >
                Once more · {questionIndex - baseCount + 1}/{exerciseQuestions.length - baseCount}
              </span>
            ) : (
              <NavNote label={`Question ${questionIndex + 1} of ${baseCount}`}>{questionIndex + 1} of {baseCount}</NavNote>
            )}
          />
          {/* 一题一段：答对绿、答错琥珀，正在做的那段是黑的；最后再考时那一段加粗，答对了变绿 */}
          <div className="flex items-center gap-1 desk:gap-1.5 h-1.5 px-5 my-1 desk:mt-3 laptop:mt-1" aria-hidden="true" data-round-progress="">
            {Array.from({ length: baseCount }, (_, i) => {
              const active = i === currentQuestion.originIndex;
              const color = results[i] === true ? 'bg-ios-green-bar' : results[i] === false ? 'bg-ios-amber-bar' : active ? 'bg-ios-label' : 'bg-[#d1d1d6]';
              return <span key={i} className={`flex-1 rounded-full transition-colors ${isRepeat && active && results[i] === false ? 'h-[5px] desk:h-1.5' : 'h-[3px] desk:h-1'} ${color}`} />;
            })}
          </div>
        </>
      }
      footer={
        <>
          {/* 收尾没存上：提示下面只留一个「Try again」，不让人在「再写一次」和 Continue 之间猜该点哪个 */}
          {saveError && <NoticeLine key={saveFailures} role="alert" data-save-error="" className="mb-3 px-1">{saveError}</NoticeLine>}
          {!showFeedback ? (
            <PrimaryButton
              ref={primaryButtonRef}
              onClick={handleSubmit}
              loading={grading}
              disabled={followingAway || (isFill ? (isWriting ? handStrokes.length === 0 : !fillInAnswer.trim()) : !selectedOption)}
            >
              Check
            </PrimaryButton>
          ) : saveError ? (
            <PrimaryButton ref={primaryButtonRef} {...settle(handleContinue)} loading={finishing} data-feedback-continue="">Try again</PrimaryButton>
          ) : copyFirst ? (
            // 竖屏上下排；横过来的手机、电脑上并排，少占高度，主按钮在右
            <div className="flex flex-col landscape:flex-row-reverse gap-2 landscape:gap-3">
              <PrimaryButton ref={enterContinues ? undefined : primaryButtonRef} {...settle(handleCopyAgain)} disabled={finishing || roundFinished} data-copy-again="">
                {isWriting ? 'Write it again' : 'Type it again'}
              </PrimaryButton>
              <SecondaryButton ref={enterContinues ? primaryButtonRef : undefined} {...settle(handleContinue)} loading={finishing} data-feedback-continue="">Continue</SecondaryButton>
            </div>
          ) : (
            <PrimaryButton ref={primaryButtonRef} {...settle(handleContinue)} loading={finishing} data-feedback-continue="">Continue</PrimaryButton>
          )}
          {showFeedback ? (
            <KeyHint>
              <Key>Enter</Key> to {saveError || !enterContinues ? 'try again' : 'continue'}{canHear && <>, <Key>Space</Key> to listen</>}
            </KeyHint>
          ) : (choosing || isFill) && (
            <KeyHint>
              {choosing && (
                <>
                  <Key>A</Key> to <Key>{String.fromCharCode(64 + currentQuestion.options.length)}</Key> or{' '}
                  <Key>1</Key> to <Key>{currentQuestion.options.length}</Key> to choose,{' '}
                </>
              )}
              <Key>Enter</Key> to check
            </KeyHint>
          )}
        </>
      }
    >
      {/* 横过来的手机上手写：左边题目、右边手写格，竖着排的话格子被底栏切掉、写不下一个字 */}
      <main className={`flex flex-col gap-4 short:gap-3 laptop:gap-3 ${isWriting && !showFeedback ? 'flat:grid flat:grid-cols-[1fr_auto] flat:items-start' : ''}`}>
        {/* 题目卡：上面一行小字是题型说明，题干放大，拼音提示跟在题干下面 */}
        <div className="bg-ios-surface rounded-[20px] p-5 short:px-4 short:py-3 desk:p-6 laptop:px-6 laptop:py-4 flex flex-col gap-2 short:gap-1 desk:gap-2.5 laptop:gap-1.5">
          <h2 className="text-[15px] desk:text-[17px] font-medium leading-snug text-tidy text-ios-secondary">{instruction(currentQuestion)}</h2>
          {/* 释义题的题干是英文释义，学习者自己读；不给朗读 */}
          {/* 答完把答案填回空位（绿色），看到的是完整的句子。填字题、搭配题的发音就在这里：下面的反馈卡里不再把同一句印一遍 */}
          <div className="flex items-start gap-2">
            <p
              className="flex-1 min-w-0 text-[22px] desk:text-[28px] laptop:text-2xl font-semibold leading-[1.45] text-ios-label text-balance"
              lang={currentQuestion.type === 'definition' ? 'en' : 'zh-CN'}
              data-stem=""
            >
              {currentQuestion.type === 'definition'
                ? <Senses definition={currentQuestion.question} />
                : <Stem text={fillHint ? fillHint.stem : currentQuestion.question} answer={showFeedback ? currentQuestion.correctAnswer : null} word={wordLabel} oneChar={isFill} />}
            </p>
            {/* 答题前就占住喇叭的位置：答完句子不重新折行，字不挪地方 */}
            {(filledSentence || filledPhrase) && (showFeedback ? (
              // 填字题的空格键放整句；搭配题放的是选项里那个词，这里的喇叭放整条搭配
              <span ref={isFill ? answerAudioRef : undefined} className="-mr-2 inline-flex">
                {isFill
                  ? <AudioPlayer text={filledSentence} audioUrl={filledExample?.audio} language="zh-CN" label="Play the sentence" onPlay={() => playAudio('answer-sentence')} />
                  : <AudioPlayer text={filledPhrase} audioUrl={phraseAudio} language="zh-CN" label="Play the phrase" onPlay={() => playAudio('answer-phrase')} />}
              </span>
            ) : <span className="-mr-2 w-9 h-9 shrink-0" aria-hidden="true" />)}
          </div>
          {/* 填字题答完给整句的英文：答题前不给，不然不用想就知道缺哪个字 */}
          {showFeedback && filledExample?.translation && (
            <p className="text-[15px] desk:text-[17px] leading-snug text-tidy text-ios-secondary" data-sentence-meaning="">{curly(filledExample.translation)}</p>
          )}
          {/* 搭配的英文意思：「知道 ( )」后面几乎什么词都能接上，按意思选才只有一个答案 */}
          {currentQuestion.type === 'collocation' && currentQuestion.gloss && (
            <p className="text-[15px] desk:text-[17px] text-ios-secondary" lang="en">{curly(currentQuestion.gloss)}</p>
          )}
          {/* 括号里的字母是答案那个字的拼音提示（还能填别的字时才给），单独说明，学习者才看得懂。答完就用不着了 */}
          {fillHint?.hint && !showFeedback && (
            <p className="text-[15px] desk:text-[17px] text-ios-secondary">
              Hint: the pinyin {fillHint.initialOnly ? 'starts with' : 'is'}{' '}
              <span className="font-bold text-ios-label">“{fillHint.hint}”</span>
            </p>
          )}
          {/* 照着再写：答案字放在这里对照（反馈卡已收起） */}
          {copyMode && isFill && !showFeedback && (
            <p className="mt-1 pt-2 border-t border-ios-separator flex items-center gap-3 text-[15px] desk:text-[17px] font-semibold text-ios-secondary">
              {isWriting ? 'Copy this character:' : 'Type this character:'}
              <span className="font-hanzi font-normal text-[38px] desk:text-5xl leading-tight text-ios-label" lang="zh-CN">{currentQuestion.correctAnswer}</span>
            </p>
          )}
        </div>

        {/* 作答区。填字题答完以后收起：写的（打的）字缩小放进反馈卡，和标准写法并排 */}
        {isFill ? !showFeedback && (
          isWriting ? (
            <div className="flex flex-col flat:flex-row items-center gap-3">
              <HandwritingPad strokes={handStrokes} onChange={setHandStrokes} disabled={grading} />
              <div className="flex flat:flex-col gap-2">
                <ToolButton disabled={grading || handStrokes.length === 0} onClick={() => setHandStrokes(handStrokes.slice(0, -1))}>Undo</ToolButton>
                <ToolButton disabled={grading || handStrokes.length === 0} onClick={() => setHandStrokes([])}>Clear</ToolButton>
                <ToolButton tint disabled={grading} onClick={typeInstead}>Type instead</ToolButton>
              </div>
            </div>
          ) : (
            <div className="flex flex-col items-center gap-3 desk:gap-4 desk:py-2">
              {/* 打字作答：可用系统输入法（拼音或手写输入） */}
              <div className="relative">
                <input
                  ref={fillInputRef}
                  type="text"
                  value={fillInAnswer}
                  onChange={(e) => setFillInAnswer(e.target.value)}
                  onKeyDown={(e) => {
                    // 拼音输入法用回车确认候选词时不算提交（Safari 上这次回车 isComposing 为真，或 keyCode 是 229）
                    if (e.nativeEvent.isComposing || e.keyCode === 229 || e.repeat || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
                    if (e.key === 'Enter' && fillInAnswer.trim() && !grading) handleSubmit();
                  }}
                  disabled={grading}
                  autoComplete="off"
                  enterKeyHint="go"
                  aria-label="Type the missing character"
                  data-fill-input
                  className="peer w-[200px] desk:w-[260px] h-16 desk:h-20 px-3 text-center text-3xl desk:text-4xl font-semibold rounded-2xl border-2 border-ios-separator bg-ios-surface text-ios-label outline-none transition-colors focus:border-ios-tint"
                />
                {/* 不用 placeholder：它按输入文字的大字号对齐，小字会偏低。光标进了框就收起：居中的光标会压在这行字上 */}
                {!fillInAnswer && <span className="absolute inset-0 flex peer-focus:hidden items-center justify-center pointer-events-none text-[17px] text-ios-secondary" aria-hidden="true">Type here</span>}
              </div>
              {needHanzi && <NoticeLine role="alert" data-need-hanzi="" className="narrow:max-w-[200px]">Type a Chinese character, not pinyin.</NoticeLine>}
              {writeUnavailable && (
                <NoticeLine role="alert">Couldn’t check handwriting right now. Type the character instead.</NoticeLine>
              )}
              <div className="flex items-center gap-3">
                {/* 电脑上没装中文输入法的人打不出来，说清楚这里可以改用鼠标写 */}
                <span className="hidden desk:inline text-base text-ios-secondary">No Chinese keyboard?</span>
                <ToolButton tint onClick={() => chooseFillMode('write')}>Write instead</ToolButton>
              </div>
            </div>
          )
        ) : (
          <div className="flex flex-col gap-3 short:gap-2 laptop:gap-2">
            {currentQuestion.options.map((option, index) => {
              const letter = String.fromCharCode(65 + index);
              const isSelected = selectedOption === option;
              // 第一次选错的那项：红底、字调浅，不能再选。不加删除线：横线划在汉字上像多了一笔
              const isEliminated = !showFeedback && eliminated.includes(option);
              const showCorrect = showFeedback && option === currentQuestion.correctAnswer;
              const showWrong = showFeedback && isSelected && !showCorrect;
              // 答完以后四个选项都留着，没选的把字调浅
              const faded = showFeedback && !showCorrect && !showWrong;
              const isHanziOption = /[\u4e00-\u9fa5]/.test(option);
              const background = showCorrect ? 'bg-ios-green-bg border-transparent'
                : showWrong || isEliminated ? 'bg-ios-red-bg border-transparent'
                  : isSelected ? 'bg-ios-tint-bg border-ios-tint'
                    : `bg-ios-surface border-transparent ${showFeedback ? '' : 'hover:border-ios-tertiary active:bg-ios-fill'}`;
              const badge = showCorrect ? 'bg-white text-ios-green'
                : showWrong || isEliminated ? 'bg-white text-ios-red'
                  : isSelected ? 'bg-ios-tint text-white'
                    // 揭晓以后，第一次选错的那项字母还是红的：看得出自己先选过它
                    : eliminated.includes(option) ? 'bg-ios-red-bg text-ios-red'
                    : `bg-ios-fill ${faded ? 'text-ios-tertiary' : 'text-ios-secondary'}`;
              // 答完才给发音（正确答案和自己选的那项）：答题前能听，释义题就能凭读音选、绕过认字，
              // 第一次作答的正确率偏高，复习次数跟着变少。先凭字形作答，答完再把音和形连起来
              const withAudio = isHanziOption && (showCorrect || showWrong);

              return (
                <div key={index} className="relative">
                  <button
                    type="button"
                    disabled={showFeedback || isEliminated}
                    onClick={() => handleOptionChange(option)}
                    aria-pressed={isSelected}
                    className={`w-full min-h-[60px] short:min-h-[52px] desk:min-h-[66px] laptop:min-h-[54px] pl-4 pr-4 py-2.5 short:py-1.5 laptop:py-1.5 rounded-2xl border-2 flex items-center gap-3 desk:gap-4 text-left transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-ios-tint focus-visible:ring-offset-2 focus-visible:ring-offset-ios-bg ${background}`}
                  >
                    <span className={`w-[30px] h-[30px] desk:w-8 desk:h-8 shrink-0 rounded-full inline-flex items-center justify-center text-[15px] desk:text-base font-bold ${badge}`} aria-hidden="true">{letter}</span>
                    {/* 选项的中文要用中文语音读，所以不用 aria-label（它整条按英文读） */}
                    <span className="sr-only">{letter}.</span>
                    <span
                      className={`flex-1 min-w-0 break-words text-xl desk:text-[22px] font-medium leading-snug ${isEliminated ? 'text-ios-secondary' : faded ? 'text-ios-tertiary' : 'text-ios-label'}`}
                      lang={isHanziOption ? 'zh-CN' : undefined}
                    >
                      {option}
                    </span>
                    {(showCorrect || showWrong || isEliminated) && (
                      <span className="sr-only">{showCorrect ? '(correct answer)' : showWrong ? '(your answer)' : '(not this one)'}</span>
                    )}
                    {/* 喇叭（下面）的位置：在对错图标左边。图标始终在最右，从第一次选错到揭晓不挪地方（同 App） */}
                    {withAudio && <span className="w-9 shrink-0" aria-hidden="true" />}
                    {(showCorrect || showWrong || isEliminated) && <ResultIcon correct={showCorrect} />}
                  </button>
                  {/* 与选项按钮并列而非嵌套：<button> 里不能再放 <button> */}
                  {withAudio && (
                    <div ref={showCorrect ? answerAudioRef : undefined} className="absolute right-[46px] desk:right-[50px] top-1/2 -translate-y-1/2">
                      <AudioPlayer
                        text={option.replace(/（[^）]*）/g, '')}
                        audioUrl={currentQuestion.optionAudio?.[option]}
                        language="zh-CN"
                        label={showCorrect ? 'Play the correct answer' : 'Play your answer'}
                        onPlay={() => playAudio(`option-${index}`)}
                      />
                    </div>
                  )}
                </div>
              );
            })}
            {eliminated.length > 0 && !showFeedback && (
              <div ref={tryAgainRef} tabIndex={-1} className="outline-none scroll-mb-3 desk:scroll-mb-16">
                <NoticeLine role="status" className="px-1">Not quite. Try another one.</NoticeLine>
              </div>
            )}
          </div>
        )}

        {showFeedback && (
          <div
            ref={feedbackRef}
            tabIndex={-1}
            data-feedback={isCorrect ? 'correct' : 'wrong'}
            className="bg-ios-surface rounded-[20px] p-5 short:px-4 short:py-3 desk:p-6 laptop:px-6 laptop:py-4 flex flex-col gap-2 desk:gap-2.5 laptop:gap-1.5 text-base desk:text-lg leading-snug text-ios-label outline-none scroll-mb-3 desk:scroll-mb-16 animate-in fade-in slide-in-from-bottom-2 duration-300 motion-reduce:animate-none"
          >
            {/* 颜色只在图标上，标题是黑字；连对两题以上右边一个小火苗 */}
            <div className="flex items-center gap-2">
              <ResultIcon correct={isCorrect} className="w-7 h-7 desk:w-8 desk:h-8 animate-in zoom-in-50 duration-300 motion-reduce:animate-none" />
              <h2 className="text-[22px] desk:text-[26px] font-bold">{!isCorrect ? 'Not quite' : retried ? 'That’s it!' : streak >= 3 ? 'Excellent!' : 'Correct'}</h2>
              {isCorrect && !retried && streak >= 2 && (
                <span className="ml-auto inline-flex items-center gap-1 text-sm desk:text-base font-semibold text-ios-secondary tabular-nums whitespace-nowrap">
                  <FlameIcon size={17} />{streak} in a row
                </span>
              )}
            </div>
            {/* 选择题答错时，正确的那项已经标成绿色带对勾，不再写一遍 */}
            {!isFill && !isCorrect && (
              <p className="sr-only">Correct answer: {String.fromCharCode(65 + currentQuestion.options.indexOf(currentQuestion.correctAnswer))}. <span lang="zh-CN">{currentQuestion.correctAnswer}</span></p>
            )}
            {/* 填字题：答案已经填进上面的句子，下面还有它的标准写法，不再写第三遍 */}
            {copyFirst && <p className="sr-only">The answer is <span lang="zh-CN">{currentQuestion.correctAnswer}</span></p>}
            {copyFirst && handwritingHint && <p className="text-[15px] desk:text-[17px] text-ios-secondary">{handwritingHint}</p>}
            {/* 填字题另一种也对的写法（options），对错都告诉学习者 */}
            {isFill && currentQuestion.options.length > 0 && (
              <p className="text-[15px] desk:text-[17px] text-ios-secondary">Also accepted: {currentQuestion.options.join(', ')}</p>
            )}
            {/* 例句题的那一句和它的拼音、英文、录音；填字题的整句、搭配题的整条在上面的题目卡里 */}
            {answeredSentence && (
              <AnswerLine
                text={answeredSentence.sentence}
                audio={answeredSentence.audio}
                label="Play the sentence"
                onPlay={() => playAudio('answer-sentence')}
                pinyin={answeredSentence.pinyin && pinyinLine(answeredSentence.pinyin)}
                translation={answeredSentence.translation}
              />
            )}
            {/* 词、拼音、释义。例句题上面已经有整句的拼音和翻译；释义题的题干就是这句释义，不重复 */}
            {word && !answeredSentence?.pinyin && (
              <p>
                <span className="font-semibold" lang="zh-CN">{wordLabel}</span>{' '}
                <span className="text-ios-pinyin">{word.pinyin}</span>
                {currentQuestion.type !== 'definition' && <span className="text-ios-secondary"> · {definitionText}</span>}
              </p>
            )}
            {/* 自己写的（或打的）字和标准写法（笔顺动画）并排对照 */}
            {isFill && (
              <div className="mt-1 flex items-start gap-4 desk:gap-6">
                {isWriting && handStrokes.length > 0 && (
                  <div className="flex flex-col items-center">
                    <HandwritingThumb strokes={handStrokes} size={compareSize} result={isCorrect ? 'correct' : 'wrong'} />
                    <span className="h-9 inline-flex items-center text-[15px] font-medium text-ios-secondary">Your writing</span>
                  </div>
                )}
                {/* 打的就是答案字时不放：和右边的标准写法一模一样 */}
                {!isWriting && fillInAnswer.trim() && normaliseAnswer(fillInAnswer) !== normaliseAnswer(currentQuestion.correctAnswer) && (
                  <div className="flex flex-col items-center">
                    <div
                      className={`rounded-xl bg-ios-surface border-2 flex items-center justify-center overflow-hidden px-1.5 font-hanzi leading-none ${isCorrect ? 'border-ios-green' : 'border-ios-red'}`}
                      style={{ width: compareSize, height: compareSize, fontSize: Math.round(compareSize * (Array.from(fillInAnswer.trim()).length > 1 ? 0.3 : 0.62)) }}
                      lang="zh-CN"
                    >
                      {fillInAnswer.trim()}
                    </div>
                    <span className="h-9 inline-flex items-center text-[15px] font-medium text-ios-secondary">Your answer</span>
                  </div>
                )}
                <StrokeOrderAnimation character={currentQuestion.correctAnswer} size={compareSize} />
              </div>
            )}
          </div>
        )}
      </main>
    </Screen>
  );
};

export default Exercise;
