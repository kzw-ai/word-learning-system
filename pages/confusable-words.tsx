import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/router';
import { Button } from '@/components/ui/button';
import { ArrowLeft, ArrowRight, BookOpen, Lightbulb, ListChecks, PenLine, Search, Star } from 'lucide-react';
import AudioPlayer from '@/components/AudioPlayer';
import { authenticatedFetch, authenticatedPost } from '@/src/lib/authClient';
import { afterWordRoute, useLearningSession } from '@/src/context/LearningSessionContext';
import { isIdentityCurrent, useLearningContext } from '@/src/context/LearningContext';
import useTimeTracking from '@/hooks/useTimeTracking';
import { canGoBackInApp } from '@/src/lib/inAppHistory';
import { activeNow } from '@/src/lib/activeClock';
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
  <div className="flex items-center justify-between gap-3 mt-1.5" role="alert">
    <p className="text-sm text-amber-700">{text}</p>
    <button
      type="button"
      onClick={onAction}
      disabled={disabled}
      className="h-9 px-3 shrink-0 rounded-lg text-sm font-semibold text-indigo-700 bg-indigo-50 hover:bg-indigo-100"
    >
      {action}
    </button>
  </div>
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
    <div className="glass-panel rounded-2xl p-4">
      <h4 className="text-sm font-semibold text-slate-800 mb-1 flex items-center gap-1.5"><ListChecks size={15} aria-hidden="true" /> Check yourself</h4>
      <p className="text-sm text-slate-600 mb-3">Choose the word that fits each sentence.</p>
      <div className="space-y-4">
        {questions.map((q, i) => {
          const choice = picked[i];
          return (
            <div key={i}>
              <p className="text-base text-gray-800 leading-relaxed mb-2">{q.stem}</p>
              <div className="grid grid-cols-2 gap-2">
                {q.options.map(option => {
                  const state = !choice || saved[i] === 'stale' ? 'idle'
                    : option === answerOf(i) ? 'right'
                    : option === choice ? 'wrong' : 'idle';
                  return (
                    <button
                      key={option}
                      type="button"
                      disabled={!!choice || locked}
                      onClick={() => choose(i, option)}
                      className={`h-11 rounded-xl border-2 text-lg font-bold transition-colors ${
                        state === 'right' ? 'border-emerald-500 bg-emerald-50 text-emerald-800'
                        : state === 'wrong' ? 'border-red-400 bg-red-50 text-red-700'
                        : 'border-indigo-100 bg-white/80 text-gray-800 hover:border-indigo-300'
                      }`}
                    >
                      {option}
                    </button>
                  );
                })}
              </div>
              {choice && saved[i] !== 'stale' && (
                <p className={`text-sm mt-1.5 ${isRight(i) ? 'text-emerald-700' : 'text-red-600'}`}>
                  {isRight(i) ? 'Correct.' : `Not quite: the answer is ${answerOf(i)}.`}
                </p>
              )}
              {choice && saved[i] !== 'stale' && q.explanation && (
                <p className="text-sm mt-1 text-gray-600 leading-relaxed whitespace-pre-line">{q.explanation}</p>
              )}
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
      </div>
      {allSaved && (
        <p className="text-sm font-semibold text-gray-700 mt-4">
          {correct} / {questions.length} correct
          {correct < questions.length ? '. This pair will come back next time you practise these words.' : '. Well done!'}
        </p>
      )}
      {anyLocked && (
        <p className="text-sm text-slate-600 mt-4">
          These answers don&apos;t count yet. This check opens after you finish reviewing both words.
        </p>
      )}
    </div>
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
    // 没加载成、点 Retry 时照样回到这一对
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
            setError('Could not load this pair of words.');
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
        setError(data.error || 'Failed to load');
      }
    } catch (err) {
      if (stale()) return;
      setError('Network error. Please try again later.');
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

  const showComparison = () => {
    setShowAnswer(true);
    if (currentPair) trackEvent('contrast_expand', String(currentPair.id));
  };

  // 换一对不离开页面：只问，不记「已确认离开」（之后真离开时还要再问）
  const confirmSwitch = () => !quizUnsavedRef.current || window.confirm(LEAVE_UNSAVED_PROMPT);

  const handleNext = () => {
    if (currentIndex < pairs.length - 1 && confirmSwitch()) {
      setCurrentIndex(currentIndex + 1);
      setShowAnswer(false);
    }
  };

  const handlePrevious = () => {
    if (currentIndex > 0 && confirmSwitch()) {
      setCurrentIndex(currentIndex - 1);
      setShowAnswer(false);
    }
  };

  const renderBody = () => {
    if (loading) {
      return (
        <div className="flex-1 flex items-center justify-center text-gray-500 text-sm">
          Loading easily confused words…
        </div>
      );
    }

    if (error) {
      return (
        <div className="flex-1 flex flex-col items-center justify-center text-center px-6">
          <p className="text-sm text-red-600 mb-4" role="alert">{error}</p>
          <Button
            onClick={() => void loadConfusablePairs(keepPairRef.current)}
            className="h-11 px-8 rounded-2xl border-none text-white font-bold text-sm bg-gradient-to-r from-indigo-600 to-violet-600 hover:from-indigo-500 hover:to-violet-500 shadow-md shadow-indigo-500/20 transition-all duration-300"
          >
            Retry
          </Button>
        </div>
      );
    }

    if (!currentPair) {
      return (
        <div className="flex-1 flex items-center justify-center text-gray-500 text-sm">
          No easily confused words yet
        </div>
      );
    }

    return (
      <div className="flex-1 overflow-y-auto custom-scrollbar scroll-fade px-5 space-y-4 pb-4">
        {/* 词对比较 */}
        <div className="grid grid-cols-2 gap-3">
          {/* 词1 */}
          <div className="glass-panel rounded-2xl p-4 border-l-4 border-l-indigo-400">
            <div className="flex items-center justify-between mb-2">
              <div>
                <h3 className="text-xl font-bold text-indigo-700">
                  {currentPair.word1.hanzi ?? currentPair.word1.pinyin}
                </h3>
                {currentPair.word1.hanzi && (
                  <p className="text-sm text-gray-500">{currentPair.word1.pinyin}</p>
                )}
              </div>
              <AudioPlayer
                text={currentPair.word1.hanzi ?? currentPair.word1.pinyin}
                audioUrl={currentPair.word1.audio || undefined}
                language="zh-CN"
                buttonSize="sm"
              />
            </div>
            <p className="text-sm text-gray-600 leading-relaxed">
              {currentPair.word1.definition}
            </p>
          </div>

          {/* 词2 */}
          <div className="glass-panel rounded-2xl p-4 border-l-4 border-l-emerald-400">
            <div className="flex items-center justify-between mb-2">
              <div>
                <h3 className="text-xl font-bold text-emerald-700">
                  {currentPair.word2.hanzi ?? currentPair.word2.pinyin}
                </h3>
                {currentPair.word2.hanzi && (
                  <p className="text-sm text-gray-500">{currentPair.word2.pinyin}</p>
                )}
              </div>
              <AudioPlayer
                text={currentPair.word2.hanzi ?? currentPair.word2.pinyin}
                audioUrl={currentPair.word2.audio || undefined}
                language="zh-CN"
                buttonSize="sm"
              />
            </div>
            <p className="text-sm text-gray-600 leading-relaxed">
              {currentPair.word2.definition}
            </p>
          </div>
        </div>

        {/* 混淆原因 */}
        <div className="glass-panel rounded-2xl p-4 bg-amber-50/70">
          <h4 className="text-sm font-semibold text-amber-800 mb-1.5 flex items-center gap-1.5"><Lightbulb size={15} aria-hidden="true" /> Why they get mixed up</h4>
          <p className="text-sm text-gray-700 leading-relaxed whitespace-pre-line">{currentPair.reason}</p>
        </div>

        {/* 显示答案按钮 */}
        {!showAnswer && (
          <Button
            onClick={showComparison}
            className="w-full h-12 rounded-2xl border-none text-white font-bold text-base bg-gradient-to-r from-indigo-600 to-violet-600 hover:from-indigo-500 hover:to-violet-500 active:scale-[0.99] shadow-md shadow-indigo-500/20 transition-all duration-200"
          >
            <Search size={16} className="mr-2" /> See the full comparison
          </Button>
        )}

        {/* 详细辨析 */}
        {showAnswer && (
          <>
            <div className="glass-panel rounded-2xl p-4">
              <h4 className="text-sm font-semibold text-slate-800 mb-1.5 flex items-center gap-1.5"><BookOpen size={15} aria-hidden="true" /> The difference</h4>
              <pre className="text-sm text-gray-700 whitespace-pre-wrap font-sans leading-relaxed">
                {currentPair.difference}
              </pre>
            </div>

            {currentPair.examples && (
              <div className="glass-panel rounded-2xl p-4 bg-emerald-50/70">
                <h4 className="text-sm font-semibold text-emerald-800 mb-1.5 flex items-center gap-1.5"><PenLine size={15} aria-hidden="true" /> Example sentences</h4>
                <pre className="text-sm text-gray-700 whitespace-pre-wrap font-sans leading-relaxed">
                  {currentPair.examples}
                </pre>
              </div>
            )}

            {currentPair.tips && (
              <div className="glass-panel rounded-2xl p-4 bg-indigo-50/70">
                <h4 className="text-sm font-semibold text-indigo-800 mb-1.5 flex items-center gap-1.5"><Lightbulb size={15} aria-hidden="true" /> Memory tip</h4>
                <p className="text-sm text-gray-700 leading-relaxed">{currentPair.tips}</p>
              </div>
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

        {/* 难度标识 */}
        <div className="flex items-center justify-center gap-1 text-sm text-slate-600" aria-label={`Difficulty ${currentPair.difficulty_level}`}>
          Difficulty
          {Array.from({ length: currentPair.difficulty_level }, (_, i) => (
            <Star key={i} size={14} className="text-amber-500 fill-amber-400" aria-hidden="true" />
          ))}
        </div>
      </div>
    );
  };

  return (
    <div className="flex items-center justify-center min-h-[100dvh] bg-gray-50">
      <div className="w-full max-w-[430px] h-[100dvh] overflow-hidden modern-gradient-bg relative">
        <div className="h-full pt-[calc(env(safe-area-inset-top)+0.75rem)] flex flex-col relative z-20">
          {/* 顶栏和其他页一样 */}
          <div className="px-5 mb-3">
            <div className="flex items-center justify-between">
              <Button
                variant="ghost"
                // 直接打开这一页（书签、新标签页）时站内没有上一页：回首页，不退出本站
                // 站内后退走 beforePopState，由 useLeaveGuard 问；这里先问，确认过的不再问第二遍
                onClick={() => {
                  if (confirmLeave()) (canGoBackInApp() ? router.back() : router.push('/'));
                }}
                className="h-9 px-3 rounded-xl bg-white/80 hover:bg-white border border-slate-200/70 shadow-sm text-indigo-700 text-sm font-semibold"
              >
                <ArrowLeft size={16} className="mr-1" /> Back
              </Button>
              <h1 className="text-xl font-extrabold text-slate-900 tracking-tight">
                Easily confused
              </h1>
              <div className="w-[76px]" />
            </div>
            {!loading && !error && pairs.length > 0 && (
              <p className="text-sm text-center text-slate-600 font-medium mt-2 tabular-nums">
                Pair {currentIndex + 1} of {pairs.length}
              </p>
            )}
          </div>

          {/* Body */}
          {renderBody()}

          {/* Navigation */}
          {!loading && !error && pairs.length > 0 && (
            <div className="px-5 pt-3 pb-[calc(env(safe-area-inset-bottom)+1rem)] short:pb-[calc(env(safe-area-inset-bottom)+0.75rem)] space-y-2.5 bg-slate-100/95 border-t border-slate-200/70 shadow-[0_-8px_16px_-12px_rgba(15,23,42,0.25)]">
              {fromExercise && (
                // 展开对比之前「See the full comparison」是主按钮，这里是次要的；展开以后它才是主按钮
                <Button
                  onClick={() => {
                    if (confirmLeave()) router.push(afterWordRoute(session));
                  }}
                  className={showAnswer ? 'w-full h-12 rounded-2xl border-none text-white font-bold text-base bg-gradient-to-r from-indigo-600 to-violet-600 hover:from-indigo-500 hover:to-violet-500 active:scale-[0.99] shadow-md shadow-indigo-500/20 transition-all duration-200' : 'w-full h-12 rounded-2xl bg-white/80 hover:bg-white border border-slate-200 text-indigo-700 font-semibold text-base shadow-none'}
                >
                  {session.reviewMode ? 'Done · continue reviewing' : 'Done · see my progress'} <ArrowRight size={16} className="ml-1.5" />
                </Button>
              )}
              <div className="flex gap-3">
                <Button
                  variant="ghost"
                  className="flex-1 h-11 rounded-2xl text-slate-700 bg-white/80 hover:bg-white border border-slate-200/70 disabled:opacity-40 transition-all"
                  onClick={handlePrevious}
                  disabled={currentIndex === 0 || leaving}
                >
                  <ArrowLeft size={16} className="mr-1.5" /> Previous pair
                </Button>
                <Button
                  variant="ghost"
                  className="flex-1 h-11 rounded-2xl text-slate-700 bg-white/80 hover:bg-white border border-slate-200/70 disabled:opacity-40 transition-all"
                  onClick={handleNext}
                  disabled={currentIndex === pairs.length - 1 || leaving}
                >
                  Next pair <ArrowRight size={16} className="ml-1.5" />
                </Button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
