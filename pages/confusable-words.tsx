import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/router';
import { ArrowLeftRight, HelpCircle, Lightbulb, ListChecks, Loader2, Quote } from 'lucide-react';
import AudioPlayer from '@/components/AudioPlayer';
import NavBar, { NavButton, NavNote } from '@/components/app/NavBar';
import { PrimaryButton, SecondaryButton } from '@/components/app/PillButton';
import Screen from '@/components/app/Screen';
import { Card, Section } from '@/components/app/Section';
import { DoneIcon, NoticeLine, ResultIcon } from '@/components/app/icons';
import { authenticatedFetch, authenticatedPost } from '@/src/lib/authClient';
import { afterWordRoute, useLearningSession } from '@/src/context/LearningSessionContext';
import { isIdentityCurrent, useLearningContext } from '@/src/context/LearningContext';
import useTimeTracking from '@/hooks/useTimeTracking';
import { definitionLine } from '@/src/lib/definition';
import { showBlank } from '@/src/lib/fillHint';
import { canGoBackInApp } from '@/src/lib/inAppHistory';
import { activeNow } from '@/src/lib/activeClock';
import { useClickSettle } from '@/src/hooks/useClickSettle';
import { useLeaveGuard } from '@/src/hooks/useLeaveGuard';

// 辨析页的英文讲解比学习页长（150–250 个词），两次操作之间最多算 180 秒有效时长（见 utils/activeTime.ts）
const CONTRAST_IDLE_CAP_SECONDS = 180;

interface ConfusableWord {
  id: number;
  // 后端从 character 表拼出；拼不出时为 null，此时只能显示拼音
  hanzi: string | null;
  pinyin: string;
  definition: string;
  /** 整词发音地址；没有时 AudioPlayer 用浏览器朗读 */
  audio?: string | null;
}

interface ConfusablePair {
  id: number;
  word1: ConfusableWord;
  word2: ConfusableWord;
  reason: string;
  difference: string;
  examples: string;
  tips: string;
  difficulty_level: number;
  // 辨析题（论文 3.2.4）：句子来自学习材料里的例句，两个选项是这两个词
  questions?: ContrastQuestion[];
}

interface ContrastQuestion {
  stem: string;
  options: string[];
  correct_answer: string;
  // 英文讲解：为什么这句用这个词（学习资料制作第 6 步写、作者审核），答完显示
  explanation?: string;
  // 后端按题干、选项、答案算出的版本号；作答时带回去，题目改过时后端返回 409
  version: string;
}

// locked：两个词还没分别学到位（直接打开了辨析页），后端判了对错但不记这次作答
type SaveState = 'saving' | 'saved' | 'failed' | 'stale' | 'locked' | 'switched' | 'expired';

// 每次作答一个编号，重试沿用同一个，后端据此去重
const newAttemptId = () =>
  typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;

/** 这道题没存上（或题目改过）的说明，右边一个按钮就能处理：添加到主屏幕打开时没有浏览器的刷新按钮 */
const QuizNotice = ({ text, action, onAction, disabled }: { text: string; action: string; onAction: () => void; disabled?: boolean }) => (
  <div className="flex items-center justify-between gap-3" role="alert">
    <p className="text-[15px] desk:text-base leading-snug text-ios-secondary">{text}</p>
    <button
      type="button"
      onClick={onAction}
      disabled={disabled}
      className="min-h-9 px-4 shrink-0 rounded-full text-[15px] font-semibold text-ios-tint bg-ios-tint-bg hover:bg-ios-fill active:bg-ios-fill disabled:opacity-40 focus:outline-none focus-visible:ring-2 focus-visible:ring-ios-tint"
    >
      {action}
    </button>
  </div>
);

/** 讲解里跟在词后面的 ✓、✗ 换成练习页的对错图标。图标和前一个字、后面的标点连着，不单独折到下一行（像在标后面的内容） */
const withMarks = (text: string) => text.split(/([^\s✓✔✗✘]?\s*[✓✔✗✘][，。；、,.;:)）]*)/).map((piece, i) => {
  const [, before, mark, after] = (i % 2 === 1 && /^([^\s✓✔✗✘]?\s*)([✓✔✗✘])(.*)$/.exec(piece)) || [];
  if (!mark) return piece;
  const right = /[✓✔]/.test(mark);
  return (
    <span key={i} className="whitespace-nowrap">
      {before}<ResultIcon correct={right} className="inline-block w-4 h-4 align-[-2px]" label={right ? 'right' : 'wrong'} />{after}
    </span>
  );
});

/** 讲解的正文：素材里一行一段；「·」「1.」开头的是列表，换行后和上一行的字对齐；「Collocations:」这类单独一行的是小标题 */
const BodyText = ({ children }: { children: string | null }) => (
  <div className="flex flex-col gap-2 desk:gap-2.5 text-base desk:text-lg leading-normal text-ios-label">
    {(children ?? '').split('\n').map(line => line.trim()).filter(Boolean).map((line, i) => {
      const item = /^(·|\d+\.(?!\d))\s*(.+)$/.exec(line);
      if (item) {
        return (
          <div key={i} className="flex gap-2">
            {item[1] === '·'
              ? <span className="shrink-0 text-ios-secondary" aria-hidden="true">•</span>
              : <span className="shrink-0 tabular-nums">{item[1]}</span>}
            <p className="flex-1 min-w-0 text-tidy">{withMarks(item[2])}</p>
          </div>
        );
      }
      const heading = line.length <= 30 && /[:：]$/.test(line);
      // 有 13 对的讲解是中文
      return <p key={i} className={heading ? 'mt-1 font-semibold' : /[a-z]/i.test(line) ? 'text-tidy' : 'text-balance'}>{withMarks(line)}</p>;
    })}
  </div>
);

/** 例句：素材里一行一句，开头的 ✓、✗ 换成练习页的对错图标 */
const Examples = ({ text }: { text: string }) => (
  <>
    {text.split('\n').map(line => line.trim()).filter(Boolean).map((line, i) => {
      const right = /^[✓✔]\s*(.+)$/.exec(line);
      const wrong = /^[✗✘×✕Xx]\s+(.+)$/.exec(line);
      const match = right ?? wrong;
      if (!match) return <p key={i} className="text-[17px] desk:text-xl leading-7 desk:leading-8 text-ios-label">{line}</p>;
      return (
        <div key={i} className="flex items-start gap-2.5 pt-3 border-t border-ios-separator first:pt-0 first:border-t-0">
          <ResultIcon correct={Boolean(right)} className="w-[18px] h-[18px] mt-[5px] desk:mt-[7px]" label={right ? 'Right' : 'Wrong'} />
          <p className="flex-1 min-w-0 text-[17px] desk:text-xl leading-7 desk:leading-8 text-ios-label">{match[1]}</p>
        </div>
      );
    })}
  </>
);

const LEAVE_UNSAVED_PROMPT = 'Some answers are still saving or haven’t been saved yet. Leave anyway? They may be lost.';

/**
 * 辨析题：每题选一次，选完即把题号和所选答案交给后端判分记录（不计入论文表 4.2 的复习次数）。
 * 后端按每道题最近一次作答是否都对决定之后还要不要带出这一对；保存失败的题可以重试。
 */
function ContrastQuiz({ pair, locked, onReload, onUnsavedChange }: {
  pair: ConfusablePair;
  /** 正在离开这一页：不再接受作答、重试（离开的提醒已经问过了，这时新答的没有机会再提醒） */
  locked: boolean;
  /** 题目已经更新：重新加载这一对 */
  onReload: () => void;
  /** 有作答正在保存或没存上：外层离开、换一对之前据此先问一句（同练习页） */
  onUnsavedChange: (unsaved: boolean) => void;
}) {
  const questions = pair.questions ?? [];
  // 这组题属于哪个身份（外层按身份和词对给了 key，身份一换就重建）
  const { userId: ownerUserId } = useLearningContext();
  const [picked, setPicked] = useState<Record<number, string>>({});
  // 刚答的是第几题（念给读屏器用）
  const [last, setLast] = useState<number | null>(null);
  const [saved, setSaved] = useState<Record<number, SaveState>>({});
  // 后端判分结果（对错与正确答案），以它为准；没返回之前先按本地答案显示
  const [judged, setJudged] = useState<Record<number, { ok: boolean; answer: string }>>({});
  // 用时只算页面在前台的时间（见 activeClock）
  const shownAt = useRef(activeNow());
  const elapsed = useRef<Record<number, number>>({});
  const attempts = useRef<Record<number, string>>({});
  // 各题保存状态的同步副本：改状态时当场告诉外层（等渲染以后再告诉的话，刚选完马上离开会漏掉提醒）
  const savedRef = useRef<Record<number, SaveState>>({});
  const mountedRef = useRef(true);
  const setSaveState = (index: number, state: SaveState) => {
    // 这组题已经卸载（换了一对、离开了）：迟到的保存结果不再报给外层，免得外层以为现在这一对有没存上的
    if (!mountedRef.current) return;
    savedRef.current = { ...savedRef.current, [index]: state };
    onUnsavedChange(Object.values(savedRef.current).some(s => s === 'saving' || s === 'failed'));
    setSaved(savedRef.current);
  };
  // 外层按身份和词对给了 key：换一对、换身份、重新加载都是重建这个组件，状态从头开始
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      onUnsavedChange(false);
    };
  }, [onUnsavedChange]);

  if (questions.length === 0) return null;

  const save = async (index: number, option: string) => {
    // 只以这组题的主人身份发：别的标签页换了账号或退出以后，共用的凭证当场就变了，本页的身份要等
    // storage 事件送达才跟上（提示层盖住前还能点）；读不出登录凭证时请求头会退成访客。
    // 当场读共用存储核对，对不上就不发，请刷新
    if (!isIdentityCurrent(ownerUserId)) {
      setSaveState(index, 'switched');
      return;
    }
    setSaveState(index, 'saving');
    try {
      const resp = await authenticatedPost('/api/confusable/exercise/record', {
        pair_id: pair.id,
        question_index: index,
        question_version: questions[index].version,
        user_answer: option,
        response_time: elapsed.current[index],
        attempt_id: attempts.current[index],
      });
      const result = await resp.json().catch(() => null);
      if (resp.status === 409) {
        setSaveState(index, 'stale');
        return;
      }
      // 登录凭证在页面开着时失效了（过期、在别的设备上退出）：重试也一样，要刷新重新登录
      if (resp.status === 401 && result?.code === 'SESSION_EXPIRED') {
        setSaveState(index, 'expired');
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
    if (picked[index] || locked) return;
    setPicked(prev => ({ ...prev, [index]: option }));
    setLast(index);
    // 不会是负数（前台时钟单调），仍钳一下：后端拒收负用时，拒了重试也是同一个数
    elapsed.current[index] = Math.max(0, (activeNow() - shownAt.current) / 1000);
    attempts.current[index] = newAttemptId();
    shownAt.current = activeNow();
    void save(index, option);
  };

  const answerOf = (i: number) => judged[i]?.answer ?? questions[i].correct_answer;
  const isRight = (i: number) => judged[i]?.ok ?? picked[i] === answerOf(i);
  const allSaved = questions.every((_, i) => saved[i] === 'saved');
  const anyLocked = questions.some((_, i) => saved[i] === 'locked');
  const correct = questions.filter((_, i) => isRight(i)).length;

  return (
    <Section title="Check yourself" icon={ListChecks}>
      <Card className="p-4 desk:px-5 desk:py-6 flex flex-col gap-4 text-[15px] desk:text-base leading-snug text-ios-secondary">
        <p>Choose the word that fits each sentence.</p>
        {questions.map((q, i) => {
          const choice = picked[i];
          const answered = Boolean(choice) && saved[i] !== 'stale';
          return (
            <div key={i} data-quiz-question={i} className={`flex flex-col gap-2.5 ${i > 0 ? 'pt-4 border-t border-ios-separator' : ''}`}>
              <p className="text-[17px] desk:text-xl leading-relaxed text-balance text-ios-label" lang="zh-CN">{showBlank(q.stem)}</p>
              <div className="grid grid-cols-2 gap-2 desk:gap-3">
                {q.options.map(option => {
                  // 同练习页：对的浅绿底、错的浅红底，字仍是黑色
                  const state = !answered ? 'idle' : option === answerOf(i) ? 'right' : option === choice ? 'wrong' : 'other';
                  return (
                    <button
                      key={option}
                      type="button"
                      disabled={Boolean(choice) || locked}
                      onClick={() => choose(i, option)}
                      data-state={state}
                      aria-label={state === 'right' ? `${option}, correct answer` : state === 'wrong' ? `${option}, your answer, wrong` : undefined}
                      className={`min-h-12 desk:min-h-14 px-3 inline-flex items-center justify-center gap-1.5 rounded-[14px] text-[19px] desk:text-[22px] font-medium transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-ios-tint ${
                        state === 'right' ? 'bg-ios-green-bg text-ios-label'
                        : state === 'wrong' ? 'bg-ios-red-bg text-ios-label'
                        : state === 'other' ? 'bg-ios-bg text-ios-tertiary'
                        : 'bg-ios-bg text-ios-label enabled:hover:bg-ios-fill'
                      }`}
                      lang="zh-CN"
                    >
                      {option}
                      {(state === 'right' || state === 'wrong') && <ResultIcon correct={state === 'right'} className="w-[18px] h-[18px]" />}
                    </button>
                  );
                })}
              </div>
              {answered && (
                <p className="flex items-center gap-1.5 font-semibold text-ios-label">
                  <ResultIcon correct={isRight(i)} className="w-[18px] h-[18px]" />
                  {isRight(i) ? 'Correct.' : `Not quite: the answer is ${answerOf(i)}.`}
                </p>
              )}
              {answered && q.explanation && <p className="whitespace-pre-line leading-relaxed text-tidy">{q.explanation}</p>}
              {saved[i] === 'stale' && (
                <QuizNotice text="This question was updated." action="Reload" onAction={onReload} disabled={locked} />
              )}
              {saved[i] === 'switched' && (
                <QuizNotice
                  text="You signed in or out in another tab, so this answer wasn’t saved."
                  action="Reload"
                  onAction={() => window.location.reload()}
                />
              )}
              {saved[i] === 'expired' && (
                <QuizNotice
                  text="Your sign-in has expired, so this answer wasn’t saved."
                  action="Reload"
                  onAction={() => window.location.reload()}
                />
              )}
              {saved[i] === 'failed' && (
                <QuizNotice text="Your answer wasn’t saved." action="Retry" onAction={() => save(i, choice)} disabled={locked} />
              )}
            </div>
          );
        })}
        {allSaved && (
          <p className="pt-4 border-t border-ios-separator flex items-start gap-1.5 font-semibold text-ios-label">
            {correct === questions.length && <DoneIcon size={20} />}
            <span>
              {correct} / {questions.length} correct
              {correct < questions.length ? '. This pair will come back next time you practise these words.' : '. Well done!'}
            </span>
          </p>
        )}
        {/* 选完以后两个选项都禁用，焦点掉了：把对错念给读屏器 */}
        <p className="sr-only" role="status">
          {last !== null && saved[last] !== 'stale' && (isRight(last) ? 'Correct.' : `Not quite: the answer is ${answerOf(last)}.`)}
          {allSaved && ` ${correct} of ${questions.length} correct.`}
        </p>
        {anyLocked && <p>This was just for practice. Your answers start to count after you finish reviewing both words.</p>}
      </Card>
    </Section>
  );
}

/**
 * 易混淆词辨析学习页面
 */
export default function ConfusableWordsPage() {
  const router = useRouter();
  const { session } = useLearningSession();
  const { userId } = useLearningContext();
  const [pairs, setPairs] = useState<ConfusablePair[]>([]);
  const [currentIndex, setCurrentIndex] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [showAnswer, setShowAnswer] = useState(false);
  // 从练习流程带入时（?pair=<id>&from=exercise）定位到对应组并提供“继续主线”出口
  const fromExercise = router.query.from === 'exercise';
  // 以前做过这一对的辨析题、没全对才再带出（&revisit=1）：直接展开讲解
  const revisit = router.query.revisit === '1';

  useEffect(() => {
    if (router.isReady) loadConfusablePairs();
    // revisit 也在里面：同一对改成 revisit=1 时重新加载，讲解随之展开
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [router.isReady, router.query.pair, router.query.revisit]);

  // 只让最新一次加载更新页面：地址里的词对变了时，先发出的请求后返回也不能覆盖
  const loadSeq = useRef(0);

  /** keepPairId：题目更新后重新加载，留在正在看的这一对（不回到第一对），讲解照旧展开 */
  const keepPairRef = useRef<number | undefined>(undefined);
  const loadConfusablePairs = async (keepPairId?: number) => {
    // 没加载成、点 Try again 时照样回到这一对
    keepPairRef.current = keepPairId;
    const seq = ++loadSeq.current;
    const stale = () => seq !== loadSeq.current;
    try {
      setLoading(true);
      const response = await authenticatedFetch('/api/confusable/pairs?limit=20');
      const data = await response.json();
      if (stale()) return;

      if (data.success) {
        // 从练习带入的那一对不一定在列表的前 20 对里：单独取来放在最前面
        const pairId = keepPairId ?? Number(router.query.pair);
        let list: ConfusablePair[] = data.pairs;
        if (pairId && !list.some(p => p.id === pairId)) {
          const resp = await authenticatedFetch(`/api/confusable/pair/${pairId}`);
          const single = await resp.json().catch(() => null);
          if (stale()) return;
          if (!resp.ok || !single?.success) {
            // 要学的是这一对：加载不到就报错，不能拿列表里别的词对顶替
            setError('Couldn’t load this pair of words. Check your connection and try again.');
            return;
          }
          list = [single.pair, ...list];
        }
        setError(null);
        // 列表和定位一起设（同一次渲染）：先渲染列表首项的话，停留时长会给没看的那一对记一个会话
        const idx = pairId ? list.findIndex(p => p.id === pairId) : -1;
        setPairs(list);
        setCurrentIndex(Math.max(idx, 0));
        setShowAnswer(idx >= 0 && (revisit || keepPairId !== undefined));
      } else {
        setError('Couldn’t load the word pairs. Check your connection and try again.');
      }
    } catch (err) {
      if (stale()) return;
      setError('Couldn’t load the word pairs. Check your connection and try again.');
      console.error('加载易混淆词失败:', err);
    } finally {
      if (!stale()) setLoading(false);
    }
  };

  const currentPair = pairs[currentIndex];

  // 停留时长：每对按目标词（word1）记一个学习会话，模块记作 contrast；不计入论文表 4.2 的复习
  // （复习进度只看练习作答）。换到另一对时结束上一个会话，目标词相同的两对也分开记（sessionKey）
  const { trackEvent } = useTimeTracking({
    userId,
    wordId: currentPair?.word1.id ?? 0,
    sessionKey: currentPair?.id,
    moduleType: 'contrast',
    sessionType: session.reviewMode ? 'review' : 'learning',
    idleCapSeconds: CONTRAST_IDLE_CAP_SECONDS,
    // 加载另一对的过程中、加载出错时，页面上已经不是这一对：结束它的会话
    ready: !!currentPair && !loading && !error,
  });

  useEffect(() => {
    if (currentPair) trackEvent('contrast_pair', String(currentPair.id), { revisit });
  }, [currentPair, trackEvent, revisit]);

  // 辨析题有作答正在保存或没存上：离开这一页、换一对之前先问一句
  const quizUnsavedRef = useRef(false);
  const noteQuizUnsaved = useCallback((unsaved: boolean) => {
    quizUnsavedRef.current = unsaved;
  }, []);
  const [leaving, setLeaving] = useState(false);
  const confirmLeave = useLeaveGuard({
    hasUnsaved: () => quizUnsavedRef.current,
    prompt: LEAVE_UNSAVED_PROMPT,
    onLeaving: () => setLeaving(true),
    // 改用整页跳转时页面马上换掉：还算正在离开
    onStay: reloading => setLeaving(reloading)
  });

  // 展开以后，同一个位置的主按钮从「看对比」变成「做完了」：焦点交给刚展开的讲解，连点两下也不会直接离开
  const differenceRef = useRef<HTMLDivElement>(null);
  const settle = useClickSettle(showAnswer);
  const [justExpanded, setJustExpanded] = useState(false);
  useEffect(() => {
    if (!justExpanded) return;
    setJustExpanded(false);
    differenceRef.current?.focus({ preventScroll: true });
    differenceRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }, [justExpanded]);

  const showComparison = () => {
    setJustExpanded(true);
    setShowAnswer(true);
    if (currentPair) trackEvent('contrast_expand', String(currentPair.id));
  };

  // 换一对不离开页面：只问，不记「已确认离开」（之后真离开时还要再问）
  const confirmSwitch = () => !quizUnsavedRef.current || window.confirm(LEAVE_UNSAVED_PROMPT);

  // 换一对从头看起：做完上一对的小测时页面停在底下，新的两个词在屏幕外面
  const scrollToTop = () => {
    document.querySelector('[data-screen-scroll]')?.scrollTo(0, 0);
    window.scrollTo(0, 0);
  };
  const handleNext = () => {
    if (currentIndex < pairs.length - 1 && confirmSwitch()) {
      scrollToTop();
      setCurrentIndex(currentIndex + 1);
      setShowAnswer(false);
    }
  };

  const handlePrevious = () => {
    if (currentIndex > 0 && confirmSwitch()) {
      scrollToTop();
      setCurrentIndex(currentIndex - 1);
      setShowAnswer(false);
    }
  };

  const goBack = () => {
    // 直接打开这一页（书签、新标签页）时站内没有上一页：回首页，不退出本站
    // 站内后退走 beforePopState，由 useLeaveGuard 问；这里先问，确认过的不再问第二遍
    if (confirmLeave()) (canGoBackInApp() ? router.back() : router.push('/'));
  };
  const goOn = () => {
    if (confirmLeave()) router.push(afterWordRoute(session));
  };
  // 从练习进来只看这一对，不显示上一对、下一对，免得把人带离主线（同 App）
  const browsing = !fromExercise && pairs.length > 1;

  const nav = (
    <NavBar
      title="Easily confused"
      left={<NavButton direction="back" onClick={goBack}>Back</NavButton>}
      right={!loading && !error && browsing && <NavNote label={`Pair ${currentIndex + 1} of ${pairs.length}`}>{currentIndex + 1} of {pairs.length}</NavNote>}
    />
  );

  if (loading || error || !currentPair) {
    return (
      <Screen nav={nav} center>
        {loading ? (
          <>
            <Loader2 size={28} className="animate-spin text-ios-secondary" aria-hidden="true" />
            <p className="text-[15px] desk:text-[17px] text-ios-secondary" role="status">Loading easily confused words…</p>
          </>
        ) : (
          <>
            {error
              ? <NoticeLine role="alert" className="w-full max-w-xs text-left">{error}</NoticeLine>
              : <p className="text-[17px] text-ios-secondary">No easily confused words yet</p>}
            {error && <SecondaryButton className="mt-2 max-w-xs" onClick={() => void loadConfusablePairs(keepPairRef.current)}>Try again</SecondaryButton>}
          </>
        )}
      </Screen>
    );
  }

  return (
    <Screen
      nav={nav}
      footer={(!showAnswer || fromExercise || browsing) && (
        // 一个主按钮：没展开时是看完整对比，展开以后、从练习进来的是接着学
        <div className="flex flex-col gap-1">
          {!showAnswer ? (
            <PrimaryButton key="expand" onClick={showComparison}>See the full comparison</PrimaryButton>
          ) : fromExercise && (
            <PrimaryButton key="done" {...settle(goOn)}>{session.reviewMode ? 'Done · continue reviewing' : 'Done · see my progress'}</PrimaryButton>
          )}
          {fromExercise && !showAnswer && (
            <NavButton className="mx-auto px-6" onClick={goOn} aria-label={session.reviewMode ? 'Skip and continue reviewing' : 'Skip and see my progress'}>Skip</NavButton>
          )}
          {browsing && (
            <div className="flex justify-between">
              <NavButton direction="back" onClick={handlePrevious} disabled={currentIndex === 0 || leaving} aria-label="Previous pair">Previous</NavButton>
              <NavButton direction="forward" onClick={handleNext} disabled={currentIndex === pairs.length - 1 || leaving} aria-label="Next pair">Next</NavButton>
            </div>
          )}
        </div>
      )}
    >
      <main className="flex flex-col gap-5 desk:gap-7 laptop:gap-5">
        {/* 两个词并排，同样的白卡、同样的黑字（不用两种颜色区分，免得颜色带上对错的意思） */}
        <div className="grid grid-cols-2 gap-3 desk:gap-4">
          {[currentPair.word1, currentPair.word2].map((word, i) => (
            <Card key={`${currentPair.id}-${i}`} className="min-w-0 p-4 narrow:p-3 desk:p-5 flex flex-col gap-1">
              <div className="flex items-center justify-between gap-1">
                <h2
                  className={`leading-tight text-ios-label ${word.hanzi ? 'font-hanzi whitespace-nowrap' : 'font-semibold'} [--half:min(50vw,215px)] desk:[--half:320px] [--pair:30px] desk:[--pair:38px]`}
                  // 三四个字的词在手机上按卡片宽度缩小，不折行
                  style={{ fontSize: word.hanzi ? `min(var(--pair), calc((var(--half) - 6.5rem) / ${Math.max(1, Array.from(word.hanzi).length)}))` : '1.25rem' }}
                  lang="zh-CN"
                >
                  {word.hanzi ?? word.pinyin}
                </h2>
                <AudioPlayer text={word.hanzi ?? word.pinyin} audioUrl={word.audio || undefined} language="zh-CN" />
              </div>
              {word.hanzi && <p className="text-[17px] desk:text-xl font-medium text-ios-pinyin">{word.pinyin}</p>}
              <p className="mt-0.5 text-[15px] desk:text-[17px] leading-snug text-ios-secondary">{definitionLine(word.definition)}</p>
            </Card>
          ))}
        </div>

        <Section title="Why they get mixed up" icon={HelpCircle}>
          <Card className="p-4 desk:px-5 desk:py-6"><BodyText>{currentPair.reason}</BodyText></Card>
        </Section>

        {showAnswer && (
          <>
            <div ref={differenceRef} tabIndex={-1} className="outline-none desk:scroll-mt-6 scroll-mb-3 desk:scroll-mb-16">
              <Section title="The difference" icon={ArrowLeftRight}>
                <Card className="p-4 desk:px-5 desk:py-6"><BodyText>{currentPair.difference}</BodyText></Card>
              </Section>
            </div>

            {currentPair.examples && (
              <Section title="Example sentences" icon={Quote}>
                <Card className="p-4 desk:px-5 desk:py-6 flex flex-col gap-3"><Examples text={currentPair.examples} /></Card>
              </Section>
            )}

            {currentPair.tips && (
              <Section title="Memory tip" icon={Lightbulb}>
                <Card className="p-4 desk:px-5 desk:py-6"><BodyText>{currentPair.tips}</BodyText></Card>
              </Section>
            )}

            <ContrastQuiz
              key={`${userId}-${currentPair.id}`}
              pair={currentPair}
              locked={leaving}
              onReload={() => {
                // 重新加载会收起这组题：别的题有没存上的先问一句
                if (confirmSwitch()) void loadConfusablePairs(currentPair.id);
              }}
              onUnsavedChange={noteQuizUnsaved}
            />
          </>
        )}

        <p className="text-center text-[15px] desk:text-base text-ios-secondary" aria-label={`Difficulty ${currentPair.difficulty_level}`}>
          Difficulty {'★'.repeat(currentPair.difficulty_level)}
        </p>
      </main>
    </Screen>
  );
}
