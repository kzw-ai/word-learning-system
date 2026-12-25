import { useEffect, useRef, useState, type ComponentRef } from 'react';
import { Keyboard, Pressable, ScrollView, StyleSheet, TextInput, View } from 'react-native';
import AnswerSheet from '@/components/exercise/AnswerSheet';
import FillAnswer from '@/components/exercise/FillAnswer';
import OptionGrid from '@/components/exercise/OptionGrid';
import { wrongOption } from '@/components/exercise/OptionNote';
import PracticeNav from '@/components/exercise/PracticeNav';
import QuestionCard from '@/components/exercise/QuestionCard';
import { InfoLine } from '@/components/NoticeLine';
import PrimaryButton from '@/components/PrimaryButton';
import { ListenStem, MeaningStem } from '@/components/review/ExtraStem';
import { noteText } from '@/components/review/RoundNoteLine';
import Screen from '@/components/Screen';
import SecondaryButton from '@/components/SecondaryButton';
import Text from '@/components/Text';
import { useTapSettle } from '@/hooks/useTapSettle';
import { useLatestState } from '@/hooks/useLatestState';
import { penSettled } from '@/components/HandwritingPad';
import type { WordData } from '@/hooks/useWordData';
import { announceResult } from '@/lib/announce';
import { describeHandwriting, gradeTyped, gradeWritten, needsHanzi, writtenAnswerText } from '@/lib/exercise/answers';
import { answerSentence, type FillMode } from '@/lib/exercise/questions';
import { isExpiredPromptVisible } from '@/lib/expiredPrompt';
import type { Stroke } from '@/lib/handwriting';
import { hapticError, hapticSuccess, hapticWarning } from '@/lib/haptics';
import type { ReviewQuestion as Question, RoundView } from '@/lib/reviewRound';
import { noteReviewActivity } from '@/lib/reviewRound/page';
import type { RoundActions } from '@/lib/reviewRound/useReviewRound';
import { loadCharacterData } from '@/lib/strokeData';
import type { ExerciseQuestionPayload } from '@/lib/types';
import { ios, textStyle, useScreenClass } from '@/theme';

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
  /** 笔画数据取不到、判不了手写：这道题改成打字，下一题照旧手写 */
  writeUnavailable: boolean;
}

const emptyDraft = (step: string): Draft =>
  ({ step, selected: '', hesitations: 0, text: '', strokes: [], hint: null, needHanzi: false, writeUnavailable: false });

/** 题目卡、结果面板只认练习页的几种题：两种新题的答案都是整个词，照释义题显示（正确的词、拼音、意思、发音） */
const asPractice = (question: Question): ExerciseQuestionPayload =>
  (question.type === 'listen' || question.type === 'meaning' ? { ...question, type: 'definition' } : question as ExerciseQuestionPayload);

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
  const isFill = question.type === 'fill_word';
  const listening = question.type === 'listen';
  const mode: FillMode = draft.writeUnavailable ? 'type' : fillMode;
  const writing = isFill && mode === 'write';
  const writingRef = useRef(writing);
  writingRef.current = writing;
  const correct = result?.correct === true;
  // 揭晓以后以交上去的为准
  const selected = revealed && !isFill ? result?.answer ?? '' : draft.selected;
  const hasAnswer = isFill ? (writing ? draft.strokes.length > 0 : draft.text.trim().length > 0) : draft.selected.length > 0;
  const practice = asPractice(question);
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
    // 答案字的笔画数据先取着，点 Check 时不用等
    if (isFill) loadCharacterData(question.correctAnswer).catch(() => undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step]);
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
    if (now.selected === option || isLocked()) return;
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
    if (!(isFill ? (write ? now.strokes.length > 0 || penDownRef.current : now.text.trim()) : now.selected)) return;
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
    let answer = now.selected;
    let isCorrect: boolean | undefined;
    let hint: string | null = null;
    if (write) {
      const { key } = view;
      const here = () => mountedRef.current && keyRef.current === key;
      gradingRef.current = true;
      setGrading(true);
      settlingRef.current = true;
      await penSettled();
      settlingRef.current = false;
      const { strokes } = latest();
      // 只有正写着的那一笔，又没写成（被系统打断）：当没点
      const graded = strokes.length > 0 && here()
        ? await gradeWritten(strokes, question.correctAnswer, question.options, here) : { status: 'stale' as const };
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
      answer = now.text.trim();
      isCorrect = gradeTyped(answer, question.correctAnswer, question.options);
    }
    const outcome = actions.answer({ answer, correct: isCorrect, hesitations, mark });
    if (outcome === 'ignored') return;
    if (outcome === 'right') hapticSuccess();
    else if (outcome === 'again') hapticWarning();
    else hapticError();
    // 对错、正确答案在屏幕上靠图标和颜色标出来，读屏器听不到：念一遍（「再选一个」那句自己会念）
    if (outcome !== 'again') announceResult(outcome === 'right', question.correctAnswer);
    // 第一次选错：划掉以后重新选、重新数改了几次
    change(outcome === 'again' ? { selected: '', hesitations: 0 } : { hint });
    actions.track('exercise_submit', 'submit-button', {
      questionId: question.id, questionType: question.type, isCorrect: outcome === 'right', responseTime: mark.seconds,
      hesitationCount: hesitations, selectedAnswer: answer, correctAnswer: question.correctAnswer, copy: stage === 'copy', repeat,
    });
  };

  const goOn = () => {
    actions.track('button_click', 'continue-button', { buttonText: 'CONTINUE', questionIndex: progress.at, totalQuestions: progress.total });
    actions.next(view.key);
  };
  const again = () => {
    actions.track('button_click', 'copy-again-button', { buttonText: writing ? 'Write it again' : 'Type it again', questionId: question.id });
    change({ text: '', strokes: [], hint: null, needHanzi: false, hesitations: 0 });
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
    if (actions.audioFailed()) onNotice('The recording didn’t play, so here’s another question.');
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
          wrongPick={isFill ? undefined : correct ? eliminated[0] : selected}
          fill={isFill ? { mode, strokes: draft.strokes, text: draft.text, hint: draft.hint } : undefined}
          clearOf={isFill ? undefined : optionsRef}
          onCovered={by => scrollRef.current?.scrollTo({ y: scrollYRef.current + by, animated: true })}
          onPlay={played}
          action={copyFirst ? (
            <View style={{ gap: short ? 8 : 10 }}>
              <PrimaryButton title={writing ? 'Write it again' : 'Type it again'} onPress={settle(again)} />
              <SecondaryButton title="Continue" onCard onPress={settle(goOn)} />
            </View>
          ) : <PrimaryButton title="Continue" onPress={settle(goOn)} />}
        />
      )}
    >
      <QuestionCard
        turn={stage === 'copy' ? `${step}:copy` : step}
        question={practice}
        word={view.word.word}
        mode={mode}
        revealed={revealed}
        selected={selected}
        copying={stage === 'copy'}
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
            {said && <InfoLine style={[styles.said, short && styles.saidShort]}>{said}</InfoLine>}
            {listening && !revealed && (
              <Pressable style={({ pressed }) => [styles.cannot, pressed && styles.pressed]} onPress={cannotListen} accessibilityRole="button">
                <Text style={styles.cannotText}>I can’t listen right now</Text>
              </Pressable>
            )}
          </>
        ) : !revealed && (
          // 一道题一份：手指还没抬起时题被换掉（刚在别的设备上做过了），写到一半的不带到下一道
          <FillAnswer
            key={step}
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
              change({ writeUnavailable: false, needHanzi: false });
            }}
            onWriteInstead={() => {
              writingRef.current = true;
              setInputFocused(false);
              onFillMode('write');
              change({ writeUnavailable: false, needHanzi: false });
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
          />
        )}
      </QuestionCard>
      {isFill && said ? <InfoLine style={[styles.said, short && styles.saidShort]}>{said}</InfoLine> : null}
    </Screen>
  );
}

const styles = StyleSheet.create({
  said: { marginTop: 16, paddingHorizontal: 4 },
  saidShort: { marginTop: 12 },
  cannot: { marginTop: 12, minHeight: 44, paddingHorizontal: 16, alignSelf: 'center', alignItems: 'center', justifyContent: 'center' },
  pressed: { opacity: 0.6 },
  cannotText: { ...textStyle.note, fontWeight: '600', color: ios.tint },
});
