import React, { useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { Key, KeyHint } from '@/components/app/KeyHint';
import { PrimaryButton, SecondaryButton } from '@/components/app/PillButton';
import Screen from '@/components/app/Screen';
import { InfoLine } from '@/components/app/icons';
import AnswerSheet from '@/components/exercise/AnswerSheet';
import FillAnswer from '@/components/exercise/FillAnswer';
import OptionGrid from '@/components/exercise/OptionGrid';
import { wrongOption } from '@/components/exercise/OptionNote';
import PracticeNav from '@/components/exercise/PracticeNav';
import QuestionCard from '@/components/exercise/QuestionCard';
import { ListenStem, MeaningStem } from '@/components/review/ExtraStem';
import { noteText } from '@/components/review/RoundNoteLine';
import type { WordData } from '@/hooks/useWordData';
import { useAnswerKeys } from '@/src/hooks/useAnswerKeys';
import { useClickSettle } from '@/src/hooks/useClickSettle';
import { describeHandwriting, gradeTyped, gradeWritten, needsHanzi, writtenAnswerText } from '@/src/lib/exercise/answers';
import { hasMouse, isDesk, preferredFillMode, rememberFillMode } from '@/src/lib/exercise/fillMode';
import { answerSentence, isHanzi, type FillMode } from '@/src/lib/exercise/questions';
import { loadCharacterData, type Stroke } from '@/src/lib/handwriting';
import type { ReviewQuestion as Question, RoundView } from '@/src/lib/reviewRound';
import type { RoundActions } from '@/src/lib/reviewRound/useReviewRound';
import type { ExerciseQuestionPayload } from '@/src/lib/types';

type QuestionView = Extract<RoundView, { phase: 'question' }>;

/** 正在作答的内容，只属于一道题的一次作答 */
interface Draft {
  /** 哪一步的哪道题 */
  step: string;
  selected: string;
  /** 选好以后又改了几次 */
  hesitations: number;
  text: string;
  strokes: Stroke[];
  /** 手写判错时说清楚差在哪 */
  hint: string | null;
  /** 只打了拼音 */
  needHanzi: boolean;
  /** 笔画数据取不到、判不了手写：这道题改成打字（不改记在本机的选择，下一题照旧手写） */
  writeUnavailable: boolean;
}

const emptyDraft = (step: string): Draft =>
  ({ step, selected: '', hesitations: 0, text: '', strokes: [], hint: null, needHanzi: false, writeUnavailable: false });

/** 滚的是 Screen 中间那一块，不是整页 */
const scrollToTop = () => document.querySelector('[data-screen-scroll]')?.scrollTo(0, 0);

/** 题目卡、结果面板只认练习页的几种题：两种新题的答案都是整个词，照释义题显示（正确的词、拼音、意思、发音） */
const asPractice = (question: Question): ExerciseQuestionPayload =>
  (question.type === 'listen' || question.type === 'meaning' ? { ...question, type: 'definition' } : question as ExerciseQuestionPayload);

/**
 * 混合复习的一道题：作答、第一次选错再选、结果、照着再写。样子和按键都同练习页，用的是同一套组件；
 * 题出哪道、对错怎么记、什么时候重考由 view 和 actions 管，这里只拿着还没交的答案。
 * 答完以前 view.word 不能显示、不能放它的录音：它多半就是答案
 */
export default function ReviewQuestion({ view, actions, word, exitLabel, onExit, notice, onNotice }: {
  view: QuestionView;
  actions: RoundActions;
  /** 词条（搭配、例句的拼音和录音）；没取到时用 view.word 里的拼音和意思 */
  word: WordData | null;
  exitLabel: string;
  onExit: () => void;
  /** 刚换掉一道题时说一声为什么，显示在选项下面 */
  notice: string | null;
  onNotice: (text: string | null) => void;
}) {
  const { question, stage, result, eliminated, progress, repeat } = view;
  // key 的最后两段是第几次交、到了哪一步：同一道题里再选、看结果时，作答还留着
  const step = view.key.split(':').slice(0, -2).join(':');
  const [stored, setDraft] = useState<Draft>(() => emptyDraft(step));
  const draft = stored.step === step ? stored : emptyDraft(step);
  const change = (part: Partial<Draft>) => setDraft(now => ({ ...(now.step === step ? now : emptyDraft(step)), ...part }));

  const revealed = stage === 'result';
  const isFill = question.type === 'fill_word';
  const listening = question.type === 'listen';
  const [preferred, setPreferred] = useState<FillMode>(preferredFillMode);
  const mode: FillMode = draft.writeUnavailable ? 'type' : preferred;
  const writing = isFill && mode === 'write';
  const correct = result?.correct === true;
  // 揭晓以后以交上去的为准
  const selected = revealed && !isFill ? result?.answer ?? '' : draft.selected;
  const practice = asPractice(question);
  const info: WordData = word ?? { characters: [], collocations: [], examples: [], ...view.word, id: view.word.wordId, hanzi: view.word.word } as WordData;
  const sentence = isFill ? answerSentence(practice, word) : null;

  // 正在判手写（第一次要等笔画数据）：锁住作答区，判的是点 Check 时的那一份
  const [grading, setGrading] = useState(false);
  const gradingRef = useRef(false);
  const keyRef = useRef(view.key);
  keyRef.current = view.key;
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const sheetRef = useRef<HTMLDivElement>(null);
  const optionsRef = useRef<HTMLDivElement>(null);
  const againRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const primaryRef = useRef<HTMLButtonElement>(null);
  const audioRef = useRef<HTMLDivElement>(null);

  // 新的一道题从头看
  useEffect(() => {
    scrollToTop();
    actions.track('question_display', 'review', { questionId: question.id, questionType: question.type, questionIndex: progress.at, totalQuestions: progress.total, repeat });
    // 答案字的笔画数据先取着，点 Check 时不用等
    if (isFill) loadCharacterData(question.correctAnswer).catch(() => undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step]);
  // 刚点的选项、按钮不在了，焦点交给结果面板、「再选一个」那句提示：不然有的浏览器收不到按键，读屏器也没有反应。
  // 结果面板比底栏高：矮屏上刚好露出选项，填字题从头看句子
  useEffect(() => {
    if (stage === 'result') {
      sheetRef.current?.focus({ preventScroll: true });
      if (optionsRef.current) optionsRef.current.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      else scrollToTop();
    }
    if (stage === 'again') {
      againRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      againRef.current?.focus({ preventScroll: true });
    }
  }, [step, stage]);
  // 换了一道题、少了几个词：说为什么的那句在选项下面，矮屏上露出来
  const said = stage === 'answer' ? notice ?? (view.note && noteText(view.note)) : null;
  const saidRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (said) saidRef.current?.scrollIntoView({ block: 'nearest' });
  }, [said, step]);
  // 用鼠标的电脑上光标直接在框里；触屏设备不这么做，会突然弹出键盘
  const typing = isFill && !writing && !revealed;
  useEffect(() => {
    if (typing && isDesk() && hasMouse()) inputRef.current?.focus({ preventScroll: true });
  }, [typing, step, stage]);

  const choosing = !isFill && !revealed;
  const choose = (option: string) => {
    if (draft.selected === option) return;
    if (draft.selected) actions.track('answer_change', 'option-change', { questionId: question.id, from: draft.selected, to: option, hesitationCount: draft.hesitations + 1 });
    actions.track('selection_change', 'exercise-option', { oldValue: draft.selected, newValue: option });
    change({ selected: option, hesitations: draft.hesitations + (draft.selected ? 1 : 0) });
  };

  const chooseMode = (next: FillMode) => {
    setPreferred(next);
    rememberFillMode(next);
    change({ writeUnavailable: false, needHanzi: false });
  };
  // 自己点了 Type instead：直接进框里打字，手机上键盘也跟着出来（手机浏览器只认点按当下的聚焦，所以先同步渲染出输入框）
  const typeInstead = () => {
    flushSync(() => chooseMode('type'));
    inputRef.current?.focus();
  };

  const submit = async () => {
    if (revealed || gradingRef.current) return;
    if (!(isFill ? (writing ? draft.strokes.length > 0 : draft.text.trim()) : draft.selected)) return;
    // 只打了拼音：不判分，当场全选，接着打的汉字直接换掉它
    if (isFill && !writing && needsHanzi(draft.text, question.correctAnswer)) {
      change({ needHanzi: true });
      inputRef.current?.focus({ preventScroll: true });
      inputRef.current?.select();
      return;
    }
    actions.track('button_click', 'submit-button', { buttonText: 'CHECK', questionId: question.id });
    onNotice(null);
    // 用时在点 Check 这一刻定下，等笔画数据的时间不算
    const mark = actions.check();
    const { hesitations } = draft;
    let answer = draft.selected;
    let isCorrect: boolean | undefined;
    let hint: string | null = null;
    if (writing) {
      const { key } = view;
      gradingRef.current = true;
      setGrading(true);
      const graded = await gradeWritten(draft.strokes, question.correctAnswer, question.options, () => mountedRef.current && keyRef.current === key);
      gradingRef.current = false;
      if (mountedRef.current) setGrading(false);
      if (graded.status === 'stale') return;
      if (graded.status === 'unavailable') {
        actions.uncheck(mark);
        change({ writeUnavailable: true });
        return;
      }
      answer = writtenAnswerText(graded);
      isCorrect = graded.result.correct;
      hint = isCorrect ? null : describeHandwriting(graded.result);
    } else if (isFill) {
      answer = draft.text.trim();
      isCorrect = gradeTyped(answer, question.correctAnswer, question.options);
    }
    const outcome = actions.answer({ answer, correct: isCorrect, hesitations, mark });
    if (outcome === 'ignored') return;
    // 第一次选错：划掉以后重新选、重新数改了几次
    change(outcome === 'again' ? { selected: '', hesitations: 0 } : { hint });
    actions.track('exercise_submit', 'submit-button', {
      questionId: question.id, questionType: question.type, isCorrect: outcome === 'right', responseTime: mark.seconds,
      hesitationCount: hesitations, selectedAnswer: answer, correctAnswer: question.correctAnswer, copy: stage === 'copy', repeat
    });
  };

  const goOn = () => {
    actions.track('button_click', 'continue-button', { buttonText: 'CONTINUE', questionIndex: progress.at, totalQuestions: progress.total });
    actions.next(view.key);
  };
  const again = () => {
    actions.track('button_click', 'copy-again-button', { buttonText: writing ? 'Write it again' : 'Type it again', questionId: question.id });
    flushSync(() => {
      change({ text: '', strokes: [], hint: null, needHanzi: false, hesitations: 0 });
      actions.writeAgain();
    });
    // 再打一遍：直接进框里（手写时没有输入框，这句不起作用）
    inputRef.current?.focus();
  };

  const played = (id: string) => actions.track('audio_play', id, { audioType: 'exercise-audio', questionId: question.id, questionType: question.type });
  const cannotListen = () => {
    actions.track('button_click', 'cannot-listen-button', { buttonText: 'I can’t listen right now', questionId: question.id });
    actions.cannotListen();
  };
  const audioFailed = () => {
    actions.track('audio_failed', 'listen-question', { questionId: question.id });
    // 声音还没出来就答完了的：题没有换，不能说换了
    if (actions.audioFailed()) onNotice('The recording didn’t play, so here’s another question.');
  };

  // Check 和答完以后的 Continue、Write it again 在底栏同一个位置
  const settle = useClickSettle(revealed);
  useAnswerKeys({
    optionCount: choosing ? question.options.length : 0,
    onChoose: index => {
      const option = question.options[index];
      if (option && !eliminated.includes(option)) choose(option);
    },
    primary: primaryRef,
    // 看词选意思的选项是英文，没有发音：答完按空格听结果面板里的那个（面板上第一个按钮）
    audio: revealed && !isFill && !isHanzi(question.correctAnswer) ? sheetRef : audioRef
  });

  // 填字题答错：先照着再写一遍，也可以直接往下
  const copyFirst = isFill && revealed && !correct;
  const prompt = listening
    ? { title: 'Which word do you hear?', stem: <ListenStem key={step} id={question.id} audio={question.audio ?? ''} buttonRef={revealed ? undefined : audioRef} onPlay={() => played('listen-question')} onFailed={audioFailed} /> }
    : question.type === 'meaning'
      ? { title: 'What does this word mean?', stem: <MeaningStem word={question.question} pinyin={question.pinyin} /> }
      : undefined;

  const saidLine = said && <div ref={saidRef} className="mt-4 short:mt-3 scroll-mb-5"><InfoLine role="status" className="px-1">{said}</InfoLine></div>;

  return (
    <Screen
      wide
      nav={<PracticeNav exitLabel={exitLabel} onExit={onExit} states={progress.states} again={progress.repeat} at={progress.at} total={progress.total} />}
      footer={(
        <>
          {/* 用 onClickCapture，同练习页：防连点那半秒不拦它，没作答时它本来就点不动 */}
          <PrimaryButton
            ref={primaryRef}
            onClickCapture={() => void submit()}
            loading={grading}
            disabled={isFill ? (writing ? draft.strokes.length === 0 : !draft.text.trim()) : !draft.selected}
          >
            Check
          </PrimaryButton>
          <KeyHint>{choosing && <><Key>1</Key> to <Key>{question.options.length}</Key> choose, </>}<Key>Enter</Key> check{listening && <>, <Key>Space</Key> listen</>}</KeyHint>
        </>
      )}
      sheet={revealed && result && (
        <AnswerSheet
          ref={sheetRef}
          question={practice}
          wordLabel={view.word.word}
          word={info}
          definition={view.word.definition}
          correct={correct}
          retried={!result.firstTry}
          streak={view.streak}
          comesBack={result.comesBack}
          wrongPick={isFill ? undefined : correct ? eliminated[0] : selected}
          fill={isFill ? { mode, strokes: draft.strokes, text: draft.text, hint: draft.hint } : undefined}
          onPlay={played}
          action={(
            <>
              {copyFirst ? (
                <div className="flex flex-col gap-2.5 short:gap-2">
                  <PrimaryButton ref={primaryRef} {...settle(again)} data-copy-again="">{writing ? 'Write it again' : 'Type it again'}</PrimaryButton>
                  <SecondaryButton onCard {...settle(goOn)} data-feedback-continue="">Continue</SecondaryButton>
                </div>
              ) : <PrimaryButton ref={primaryRef} {...settle(goOn)} data-feedback-continue="">Continue</PrimaryButton>}
              <KeyHint onCard><Key>Enter</Key> {copyFirst ? (writing ? 'write it again' : 'type it again') : 'continue'}, <Key>Space</Key> listen</KeyHint>
            </>
          )}
        />
      )}
    >
      <QuestionCard
        question={practice}
        word={view.word.word}
        mode={mode}
        revealed={revealed}
        selected={selected}
        copying={stage === 'copy'}
        sentence={sentence}
        sentenceAudioRef={isFill ? audioRef : undefined}
        onPlaySentence={() => played('answer-sentence')}
        prompt={prompt}
      >
        {!isFill ? (
          <>
            <OptionGrid
              options={question.options}
              answer={question.correctAnswer}
              selected={selected}
              eliminated={eliminated}
              revealed={revealed}
              optionAudio={question.optionAudio}
              wrongOf={option => wrongOption(practice, option)}
              onChoose={choose}
              onPlay={index => played(`option-${index}`)}
              gridRef={optionsRef}
              noticeRef={againRef}
              answerAudioRef={revealed ? audioRef : undefined}
            />
            {saidLine}
            {listening && !revealed && (
              <button
                type="button"
                onClick={cannotListen}
                className="mt-3 mx-auto min-h-11 px-4 flex items-center rounded-full text-note font-semibold text-ios-tint hover:text-ios-tint-pressed active:opacity-60 focus:outline-none focus-visible:ring-2 focus-visible:ring-ios-tint"
              >
                I can’t listen right now
              </button>
            )}
          </>
        ) : !revealed && (
          <FillAnswer
            mode={mode}
            strokes={draft.strokes}
            onStrokes={strokes => change({ strokes })}
            text={draft.text}
            onText={text => change({ text, needHanzi: false })}
            onSubmit={() => void submit()}
            onTypeInstead={typeInstead}
            onWriteInstead={() => chooseMode('write')}
            locked={grading}
            needHanzi={draft.needHanzi}
            writeUnavailable={draft.writeUnavailable}
            inputRef={inputRef}
          />
        )}
      </QuestionCard>
      {isFill && saidLine}
    </Screen>
  );
}
