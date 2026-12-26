import { useEffect, useRef, useState, type ComponentRef } from 'react';
import { Keyboard, ScrollView, StyleSheet, TextInput, View } from 'react-native';
import AgainOrContinue from '@/components/exercise/AgainOrContinue';
import AnswerSheet from '@/components/exercise/AnswerSheet';
import FillAnswer from '@/components/exercise/FillAnswer';
import OptionGrid from '@/components/exercise/OptionGrid';
import { wrongOption } from '@/components/exercise/OptionNote';
import OrderCard from '@/components/exercise/OrderCard';
import PartQuestion, { wrongPart } from '@/components/exercise/PartQuestion';
import { usePartData } from '@/components/exercise/PartStem';
import PracticeNav from '@/components/exercise/PracticeNav';
import QuestionCard from '@/components/exercise/QuestionCard';
import TextButton from '@/components/exercise/TextButton';
import { useShowWhole } from '@/components/exercise/useShowWhole';
import { InfoLine } from '@/components/NoticeLine';
import PrimaryButton from '@/components/PrimaryButton';
import { ListenStem, MeaningStem } from '@/components/review/ExtraStem';
import { noteText } from '@/components/review/RoundNoteLine';
import Screen from '@/components/Screen';
import { useTapSettle } from '@/hooks/useTapSettle';
import { useLatestState } from '@/hooks/useLatestState';
import { penSettled } from '@/components/HandwritingPad';
import { hasCharacterNotes } from '@/hooks/useLearningNavigation';
import type { WordData } from '@/hooks/useWordData';
import { describeHandwriting, gradeTyped, gradeWritten, needsHanzi, prefetchWriting, SHOWN_ANSWER, writtenAnswerText, type WrittenGrade } from '@/lib/exercise/answers';
import { asksForPart, asPractice, fillPinyin, isBeginnerQuestion } from '@/lib/exercise/kinds';
import { arrangedTiles, orderText, type Slot } from '@/lib/exercise/order';
import { answerSentence, sentenceToSay, type FillMode } from '@/lib/exercise/questions';
import type { WroteInstead } from '@/lib/exercise/soundAlikes';
import { isExpiredPromptVisible } from '@/lib/expiredPrompt';
import type { Stroke } from '@/lib/handwriting';
import { hapticError, hapticSuccess, hapticWarning } from '@/lib/haptics';
import type { RoundView } from '@/lib/reviewRound';
import { noteReviewActivity } from '@/lib/reviewRound/page';
import type { RoundActions } from '@/lib/reviewRound/useReviewRound';
import { useScreenClass } from '@/theme';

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
  /** 写成了读音相同、样子相近的另一个字 */
  instead: WroteInstead | null;
  /** 只打了拼音 */
  needHanzi: boolean;
  /** 只管这一道的作答方式，不改自己选过的：补部件改成手写，判不了手写改成打字。空：照自己选的 */
  mode: FillMode | null;
  /** 笔画数据取不到、判不了手写：说明为什么改成打字 */
  writeUnavailable: boolean;
  /** 补部件的字形题改成了手写：学习者自己改的，或者部件画不出来（只管这一道） */
  writeInstead: boolean;
}

const emptyDraft = (step: string): Draft =>
  ({ step, selected: '', placed: [], hesitations: 0, text: '', strokes: [], hint: null, instead: null, needHanzi: false, mode: null, writeUnavailable: false, writeInstead: false });

/**
 * 混合复习的一道题（同网页 ReviewQuestion）：作答、第一次选错再选、结果、照着再写。样子和手感都同练习页，用的是同一套组件；
 * 题出哪道、对错怎么记、什么时候重考由 view 和 actions 管，这里只拿着还没交的答案。
 * 答完以前 view.word 不能显示、不能放它的录音：它多半就是答案
 */
export default function ReviewQuestion({ view, actions, word, fillMode, onFillMode, exitLabel, onExit, notice, onNotice }: {
  view: QuestionView;
  actions: RoundActions;
  /** 词条（搭配、例句的拼音和录音）；没取到时用 view.word 里的拼音和意思 */
  word: WordData | null;
  /** 填字题用手写还是打字：自己换过的，后面的题照旧 */
  fillMode: FillMode;
  onFillMode: (mode: FillMode) => void;
  exitLabel: string;
  onExit: () => void;
  /** 刚换掉一道题时说一声为什么，显示在选项下面 */
  notice: string | null;
  onNotice: (text: string | null) => void;
}) {
  const { short } = useScreenClass();
  const { question, stage, result, eliminated, progress, repeat } = view;
  // key 的最后两段是第几次交、到了哪一步：同一道题里再选、看结果时，作答还留着
  const step = view.key.split(':').slice(0, -2).join(':');
  // 点 Check、改选、撤销时用 latest() 读当时最新的，不用画出来的 draft（见 useLatestState）
  const [stored, setDraft, storedRef] = useLatestState<Draft>(() => emptyDraft(step));
  const ofThisStep = (kept: Draft) => (kept.step === step ? kept : emptyDraft(step));
  const draft = ofThisStep(stored);
  const latest = () => ofThisStep(storedRef.current);
  const change = (part: Partial<Draft>) => setDraft(now => ({ ...ofThisStep(now), ...part }));

  const revealed = stage === 'result';
  // 补部件：单独的题，和一、二级先补部件的字形题（可以改成手写）
  const asPart = asksForPart(question, draft.writeInstead);
  const ordering = question.order;
  const isFill = question.type === 'fill_word' && !asPart;
  const listening = question.type === 'listen';
  const beginner = isBeginnerQuestion(question);
  const mode: FillMode = draft.mode ?? fillMode;
  const writing = isFill && mode === 'write';
  const writingRef = useRef(writing);
  writingRef.current = writing;
  const correct = result?.correct === true;
  // 揭晓以后以交上去的为准
  const selected = revealed && !isFill ? result?.answer ?? '' : draft.selected;
  /** 连词成句排好的一整句；还没排完、中间有空位时是空的 */
  const arranged = (placed: Slot[]) => orderText((ordering && arrangedTiles(placed, question.options)) || []);
  const wrote = arranged(draft.placed);
  const hasAnswer = isFill ? (writing ? draft.strokes.length > 0 : draft.text.trim().length > 0)
    : ordering ? wrote !== '' && !eliminated.includes(wrote) : draft.selected.length > 0;
  const practice = asPractice(question, draft.writeInstead);
  const parts = usePartData(asPart ? question.part : undefined);
  const info: WordData = word ?? { characters: [], collocations: [], examples: [], ...view.word, id: view.word.wordId, hanzi: view.word.word } as WordData;

  // 正在判手写（第一次要等笔画数据）：锁住作答区，判的是点 Check 时的那一份
  const [grading, setGrading] = useState(false);
  const gradingRef = useRef(false);
  /** 正在判，或者这一步已经过去了（判完了、换了一道），屏幕还没画出来：作答不能再改、不能再交 */
  const isLocked = () => gradingRef.current || actions.check().key !== view.key;
  /** 点了 Check，正等着排在后面的笔画进来（见 penSettled） */
  const settlingRef = useRef(false);
  const acceptsPen = () => settlingRef.current || !isLocked();
  const keyRef = useRef(view.key);
  keyRef.current = view.key;
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const scrollRef = useRef<ComponentRef<typeof ScrollView>>(null);
  const scrollYRef = useRef(0);
  const optionsRef = useRef<ComponentRef<typeof View>>(null);
  const padRef = useRef<ComponentRef<typeof View>>(null);
  const inputRef = useRef<ComponentRef<typeof TextInput>>(null);
  // 手指在手写格上时外面不滚动
  const [penDown, setPenDown, penDownRef] = useLatestState(false);
  const [inputFocused, setInputFocused] = useState(false);
  // 自己点了 Type instead、Type it again：输入框一出来就弹出键盘。只管这一次，下一题不自己弹
  const [openKeyboard, setOpenKeyboard] = useState(false);

  // 新的一道题从头看
  useEffect(() => {
    scrollRef.current?.scrollTo({ y: 0, animated: false });
    setPenDown(false);
    actions.track('question_display', 'review', { questionId: question.id, questionType: question.type, questionIndex: progress.at, totalQuestions: progress.total, repeat });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step]);
  // 手写要用的笔画先取着，点 Check 时不用等。补部件改成手写时再取一次：刚才没取到的重新取
  useEffect(() => {
    if (question.type === 'fill_word') prefetchWriting(question);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step, isFill]);
  // 一、二级写字题上面多一行英文、下面多一个「Show me」：矮屏上滚到手写格露全
  useShowWhole(padRef, scrollRef, beginner && writing && !revealed ? `${step}:${stage}` : null);
  // 填字题答完：作答区收起，题目回到顶上，看得到填好的整句（选择题滚到哪由 AnswerSheet 定）
  useEffect(() => {
    if (revealed && isFill) scrollRef.current?.scrollTo({ y: 0, animated: false });
  }, [revealed, isFill]);
  // 打字时键盘弹出来、内容区变矮：滚到底让整个输入框露出来（同练习页）
  useEffect(() => {
    if (!inputFocused) return;
    const sub = Keyboard.addListener('keyboardDidShow', () => scrollRef.current?.scrollToEnd({ animated: true }));
    return () => sub.remove();
  }, [inputFocused]);

  // 换了一道题、少了几个词：说为什么的那句在选项下面
  const said = stage === 'answer' ? notice ?? (view.note && noteText(view.note)) : null;

  const choose = (option: string) => {
    const now = latest();
    // 手指按着的时候那一项刚被划掉：抬手时按钮不看自己停用了没有，在这里挡住
    if (now.selected === option || eliminated.includes(option) || isLocked()) return;
    // 改成手写以后才处理到的：那时已经没有部件可选
    if (asPart && now.writeInstead) return;
    if (now.selected) actions.track('answer_change', 'option-change', { questionId: question.id, from: now.selected, to: option, hesitationCount: now.hesitations + 1 });
    actions.track('selection_change', 'exercise-option', { oldValue: now.selected, newValue: option });
    change({ selected: option, hesitations: now.hesitations + (now.selected ? 1 : 0) });
  };

  const submit = async () => {
    // 登录失效提示开着（键盘的 Done、读屏还能点到底下）：先等学习者在提示里选
    if (revealed || isLocked() || isExpiredPromptVisible()) return;
    // 刚换了输入方式、屏幕还没画出来：这一下点的是换之前的，不能拿另一份草稿去判
    if (isFill && writingRef.current !== writing) return;
    // 点下去的这一刻是什么就交什么
    const now = latest();
    const write = writing;
    // 正写着的那一笔也算写了：手机忙的时候「抬笔」排在这一下后面
    const tiles = arranged(now.placed);
    if (!(isFill ? (write ? now.strokes.length > 0 || penDownRef.current : now.text.trim())
      : ordering ? tiles !== '' && !eliminated.includes(tiles) : now.selected)) return;
    // 只打了拼音，或者汉字里还夹着拼音：不判分，提示要打汉字，选中打错的，直接打汉字就换掉它
    if (isFill && !write && needsHanzi(now.text, question.correctAnswer)) {
      hapticWarning();
      change({ needHanzi: true });
      inputRef.current?.setSelection(0, now.text.length);
      return;
    }
    actions.track('button_click', 'submit-button', { buttonText: 'CHECK', questionId: question.id });
    onNotice(null);
    // 用时在点 Check 这一刻定下，等笔画数据的时间不算
    const mark = actions.check();
    const { hesitations } = now;
    let answer = ordering ? tiles : now.selected;
    let isCorrect: boolean | undefined;
    let hint: string | null = null;
    let instead: WroteInstead | null = null;
    if (write) {
      const { key } = view;
      const here = () => mountedRef.current && keyRef.current === key;
      gradingRef.current = true;
      setGrading(true);
      settlingRef.current = true;
      await penSettled();
      settlingRef.current = false;
      const { strokes } = latest();
      // 只有正写着的那一笔，又没写成（被系统打断）：当没点。判的时候出了错同判不了：不锁住 Check，改成打字
      const graded = strokes.length > 0 && here()
        ? await gradeWritten(strokes, question.correctAnswer, question.options, here, fillPinyin(question))
          .catch((): WrittenGrade => ({ status: here() ? 'unavailable' : 'stale' }))
        : { status: 'stale' as const };
      gradingRef.current = false;
      if (mountedRef.current) setGrading(false);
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
      answer = now.text.trim();
      isCorrect = gradeTyped(answer, question.correctAnswer, question.options);
    }
    const outcome = actions.answer({ answer, correct: isCorrect, byPart: asPart, hesitations, mark });
    if (outcome === 'ignored') return;
    if (outcome === 'right') hapticSuccess();
    else if (outcome === 'again') hapticWarning();
    else hapticError();
    // 第一次选错：划掉以后重新选、重新数改了几次。连词成句排错的留在原处，自己改
    change(outcome === 'again' ? { selected: '', hesitations: 0 } : { hint, instead });
    actions.track('exercise_submit', 'submit-button', {
      questionId: question.id, questionType: question.type, isCorrect: outcome === 'right', responseTime: mark.seconds,
      hesitationCount: hesitations, selectedAnswer: answer, correctAnswer: question.correctAnswer, copy: stage === 'copy', repeat,
    });
  };

  /** 想不起来怎么写：按没写出来记一次错（一轮最后会再考），不看结果，直接照着写一遍 */
  const showMe = async () => {
    if (revealed || stage === 'copy' || isLocked() || isExpiredPromptVisible()) return;
    actions.track('button_click', 'show-me-button', { buttonText: 'Show me', questionId: question.id });
    onNotice(null);
    const mark = actions.check();
    const { hesitations } = latest();
    const { key } = view;
    // 「抬笔」还排在后面的那一笔先落定，再一起擦掉：不留到照着写的那一张上
    gradingRef.current = true;
    settlingRef.current = true;
    await penSettled();
    settlingRef.current = false;
    gradingRef.current = false;
    if (!mountedRef.current || keyRef.current !== key) return;
    if (actions.answer({ answer: SHOWN_ANSWER, correct: false, hesitations, mark }) === 'ignored') return;
    change({ strokes: [], hint: null, instead: null, hesitations: 0 });
    // 记错和换成照着写在同一次更新里：结果面板不闪一下
    actions.writeAgain();
    actions.track('exercise_submit', 'show-me-button', {
      questionId: question.id, questionType: question.type, isCorrect: false, responseTime: mark.seconds,
      hesitationCount: hesitations, selectedAnswer: SHOWN_ANSWER, correctAnswer: question.correctAnswer, copy: false, repeat,
    });
  };

  const goOn = () => {
    actions.track('button_click', 'continue-button', { buttonText: 'CONTINUE', questionIndex: progress.at, totalQuestions: progress.total });
    actions.next(view.key);
  };
  const again = () => {
    actions.track('button_click', 'copy-again-button', { buttonText: writing ? 'Write it again' : 'Type it again', questionId: question.id });
    change({ text: '', strokes: [], hint: null, instead: null, needHanzi: false, hesitations: 0 });
    // 再打一遍：键盘直接出来
    setInputFocused(false);
    setOpenKeyboard(!writing);
    actions.writeAgain();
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
  const writeInstead = () => {
    writingRef.current = true;
    change({ writeInstead: true, mode: 'write', selected: '' });
  };
  /** 笔画取不到，部件画不出来：字形题改成手写，单独的补部件题换一道 */
  const partFailed = () => {
    actions.track('part_failed', 'part-question', { questionId: question.id });
    if (question.type === 'fill_word') {
      writeInstead();
      onNotice('The parts didn’t load, so write it instead.');
    } else if (actions.cannotAsk()) onNotice('That question didn’t load, so here’s another one.');
  };

  // Check 和答完以后的 Continue、Write it again 在底栏同一个位置
  const settle = useTapSettle(revealed);
  // 填字题答错：先照着再写一遍，也可以直接往下
  const copyFirst = isFill && !correct;
  const prompt = listening
    ? { title: 'Which word do you hear?', stem: <ListenStem key={step} id={question.id} audio={question.audio ?? ''} onPlay={() => played('listen-question')} onFailed={audioFailed} /> }
    : question.type === 'meaning'
      ? { title: 'What does this word mean?', stem: <MeaningStem word={question.question} pinyin={question.pinyin} /> }
      : undefined;
  const saidLine = said ? <InfoLine style={[styles.said, short && styles.saidShort]}>{said}</InfoLine> : null;

  // 连词成句挪词块时页面高矮也会变：下面那几行只在刚出来时滚下去一次，挪词块不跟着滚
  const scrolledFor = useRef('');

  return (
    <Screen
      nav={<PracticeNav exitLabel={exitLabel} onExit={onExit} states={progress.states} again={progress.repeat} at={progress.at} total={progress.total} />}
      keyboard
      scrollRef={scrollRef}
      scroll={{
        keyboardShouldPersistTaps: 'handled',
        scrollEnabled: !penDown,
        onScroll: event => {
          scrollYRef.current = event.nativeEvent.contentOffset.y;
        },
        // 选项下面多出一行（再选一个、要打汉字、为什么换了题）：滚到底让它露出来
        onContentSizeChange: () => {
          if (ordering) {
            const now = `${view.key}:${said ?? ''}`;
            if (scrolledFor.current === now) return;
            scrolledFor.current = now;
          }
          if (stage === 'again' || (draft.needHanzi && !revealed) || said) scrollRef.current?.scrollToEnd({ animated: true });
        },
      }}
      footer={(
        <PrimaryButton
          title="Check"
          onPress={() => void submit()}
          loading={grading}
          disabled={!hasAnswer}
          decides
        />
      )}
      sheet={revealed && result && (
        <AnswerSheet
          question={practice}
          wordLabel={view.word.word}
          word={info}
          definition={view.word.definition}
          correct={correct}
          retried={!result.firstTry}
          streak={view.streak}
          comesBack={result.comesBack}
          wrongPick={isFill || ordering ? undefined : correct ? eliminated[0] : selected}
          {...(asPart && question.part ? { about: question.part.note, wrongOne: wrongPart(question.part, correct ? eliminated[0] : selected, parts.data) } : {})}
          whole={sentenceToSay(question, wrote)}
          speak={asPart || Boolean(ordering)}
          fill={isFill ? { mode, strokes: draft.strokes, text: draft.text, hint: draft.hint, instead: draft.instead } : undefined}
          clearOf={isFill ? undefined : optionsRef}
          onCovered={by => scrollRef.current?.scrollTo({ y: scrollYRef.current + by, animated: true })}
          onPlay={played}
          action={copyFirst ? <AgainOrContinue typing={!writing} onAgain={settle(again)} onContinue={settle(goOn)} /> : <PrimaryButton title="Continue" onPress={settle(goOn)} />}
        />
      )}
    >
      {asPart && question.part ? (
        <PartQuestion
          key={step}
          ref={optionsRef}
          turn={step}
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
            if (isLocked()) return;
            actions.track('button_click', 'write-instead-button', { buttonText: 'Write it instead', questionId: question.id });
            writeInstead();
          } : undefined}
        >
          {saidLine}
        </PartQuestion>
      ) : ordering ? (
        <OrderCard
          key={step}
          turn={step}
          puzzle={ordering}
          tiles={question.options}
          placed={draft.placed}
          onPlace={update => {
            // 已经交了的那一份不再变
            if (!isLocked()) change({ placed: update(latest().placed) });
          }}
          wrongAnswer={eliminated[0]?.split(' ') ?? null}
          revealed={revealed}
          correct={correct}
          lineRef={optionsRef}
          onPlay={() => played('order-hint')}
        >
          {saidLine}
        </OrderCard>
      ) : (
        <QuestionCard
          turn={stage === 'copy' ? `${step}:copy` : step}
          question={practice}
          word={view.word.word}
          mode={mode}
          revealed={revealed}
          selected={selected}
          copying={stage === 'copy'}
          beginner={beginner || info.characters.some(hasCharacterNotes)}
          sentence={answerSentence(practice, word)}
          onPlaySentence={() => played('answer-sentence')}
          prompt={prompt}
        >
          {!isFill ? (
            <>
              <OptionGrid
                ref={optionsRef}
                options={question.options}
                answer={question.correctAnswer}
                selected={selected}
                eliminated={eliminated}
                revealed={revealed}
                optionAudio={question.optionAudio}
                wrongOf={option => wrongOption(practice, option)}
                onChoose={choose}
                onPlay={index => played(`option-${index}`)}
              />
              {saidLine}
              {listening && !revealed && <TextButton title="I can’t listen right now" onPress={cannotListen} />}
            </>
          ) : !revealed && (
            // 一道题一份：手指还没抬起时题被换掉（刚在别的设备上做过了），写到一半的不带到下一道
            <FillAnswer
              key={step}
              ref={padRef}
              mode={mode}
              strokes={draft.strokes}
              onStrokes={update => {
                // 已经拿去判的那份不再变：结果面板里的笔迹要和判的一致
                if (acceptsPen()) change({ strokes: update(latest().strokes) });
              }}
              onWritingChange={setPenDown}
              text={draft.text}
              onText={text => {
                // 打字没有触摸事件：自己说一声在学
                noteReviewActivity();
                change({ text, needHanzi: false });
              }}
              onSubmit={() => void submit()}
              onTypeInstead={() => {
                setPenDown(false);
                writingRef.current = false;
                setOpenKeyboard(true);
                onFillMode('type');
                change({ mode: null, writeUnavailable: false, needHanzi: false });
              }}
              onWriteInstead={() => {
                writingRef.current = true;
                setInputFocused(false);
                onFillMode('write');
                change({ mode: null, writeUnavailable: false, needHanzi: false });
              }}
              locked={grading}
              isLocked={isLocked}
              acceptsPen={acceptsPen}
              needHanzi={draft.needHanzi}
              writeUnavailable={draft.writeUnavailable}
              autoFocus={openKeyboard}
              onFocusChange={focused => {
                setInputFocused(focused);
                if (focused) setOpenKeyboard(false);
              }}
              inputRef={inputRef}
              onShowMe={beginner && stage !== 'copy' ? () => void showMe() : undefined}
              beginner={beginner}
            />
          )}
        </QuestionCard>
      )}
      {isFill ? saidLine : null}
    </Screen>
  );
}

const styles = StyleSheet.create({
  said: { marginTop: 16, paddingHorizontal: 4 },
  saidShort: { marginTop: 12 },
});
