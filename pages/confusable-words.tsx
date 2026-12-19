import React, { useEffect, useRef, useState } from 'react';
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

/**
 * 辨析题：每题选一次，选完即把题号和所选答案交给后端判分记录（不计入论文表 4.2 的复习次数）。
 * 后端按每道题最近一次作答是否都对决定之后还要不要带出这一对；保存失败的题可以重试。
 */
function ContrastQuiz({ pair }: { pair: ConfusablePair }) {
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

  useEffect(() => {
    setPicked({});
    setSaved({});
    setJudged({});
    elapsed.current = {};
    attempts.current = {};
    shownAt.current = activeNow();
  }, [pair.id]);

  if (questions.length === 0) return null;

  const save = async (index: number, option: string) => {
    // 只以这组题的主人身份发：别的标签页换了账号或退出以后，共用的凭证当场就变了，本页的身份要等
    // storage 事件送达才跟上（提示层盖住前还能点）；读不出登录凭证时请求头会退成访客。
    // 当场读共用存储核对，对不上就不发，请刷新
    if (!isIdentityCurrent(ownerUserId)) {
      setSaved(prev => ({ ...prev, [index]: 'switched' }));
      return;
    }
    setSaved(prev => ({ ...prev, [index]: 'saving' }));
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
        setSaved(prev => ({ ...prev, [index]: 'stale' }));
        return;
      }
      // 登录凭证在页面开着时失效了（过期、在别的设备上退出）：重试也一样，要刷新重新登录
      if (resp.status === 401 && result?.code === 'SESSION_EXPIRED') {
        setSaved(prev => ({ ...prev, [index]: 'expired' }));
        return;
      }
      const locked = resp.status === 403 && result?.code === 'CONTRAST_LOCKED';
      const ok = resp.ok && result?.success;
      setSaved(prev => ({ ...prev, [index]: locked ? 'locked' : ok ? 'saved' : 'failed' }));
      if ((ok || locked) && typeof result.is_correct === 'boolean') {
        const answer = typeof result.correct_answer === 'string' ? result.correct_answer : questions[index].correct_answer;
        setJudged(prev => ({ ...prev, [index]: { ok: result.is_correct, answer } }));
      }
    } catch {
      setSaved(prev => ({ ...prev, [index]: 'failed' }));
    }
  };

  const choose = (index: number, option: string) => {
    if (picked[index]) return;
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
  const anyStale = questions.some((_, i) => saved[i] === 'stale');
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
                      disabled={!!choice}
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
                <p className="text-sm mt-1.5 text-amber-700">This question has been updated. Please reload the page.</p>
              )}
              {saved[i] === 'switched' && (
                <p className="text-sm mt-1.5 text-amber-700">
                  You signed in or out in another tab, so this answer wasn&apos;t saved. Reload the page and try again.
                </p>
              )}
              {saved[i] === 'expired' && (
                <p className="text-sm mt-1.5 text-amber-700">
                  Your sign-in has expired, so this answer wasn&apos;t saved. Reload the page, sign in, and try again.
                </p>
              )}
              {saved[i] === 'failed' && (
                <div className="flex items-center gap-2 mt-1.5">
                  <p className="text-sm text-amber-700">Your answer wasn&apos;t saved.</p>
                  <button
                    type="button"
                    onClick={() => save(i, choice)}
                    className="h-9 px-3 rounded-lg text-sm font-semibold text-indigo-700 bg-indigo-50 hover:bg-indigo-100"
                  >
                    Retry
                  </button>
                </div>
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
      {anyStale && (
        <p className="text-sm font-semibold text-amber-700 mt-4">
          Some questions have been updated. Please reload the page to try them again.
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

  const loadConfusablePairs = async () => {
    const seq = ++loadSeq.current;
    const stale = () => seq !== loadSeq.current;
    try {
      setLoading(true);
      const response = await authenticatedFetch('/api/confusable/pairs?limit=20');
      const data = await response.json();
      if (stale()) return;

      if (data.success) {
        // 从练习带入的那一对不一定在列表的前 20 对里：单独取来放在最前面
        const pairId = Number(router.query.pair);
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
        setShowAnswer(idx >= 0 && revisit);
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

  const showComparison = () => {
    setShowAnswer(true);
    if (currentPair) trackEvent('contrast_expand', String(currentPair.id));
  };

  const handleNext = () => {
    if (currentIndex < pairs.length - 1) {
      setCurrentIndex(currentIndex + 1);
      setShowAnswer(false);
    }
  };

  const handlePrevious = () => {
    if (currentIndex > 0) {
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
            onClick={loadConfusablePairs}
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

            <ContrastQuiz key={`${userId}-${currentPair.id}`} pair={currentPair} />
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
                onClick={() => (canGoBackInApp() ? router.back() : router.push('/'))}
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
                  onClick={() => router.push(afterWordRoute(session))}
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
                  disabled={currentIndex === 0}
                >
                  <ArrowLeft size={16} className="mr-1.5" /> Previous pair
                </Button>
                <Button
                  variant="ghost"
                  className="flex-1 h-11 rounded-2xl text-slate-700 bg-white/80 hover:bg-white border border-slate-200/70 disabled:opacity-40 transition-all"
                  onClick={handleNext}
                  disabled={currentIndex === pairs.length - 1}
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
