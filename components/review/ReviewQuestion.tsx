import React, { useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { Key, KeyHint } from '@/components/app/KeyHint';
import { PrimaryButton, SecondaryButton, TextButton } from '@/components/app/PillButton';
import Screen from '@/components/app/Screen';
import { InfoLine } from '@/components/app/icons';
import AnswerSheet from '@/components/exercise/AnswerSheet';
import FillAnswer from '@/components/exercise/FillAnswer';
import OptionGrid from '@/components/exercise/OptionGrid';
import { wrongOption } from '@/components/exercise/OptionNote';
import OrderCard from '@/components/exercise/OrderCard';
import PartQuestion, { wrongPart } from '@/components/exercise/PartQuestion';
import { usePartData } from '@/components/exercise/PartStem';
import PracticeNav from '@/components/exercise/PracticeNav';
import QuestionCard from '@/components/exercise/QuestionCard';
import WholeWordAnswer, { type TypedNotice } from '@/components/exercise/WholeWordAnswer';
import { ListenStem, MeaningStem } from '@/components/review/ExtraStem';
import { noteText } from '@/components/review/RoundNoteLine';
import type { WordData } from '@/hooks/useWordData';
import { useAnswerKeys } from '@/src/hooks/useAnswerKeys';
import { useClickSettle } from '@/src/hooks/useClickSettle';
import { hasCharacterNotes } from '@/src/hooks/useLearningNavigation';
import { describeHandwriting, gradeTyped, gradeWritten, needsHanzi, prefetchWriting, SHOWN_ANSWER, writtenAnswerText, type WrittenGrade } from '@/src/lib/exercise/answers';
import { hasMouse, isDesk, preferredFillMode, rememberFillMode } from '@/src/lib/exercise/fillMode';
import { asksForPart, asPractice, choicesOf, fillPinyin, isBeginnerQuestion } from '@/src/lib/exercise/kinds';
import { arrangedTiles, orderText, placeTile, takeLast, type Slot } from '@/src/lib/exercise/order';
import { answerSentence, isHanzi, sentenceToSay, type FillMode } from '@/src/lib/exercise/questions';
import type { WroteInstead } from '@/src/lib/exercise/soundAlikes';
import { firstCharacter, gradeWholeWord, isWholeWord } from '@/src/lib/exercise/upper';
import type { Stroke } from '@/src/lib/handwriting';
import type { RoundView } from '@/src/lib/reviewRound';
import type { RoundActions } from '@/src/lib/reviewRound/useReviewRound';
import { notesFrom } from '@/src/lib/wordNotes';

type QuestionView = Extract<RoundView, { phase: 'question' }>;

/** 正在作答的内容，只属于一道题的一次作答 */
interface Draft {
  /** 哪一步的哪道题 */
  step: string;
  selected: string;
  /** 连词成句：排好的词块（options 里的第几块），和中间拿走留下的空位 */
  placed: Slot[];
  /** 选好以后又改了几次 */
  hesitations: number;
  text: string;
  strokes: Stroke[];
  /** 手写判错时说清楚差在哪 */
  hint: string | null;
  /** 写成了读音相同的另一个字 */
  instead: WroteInstead | null;
  /** 只打了拼音 */
  needHanzi: boolean;
  /** 打整词：打的不能交（也说得通的另一个词、只有拼音）时说的那句话 */
  typedNotice: TypedNotice;
  /** 只管这一道的作答方式，不改记在本机的选择：补部件改成手写，判不了手写改成打字。空：照本机记的 */
  mode: FillMode | null;
  /** 笔画数据取不到、判不了手写：说明为什么改成打字 */
  writeUnavailable: boolean;
  /** 补部件的字形题改成了手写：学习者自己改的，或者部件画不出来（只管这一道） */
  writeInstead: boolean;
}

const emptyDraft = (step: string): Draft =>
  ({ step, selected: '', placed: [], hesitations: 0, text: '', strokes: [], hint: null, instead: null, needHanzi: false, typedNotice: null, mode: null, writeUnavailable: false, writeInstead: false });

/** 滚的是 Screen 中间那一块，不是整页 */
const scrollToTop = () => document.querySelector('[data-screen-scroll]')?.scrollTo(0, 0);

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
  // 补部件：单独的题，和一、二级先补部件的字形题（可以改成手写）
  const asPart = asksForPart(question, draft.writeInstead);
  const ordering = question.order;
  const isFill = question.type === 'fill_word' && !asPart;
  const listening = question.type === 'listen';
  const beginner = isBeginnerQuestion(question);
  // 这一次打开里自己选的；没选过按本机记的、按设备
  const [preferred, setPreferred] = useState<FillMode | null>(null);
  // 五级的打整词：只能打字，没有「改成手写」
  const wholeWord = isWholeWord(question);
  const mode: FillMode = wholeWord ? 'type' : draft.mode ?? preferred ?? preferredFillMode(beginner);
  const writing = isFill && mode === 'write';
  const correct = result?.correct === true;
  // 揭晓以后以交上去的为准
  const selected = revealed && !isFill ? result?.answer ?? '' : draft.selected;
  const practice = asPractice(question, draft.writeInstead);
  const wrote = orderText((ordering && arrangedTiles(draft.placed, question.options)) || []);
  const parts = usePartData(asPart ? question.part : undefined);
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
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step]);
  // 手写要用的笔画先取着；补部件改成手写的也是
  useEffect(() => {
    if (isFill && !wholeWord) prefetchWriting(question);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step, isFill]);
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

  // 部件还没画出来：不能选
  const choosing = !isFill && !revealed && (!asPart || parts.data !== null);
  const choose = (option: string) => {
    if (draft.selected === option) return;
    if (draft.selected) actions.track('answer_change', 'option-change', { questionId: question.id, from: draft.selected, to: option, hesitationCount: draft.hesitations + 1 });
    actions.track('selection_change', 'exercise-option', { oldValue: draft.selected, newValue: option });
    change({ selected: option, hesitations: draft.hesitations + (draft.selected ? 1 : 0) });
  };

  const chooseMode = (next: FillMode) => {
    setPreferred(next);
    rememberFillMode(next);
    change({ mode: null, writeUnavailable: false, needHanzi: false });
  };
  // 自己点了 Type instead：直接进框里打字，手机上键盘也跟着出来（手机浏览器只认点按当下的聚焦，所以先同步渲染出输入框）
  const typeInstead = () => {
    flushSync(() => chooseMode('type'));
    inputRef.current?.focus();
  };

  const answered = isFill ? (writing ? draft.strokes.length > 0 : Boolean(draft.text.trim()))
    : ordering ? wrote !== '' && !eliminated.includes(wrote) : Boolean(draft.selected);
  const submit = async () => {
    if (revealed || gradingRef.current) return;
    if (!answered) return;
    // 只打了拼音：不判分，当场全选，接着打的汉字直接换掉它
    // 打整词打成也说得通的另一个词：清空、请他换一个，不交、不算错；只打了拼音的同下
    if (wholeWord) {
      const verdict = gradeWholeWord(draft.text, question);
      if (verdict === 'empty') return;
      if (verdict === 'also' || verdict === 'pinyin') {
        if (verdict === 'also') actions.track('also_right', 'fill-input', { questionId: question.id, answer: draft.text.trim() });
        change({ typedNotice: verdict, ...(verdict === 'also' ? { text: '' } : {}) });
        inputRef.current?.focus({ preventScroll: true });
        if (verdict === 'pinyin') inputRef.current?.select();
        return;
      }
    }
    if (isFill && !writing && !wholeWord && needsHanzi(draft.text, question.correctAnswer)) {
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
    let answer = ordering ? wrote : draft.selected;
    let isCorrect: boolean | undefined;
    let hint: string | null = null;
    let instead: WroteInstead | null = null;
    if (writing) {
      const { key } = view;
      gradingRef.current = true;
      setGrading(true);
      let graded: WrittenGrade;
      try {
        graded = await gradeWritten(draft.strokes, question.correctAnswer, question.options, () => mountedRef.current && keyRef.current === key, fillPinyin(question));
      } finally {
        gradingRef.current = false;
        if (mountedRef.current) setGrading(false);
      }
      if (graded.status === 'stale') return;
      if (graded.status === 'unavailable') {
        actions.uncheck(mark);
        change({ mode: 'type', writeUnavailable: true });
        return;
      }
      answer = writtenAnswerText(graded);
      isCorrect = graded.result.correct;
      hint = isCorrect ? null : describeHandwriting(graded.result);
      ({ instead } = graded);
    } else if (isFill) {
      answer = draft.text.trim();
      isCorrect = wholeWord ? undefined : gradeTyped(answer, question.correctAnswer, question.options);
    }
    const outcome = actions.answer({ answer, correct: isCorrect, byPart: asPart, hesitations, mark });
    if (outcome === 'ignored') return;
    // 第一次选错：划掉以后重新选、重新数改了几次。连词成句排错的留在原处，自己改
    change(outcome === 'again' ? { selected: '', hesitations: 0 } : { hint, instead });
    actions.track('exercise_submit', 'submit-button', {
      questionId: question.id, questionType: question.type, isCorrect: outcome === 'right', responseTime: mark.seconds,
      hesitationCount: hesitations, selectedAnswer: answer, correctAnswer: question.correctAnswer, copy: stage === 'copy', repeat
    });
  };

  /** 想不起来怎么写：按没写出来记一次错（一轮最后会再考），不看结果，直接照着写一遍 */
  const showMe = () => {
    if (revealed || gradingRef.current) return;
    actions.track('button_click', 'show-me-button', { buttonText: 'Show me', questionId: question.id });
    onNotice(null);
    const mark = actions.check();
    flushSync(() => {
      if (actions.answer({ answer: SHOWN_ANSWER, correct: false, hesitations: draft.hesitations, mark }) === 'ignored') return;
      change({ strokes: [], hint: null, instead: null, hesitations: 0 });
      actions.writeAgain();
    });
    actions.track('exercise_submit', 'show-me-button', {
      questionId: question.id, questionType: question.type, isCorrect: false, responseTime: mark.seconds,
      hesitationCount: draft.hesitations, selectedAnswer: SHOWN_ANSWER, correctAnswer: question.correctAnswer, copy: false, repeat
    });
  };

  const goOn = () => {
    actions.track('button_click', 'continue-button', { buttonText: 'CONTINUE', questionIndex: progress.at, totalQuestions: progress.total });
    actions.next(view.key);
  };
  const again = () => {
    actions.track('button_click', 'copy-again-button', { buttonText: writing ? 'Write it again' : 'Type it again', questionId: question.id });
    flushSync(() => {
      change({ text: '', strokes: [], hint: null, instead: null, needHanzi: false, typedNotice: null, hesitations: 0 });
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
    if (actions.cannotAsk()) onNotice('The recording didn’t play, so here’s another question.');
  };
  /** 笔画取不到，部件画不出来：字形题改成手写，单独的补部件题换一道 */
  const partFailed = () => {
    actions.track('part_failed', 'part-question', { questionId: question.id });
    if (question.type === 'fill_word') {
      change({ writeInstead: true, mode: 'write', selected: '' });
      onNotice('The parts didn’t load, so write it instead.');
    } else if (actions.cannotAsk()) onNotice('That question didn’t load, so here’s another one.');
  };

  // Check 和答完以后的 Continue、Write it again 在底栏同一个位置
  const settle = useClickSettle(revealed);
  const choices = choicesOf(question);
  useAnswerKeys({
    optionCount: choosing ? choices.length : 0,
    onChoose: index => {
      const option = choices[index];
      if (ordering) {
        change({ placed: placeTile(draft.placed, index) });
      } else if (option && !eliminated.includes(option)) choose(option);
    },
    onBack: ordering && choosing ? () => change({ placed: takeLast(draft.placed) }) : undefined,
    primary: primaryRef,
    // 看词选意思的选项是英文，部件、词块没有发音：答完按空格听结果面板里的那个（面板上第一个按钮）
    audio: revealed && !isFill && (asPart || ordering || !isHanzi(question.correctAnswer)) ? sheetRef : audioRef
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
            disabled={!answered}
          >
            Check
          </PrimaryButton>
          <KeyHint>{choosing && <><Key>1</Key> to <Key>{choices.length}</Key> choose, </>}{ordering && <><Key>⌫</Key> undo, </>}<Key>Enter</Key> check{listening && <>, <Key>Space</Key> listen</>}</KeyHint>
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
          wrongPick={isFill || ordering ? undefined : correct ? eliminated[0] : selected}
          {...(asPart ? { about: question.part?.note, wrongOne: question.part && wrongPart(question.part, correct ? eliminated[0] : selected, parts.data) } : {})}
          whole={sentenceToSay(question, wrote)}
          speak={asPart || Boolean(ordering)}
          fill={isFill ? { mode, strokes: draft.strokes, text: draft.text, hint: draft.hint, instead: draft.instead } : undefined}
          notes={notesFrom(word?.notes, view.word.notes)}
          onPlay={played}
          action={(
            <>
              {copyFirst ? (
                <div className="flex flex-col gap-2.5 short:gap-2 short:narrow:flex-row-reverse short:narrow:[&>button]:px-2">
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
      {asPart && question.part ? (
        <PartQuestion
          key={step}
          question={{ ...question, part: question.part }}
          parts={parts}
          word={view.word.word}
          pinyin={view.word.pinyin}
          definition={view.word.definition}
          selected={selected}
          eliminated={eliminated}
          revealed={revealed}
          correct={correct}
          onChoose={choose}
          onUnavailable={partFailed}
          onWriteInstead={question.type === 'fill_word' ? () => {
            actions.track('button_click', 'write-instead-button', { buttonText: 'Write it instead', questionId: question.id });
            change({ writeInstead: true, mode: 'write', selected: '' });
          } : undefined}
          gridRef={optionsRef}
          noticeRef={againRef}
        >
          {saidLine}
        </PartQuestion>
      ) : ordering ? (
        <OrderCard
          key={step}
          puzzle={ordering}
          tiles={question.options}
          placed={draft.placed}
          onPlace={placed => change({ placed })}
          wrongAnswer={eliminated[0]?.split(' ') ?? null}
          revealed={revealed}
          correct={correct}
          checkRef={primaryRef}
          lineRef={optionsRef}
          onPlay={() => played('order-hint')}
        >
          {saidLine}
        </OrderCard>
      ) : (
        <QuestionCard
          question={practice}
          word={view.word.word}
          mode={mode}
          revealed={revealed}
          selected={selected}
          beginner={beginner || info.characters.some(hasCharacterNotes)}
          copying={stage === 'copy'}
          copyPinyin={view.word.pinyin}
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
                <TextButton onClick={cannotListen}>I can’t listen right now</TextButton>
              )}
            </>
          ) : !revealed && (wholeWord ? (
            <WholeWordAnswer
              text={draft.text}
              onText={text => change({ text, typedNotice: null })}
              onSubmit={() => void submit()}
              notice={draft.typedNotice}
              hint={view.hinted && stage !== 'copy' ? firstCharacter(question) : null}
              onShowHint={stage === 'copy' ? undefined : () => {
                actions.track('button_click', 'show-hint-button', { buttonText: 'Show the first character', questionId: question.id });
                actions.showHint();
                inputRef.current?.focus({ preventScroll: true });
              }}
              inputRef={inputRef}
            />
          ) : (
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
              onShowMe={beginner && stage !== 'copy' ? showMe : undefined}
              beginner={beginner}
            />
          ))}
        </QuestionCard>
      )}
      {isFill && saidLine}
    </Screen>
  );
}
