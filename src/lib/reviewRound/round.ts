// 一轮的状态怎么变：都是纯函数，收一个 StoredRound、返回新的一个，不碰存储、网络和时钟
import { asksForPart, choicesOf, isExtraType, isOffered, mixedChoices, withChoices } from '@/src/lib/exercise/kinds';
import { orderQuestion } from '@/src/lib/exercise/order';
import { isWholeWord } from '@/src/lib/exercise/upper';
import type { ExerciseQuestionPayload } from '@/src/lib/types';
import { notesFrom } from '@/src/lib/wordNotes';
import { arrange } from './order';
import { dueAgainAt, PASS_ACCURACY } from './plan';
import {
  ROUND_FORMAT, ROUND_FORMAT_WITH_PUZZLES, ROUND_FORMAT_WITH_UPPER,
  type ExtraPayload, type MaterialModule, type QuestionMark, type ReviewQuestion, type RoundItemPayload, type RoundProgress,
  type RoundStep, type RoundWord, type SegmentState, type StoredRound, type WordSummary
} from './types';

export type Shuffle = <T>(items: T[]) => T[];
type QuestionStep = Extract<RoundStep, { kind: 'question' }>;

const MATERIALS: string[] = ['character', 'word', 'collocation', 'sentence'];
const IDLE = { eliminated: [], done: null, copying: false };

export const isExtra = (question: ReviewQuestion): boolean => isExtraType(question.type);

/** 各选项的一样东西（录音、意思、读音、是哪个词的），没有的不放 */
const byOption = (extra: ExtraPayload, field: 'audio' | 'meaning' | 'pinyin' | 'word'): Record<string, string> =>
  extra.options.reduce<Record<string, string>>((all, option) => {
    const value = option[field];
    return value ? { ...all, [option.text]: value } : all;
  }, {});

const extraQuestion = (wordId: number, extra: ExtraPayload): ReviewQuestion => orderQuestion({
  id: extra.id,
  type: extra.type,
  wordId,
  question: extra.stem ?? '',
  pinyin: extra.pinyin ?? null,
  ...(extra.audio ? { audio: extra.audio } : {}),
  options: extra.options.map(option => option.text),
  optionAudio: byOption(extra, 'audio'),
  optionMeaning: byOption(extra, 'meaning'),
  optionPinyin: byOption(extra, 'pinyin'),
  optionWord: byOption(extra, 'word'),
  correctAnswer: extra.answer,
  ...(extra.part ? { part: extra.part } : {}),
  ...(extra.order ? { order: extra.order } : {})
});

/** 这个词出哪道新题：默认用 preferred；不方便听、没有录音、没给出来时用看词选意思；都没有就不出 */
const chooseExtra = (extra: RoundItemPayload['extra'], quiet: boolean): ExtraPayload | null => {
  if (!extra) return null;
  const listen = !quiet && extra.listen?.audio ? extra.listen : null;
  const { preferred, meaning = null } = extra;
  if (preferred === 'part' || preferred === 'order') return extra[preferred] ?? meaning ?? listen;
  return preferred === 'listen' ? listen ?? meaning : meaning ?? listen;
};

/** 一步属于哪一段：先看材料，再打整词（要自己想的，不能让别的题的选项先露出答案）、释义、搭配和句子选词、填字、新题，重考在最后 */
const SECTIONS = [0, 1, 2, 3, 4, 5, 6];
const sectionOf = (round: Pick<StoredRound, 'questions'>, step: RoundStep): number => {
  if (step.kind === 'material') return 0;
  if (step.repeat) return 6;
  const question = round.questions[step.questionId];
  if (isWholeWord(question)) return 1;
  if (question.type === 'definition') return 2;
  if (question.type === 'collocation') return 3;
  return isExtraType(question.type) ? 5 : 4;
};

const inOrder = (round: Pick<StoredRound, 'questions'>, steps: RoundStep[], last: number | null): RoundStep[] =>
  arrange(SECTIONS.map(section => steps.filter(step => sectionOf(round, step) === section)), step => step.wordId, last);

/** 存储格式写哪个版本：里面有以前的网页画不出来的题，就用它认不得的 */
const formatFor = (questions: ReviewQuestion[]): StoredRound['format'] => {
  if (questions.some(question => question.face)) return ROUND_FORMAT_WITH_UPPER;
  return questions.some(question => question.type === 'part' || question.order) ? ROUND_FORMAT_WITH_PUZZLES : ROUND_FORMAT;
};

/** 用接口给的几个词开一轮。quiet：不方便听，新题一律用看词选意思 */
export const createRound = ({ id, items, startedAt, version, now, sessionIdFor, quiet = false }: {
  id: string;
  items: RoundItemPayload[];
  startedAt: string;
  version: string | null;
  now: number;
  sessionIdFor: (wordId: number) => string;
  quiet?: boolean;
}): StoredRound => {
  const questions: Record<string, ReviewQuestion> = {};
  const steps: RoundStep[] = [];
  const words = items.map((item): RoundWord => {
    const { wordId, recommendedModule } = item;
    const add = (question: ReviewQuestion) => {
      questions[question.id] = question;
      steps.push({ kind: 'question', wordId, questionId: question.id });
    };
    if (MATERIALS.indexOf(recommendedModule) >= 0) steps.push({ kind: 'material', wordId, module: recommendedModule as MaterialModule });
    item.questions.forEach((question: ExerciseQuestionPayload) => add({ ...question, wordId }));
    const extra = chooseExtra(item.extra, quiet);
    if (extra) add(extraQuestion(wordId, extra));
    // 出的是听音、补部件：看词选意思也留着，不方便听、笔画画不出来时换上
    const spare = (extra?.type === 'listen' || extra?.type === 'part') && item.extra?.meaning ? extraQuestion(wordId, item.extra.meaning) : null;
    if (spare) questions[spare.id] = spare;
    const notes = notesFrom(item.notes);
    return {
      wordId,
      word: item.word,
      pinyin: item.pinyin,
      audio: item.audio,
      definition: item.definition,
      phase: item.phase,
      reviewsRemaining: item.reviewsRemaining,
      missedTypes: item.missedTypes,
      ...(notes ? { notes } : {}),
      sessionId: sessionIdFor(wordId),
      openedAt: null,
      activeMs: 0,
      totalMs: 0,
      lastFirstAnswerAt: null,
      meaningId: spare?.id ?? null
    };
  });
  return {
    format: formatFor(Object.keys(questions).map(key => questions[key])),
    id,
    startedAt,
    materialVersion: version,
    createdAt: now,
    savedAt: now,
    words,
    questions,
    steps: inOrder({ questions }, steps, null),
    at: 0,
    current: IDLE,
    marks: {},
    missed: [],
    repeatsAdded: false,
    streak: 0,
    finishedAt: null
  };
};

/** 现在这一步；做完了为 null */
export const currentStep = (round: StoredRound): RoundStep | null => round.steps[round.at] ?? null;

/** 这一步的题，选项按这一步要显示的顺序 */
export const questionAt = (round: StoredRound, step: QuestionStep): ReviewQuestion => {
  const question = round.questions[step.questionId];
  return step.options ? withChoices(question, step.options) : question;
};

/** 走到头了：第一次答错的题排成最后的重考（选择题另打乱选项）；没有要重考的就是做完了 */
const settleEnd = (round: StoredRound, now: number, shuffle: Shuffle): StoredRound => {
  if (round.at < round.steps.length || round.finishedAt !== null) return round;
  if (round.repeatsAdded || round.missed.length === 0) return { ...round, finishedAt: now, current: IDLE };
  const repeats = round.missed.map((questionId): RoundStep => {
    const question = round.questions[questionId];
    const options = mixedChoices(question, shuffle);
    return { kind: 'question', wordId: question.wordId, questionId, repeat: true, ...(options.length ? { options } : {}) };
  });
  const last = round.steps[round.at - 1]?.wordId ?? null;
  return { ...round, steps: [...round.steps, ...inOrder(round, repeats, last)], missed: [], repeatsAdded: true, current: IDLE };
};

/** 往下一步：看完材料、看完一道题的结果。题还没答完时不动 */
export const advance = (round: StoredRound, now: number, shuffle: Shuffle): StoredRound => {
  const step = currentStep(round);
  if (!step || (step.kind === 'question' && !round.current.done)) return round;
  return settleEnd({ ...round, at: round.at + 1, current: IDLE }, now, shuffle);
};

export type AnswerOutcome = 'again' | 'right' | 'wrong';

export interface TakenAnswer {
  round: StoredRound;
  outcome: AnswerOutcome;
  question: ReviewQuestion;
  /** 这道题在这一轮里第几次交 */
  tries: number;
}

/**
 * 交一次答案，规矩同练习页：选择题第一次选错先不揭晓，划掉这一项再选一次；第一次就答错的题这一轮末尾重考一次；
 * 填字题答错以后可以照着再写。不该收的（已经答完、选了划掉的项）返回 null。
 * byPart：带补部件的填字题，选的是部件（answer），按选择题算；学习者改成手写的不给
 */
export const takeAnswer = (round: StoredRound, answer: string, correct: boolean, now: number, byPart = false): TakenAnswer | null => {
  const step = currentStep(round);
  const { current } = round;
  if (!step || step.kind !== 'question' || (current.done && !current.copying)) return null;
  const question = questionAt(round, step);
  const isChoice = question.type !== 'fill_word' || (byPart && asksForPart(question));
  if (isChoice && (!isOffered(question, answer) || current.eliminated.indexOf(answer) >= 0)) return null;

  const before: QuestionMark = round.marks[question.id] ?? { tries: 0, first: false };
  const tries = before.tries + 1;
  const mark: QuestionMark = { ...before, tries, first: tries === 1 ? correct : before.first };
  // 重考看第一下答得对不对：划掉一项以后再选对的不算
  if (step.repeat && mark.fixed === undefined) mark.fixed = correct;
  const again = isChoice && !correct && current.eliminated.length === 0 && choicesOf(question).length > 2;
  const firstWrong = tries === 1 && !correct && !step.repeat;
  return {
    question,
    tries,
    outcome: again ? 'again' : correct ? 'right' : 'wrong',
    round: {
      ...round,
      words: tries === 1 && !isExtra(question)
        ? round.words.map(word => (word.wordId === step.wordId ? { ...word, lastFirstAnswerAt: now } : word))
        : round.words,
      marks: { ...round.marks, [question.id]: mark },
      missed: firstWrong ? [...round.missed, question.id] : round.missed,
      streak: !correct ? 0 : tries === 1 ? round.streak + 1 : round.streak,
      current: again
        ? { eliminated: [answer], done: null, copying: false }
        : { ...current, done: { answer, correct }, copying: false }
    }
  };
};

/** 填字题答错以后照着再写一遍 */
export const writeAgain = (round: StoredRound): StoredRound => {
  const step = currentStep(round);
  const { current } = round;
  if (step?.kind !== 'question' || round.questions[step.questionId].type !== 'fill_word') return round;
  if (!current.done || current.done.correct || current.copying) return round;
  return { ...round, current: { ...current, copying: true } };
};

/** 打整词：给第一个字。答完了、照着再打的时候不用给 */
export const showHint = (round: StoredRound): StoredRound => {
  const step = currentStep(round);
  const { current } = round;
  if (step?.kind !== 'question' || !isWholeWord(round.questions[step.questionId]) || current.done || current.copying || current.hint) return round;
  return { ...round, current: { ...current, hint: true } };
};

/** 改动还没做的步骤：change 返回换成的步骤，返回 null 去掉；后面的重新排一遍，免得同一个词连着了。做过的、正在看结果的不动 */
const changeRest = (round: StoredRound, now: number, shuffle: Shuffle, change: (step: RoundStep) => RoundStep | null): StoredRound => {
  const from = round.current.done ? round.at + 1 : round.at;
  const rest = round.steps.slice(from).map(change);
  const current = !round.current.done && rest[0] !== round.steps[from] ? IDLE : round.current;
  const here = round.current.done ? null : rest[0] ?? null;
  const past = [...round.steps.slice(0, from), ...(here ? [here] : [])];
  const later = rest.slice(round.current.done ? 0 : 1).filter((step): step is RoundStep => step !== null);
  return settleEnd({ ...round, current, steps: [...past, ...inOrder(round, later, past.length ? past[past.length - 1].wordId : null)] },
    now, shuffle);
};

/**
 * 不方便听：还没做的听音题换成看词选意思，没有就去掉。onlyCurrent：只换现在这一道，它的录音放不出来、笔画取不到。
 * 已经选错过一次的不换，直接去掉，这一轮末尾也不重考它
 */
export const withoutListening = (round: StoredRound, now: number, shuffle: Shuffle, onlyCurrent = false): StoredRound => {
  const here = currentStep(round);
  const concerned = (id: string) => (onlyCurrent ? here?.kind === 'question' && here.questionId === id : round.questions[id].type === 'listen');
  return changeRest({ ...round, missed: round.missed.filter(id => !concerned(id)) }, now, shuffle, step => {
    if (step.kind !== 'question' || !concerned(step.questionId)) return step;
    const meaningId = round.words.find(word => word.wordId === step.wordId)?.meaningId;
    return meaningId && !step.repeat && !round.marks[step.questionId] ? { ...step, questionId: meaningId } : null;
  });
};

/** 只留 wordIds 里的词，别的词连同做过的都去掉，剩下的重新排一遍（去掉几个词以后，同一个词可能连着了） */
const onlyWords = (round: StoredRound, wordIds: number[], now: number, shuffle: Shuffle): StoredRound => {
  const mine = ({ wordId }: { wordId: number }) => wordIds.indexOf(wordId) >= 0;
  const step = currentStep(round);
  const kept = step !== null && mine(step);
  // 正在做的这一步留在原位（可能已经选错过一次或点过首字提示）；答完了的上面已经往前走过
  const from = round.at + (kept && (round.current.done || round.current.eliminated.length > 0 || round.current.hint) ? 1 : 0);
  const past = round.steps.slice(0, from).filter(mine);
  const rest = inOrder(round, round.steps.slice(from).filter(mine), past.length ? past[past.length - 1].wordId : null);
  const ids = Object.keys(round.questions).filter(id => mine(round.questions[id]));
  const pick = <T>(all: Record<string, T>): Record<string, T> =>
    ids.reduce<Record<string, T>>((some, id) => (id in all ? { ...some, [id]: all[id] } : some), {});
  return settleEnd({
    ...round,
    words: round.words.filter(mine),
    questions: pick(round.questions),
    // 拆走五级的题后，剩下的题旧网页也能接着做
    format: round.format === ROUND_FORMAT_WITH_UPPER ? formatFor(ids.map(id => round.questions[id])) : round.format,
    marks: pick(round.marks),
    missed: round.missed.filter(id => ids.indexOf(id) >= 0),
    steps: [...past, ...rest],
    at: round.steps.slice(0, round.at).filter(mine).length,
    current: kept ? round.current : IDLE
  }, now, shuffle);
};

/** 从这一轮去掉几个词（在别处复习过了、要重新来的） */
export const removeWords = (round: StoredRound, wordIds: number[], now: number, shuffle: Shuffle): StoredRound =>
  wordIds.some(id => round.words.some(word => word.wordId === id))
    ? onlyWords(round, round.words.map(word => word.wordId).filter(id => wordIds.indexOf(id) < 0), now, shuffle)
    : round;

/** 把几个词分出来单独成一轮（会话、进度、时长都跟着走），其余的留在原来那轮。用于在没做完的一轮里点了其中一个词 */
export const splitOff = (
  round: StoredRound, wordIds: number[], newId: string, now: number, shuffle: Shuffle
): { picked: StoredRound; rest: StoredRound } => ({
  // 分出来的算后开的：没指定词接着做时，先接原来那轮
  picked: { ...onlyWords(round, wordIds, now, shuffle), id: newId, createdAt: now },
  rest: removeWords(round, wordIds, now, shuffle)
});

/** 还有题没做的词 */
export const wordsLeft = (round: StoredRound): number[] => {
  const steps = round.steps.slice(round.current.done ? round.at + 1 : round.at).filter(step => step.kind === 'question');
  return round.words.map(word => word.wordId).filter(id =>
    steps.some(step => step.wordId === id) || round.missed.some(questionId => round.questions[questionId].wordId === id));
};

/** 这个词在这一轮里交过作答（会话也就建过了） */
export const isAnswered = (round: StoredRound, wordId: number): boolean =>
  Object.keys(round.marks).some(id => round.questions[id].wordId === wordId);

/** 到现在为止答的论文题，服务器算这一节没通过：答错的占得太多。还没答完的也这样算 */
const isFailing = (round: StoredRound, wordId: number): boolean => {
  const firsts = Object.keys(round.marks).filter(id => round.questions[id].wordId === wordId && !isExtra(round.questions[id]))
    .map(id => round.marks[id].first);
  return firsts.length > 0 && firsts.filter(Boolean).length / firsts.length < PASS_ACCURACY;
};

/** 这个词从什么时候起要重新来（见 wordsToRestart）；不用重新来的为 null */
const restartAt = (round: StoredRound, { wordId, phase, lastFirstAnswerAt }: RoundWord): number | null =>
  (phase !== 'learning' && lastFirstAnswerAt !== null && isFailing(round, wordId) ? dueAgainAt(lastFirstAnswerAt) : null);

/**
 * 隔了天接着做时要重新来的词：巩固期的词这一节没通过、又到了第二天。沿用旧会话的话，今天全对也还是没通过；
 * 去掉以后，它今天正好又到期，按新会话进下一轮。错了一道仍算通过的已经排到以后，不会再到期，剩下的照旧接着做；学习期的词不看对错，也照旧接着做
 */
export const wordsToRestart = (round: StoredRound, now: number): number[] =>
  round.words.filter(word => (restartAt(round, word) ?? Infinity) <= now).map(word => word.wordId);

/** 接下来最早什么时候有词要重新来；没有为 null */
export const nextRestart = (round: StoredRound, now: number): number | null => {
  const times = round.words.map(word => restartAt(round, word)).filter((at): at is number => at !== null && at > now);
  return times.length ? Math.min(...times) : null;
};

/** 把一段时间记到一个词头上 */
export const addTime = (round: StoredRound, wordId: number, activeMs: number, totalMs: number): StoredRound => ({
  ...round,
  words: round.words.map(word => (word.wordId === wordId
    ? { ...word, activeMs: word.activeMs + activeMs, totalMs: word.totalMs + totalMs }
    : word))
});

/** 进度条：每道题一段，按第一次作答定对错，重考答对了改成对 */
export const progressOf = (round: StoredRound): RoundProgress => {
  const asked = round.steps.filter((step): step is QuestionStep => step.kind === 'question');
  const base = asked.filter(step => !step.repeat);
  const step = currentStep(round);
  const here = step?.kind === 'question' && !round.current.done ? step.questionId : null;
  const states = base.map(({ questionId }): SegmentState => {
    const mark = round.marks[questionId];
    if (questionId === here) return mark ? 'again' : 'now';
    if (!mark) return 'todo';
    return mark.first || mark.fixed ? 'right' : 'wrong';
  });
  const repeat = step?.kind === 'question' && Boolean(step.repeat);
  const group = asked.filter(item => Boolean(item.repeat) === repeat);
  const done = round.steps.slice(0, round.at).filter(item => item.kind === 'question' && Boolean(item.repeat) === repeat).length;
  return { states, at: Math.min(done + 1, group.length), total: group.length, repeat };
};

/** 小结：每个词第一次答对几道、答错几道、重考答对几道。没答过的词（题都去掉了）不列 */
export const summaryOf = (round: StoredRound): WordSummary[] =>
  round.words.filter(word => isAnswered(round, word.wordId)).map(word => {
    // 按答过的题数，不按还排着的步骤：听音题选错一次以后说不方便听，步骤去掉了，那次作答已经交上、照样算
    const questions = Object.keys(round.marks)
      .filter(questionId => round.questions[questionId].wordId === word.wordId)
      .map(questionId => ({
        question: round.questions[questionId],
        first: round.marks[questionId].first,
        fixed: round.marks[questionId].fixed === true
      }));
    const right = questions.filter(item => item.first).length;
    return {
      wordId: word.wordId,
      word: word.word,
      pinyin: word.pinyin,
      audio: word.audio,
      definition: word.definition,
      reviewsRemaining: word.reviewsRemaining,
      missedTypes: word.missedTypes,
      ...(word.notes ? { notes: word.notes } : {}),
      total: questions.length,
      right,
      missed: questions.length - right,
      fixed: questions.filter(item => !item.first && item.fixed).length,
      questions,
      nextReviewAt: null
    };
  });
