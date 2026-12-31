// 混合复习一轮用到的类型：接口给的、存在本机的、交给界面的。总的说明见 index.ts
import type { ExerciseQuestionPayload, ExtraQuestionType, OrderPuzzle, PartPuzzle, PracticeQuestion } from '@/src/lib/types';
import type { WordNotes } from '@/src/lib/wordNotes';

export type { ExtraQuestionType };
export type ReviewQuestionType = PracticeQuestion['type'];

/** 上次答错的词，复习前先看的那一步学习材料 */
export type MaterialModule = 'character' | 'word' | 'collocation' | 'sentence';

/** 学习期、巩固期，和巩固期没通过以后的重学 */
export type ReviewPhase = 'learning' | 'consolidation' | 'relearning';

/** 一道题。论文三种题和练习页的题目同样的形状；新题也整理成这个形状 */
export interface ReviewQuestion extends PracticeQuestion {
  wordId: number;
}

// ---- GET /api/review/user/<id>/round ----

export interface ExtraPayload {
  id: string;
  type: ExtraQuestionType;
  stem?: string;
  pinyin?: string | null;
  audio?: string;
  /** meaning：听音选词，这个词的短释义（素材里没有的是 null）；pinyin：它怎么读（拿不准的没有）；word：看词选意思，这个意思是哪个词的 */
  options: { text: string; audio?: string; meaning?: string | null; pinyin?: string; word?: string }[];
  answer: string;
  /** 补部件、连词成句的内容 */
  part?: PartPuzzle;
  order?: OrderPuzzle;
}

export interface RoundItemPayload {
  wordId: number;
  word: string;
  pinyin: string;
  audio: string;
  definition: string;
  phase: ReviewPhase;
  recommendedModule: string;
  missedTypes: string[];
  reviewsRemaining: number;
  /** 五级的词：用法和区别，别的词是空对象。旧后端没有 */
  notes?: WordNotes;
  questions: ExerciseQuestionPayload[];
  /** 每种题各一道，出不了、这次用不着的为空。补部件、连词成句只有一、二级的词有 */
  extra: ({ preferred: ExtraQuestionType } & Partial<Record<ExtraQuestionType, ExtraPayload | null>>) | null;
}

export interface RoundPayload {
  enabled: boolean;
  version: string | null;
  startedAt: string;
  data: RoundItemPayload[];
}

// ---- 存在本机的一轮 ----

/** 存储格式的版本：字段有不兼容的改动时加一，认不得的版本不用（见 storage.ts） */
export const ROUND_FORMAT = 1;
/** 里面有补部件、连词成句的：以前的网页画不出来，退回旧版时不能拿去接着做 */
export const ROUND_FORMAT_WITH_PUZZLES = 2;
/** 里面有五级的句子选词、打整词的：同上。以前的网页会把打整词当成写一个字 */
export const ROUND_FORMAT_WITH_UPPER = 3;
export type RoundFormat = typeof ROUND_FORMAT | typeof ROUND_FORMAT_WITH_PUZZLES | typeof ROUND_FORMAT_WITH_UPPER;

export interface RoundWord {
  wordId: number;
  word: string;
  pinyin: string;
  audio: string;
  definition: string;
  phase: ReviewPhase;
  reviewsRemaining: number;
  missedTypes: string[];
  /** 用法和区别，没有的词没有这一项 */
  notes?: WordNotes;
  /** 这个词这一轮的会话号，续做沿用 */
  sessionId: string;
  /** 第一次显示这个词的时刻（设备时间，ISO），建会话时当开始时间；还没显示过为 null */
  openedAt: string | null;
  /** 归到这个词的时长（毫秒，累计）：有效的、总的 */
  activeMs: number;
  totalMs: number;
  /** 最近一次「论文题的第一次作答」是什么时候（设备时间，毫秒） */
  lastFirstAnswerAt: number | null;
  /** 听音、补部件出不了时换上的那道看词选意思；没有为 null */
  meaningId: string | null;
}

export type RoundStep =
  | { kind: 'material'; wordId: number; module: MaterialModule }
  // options：重考时另打乱过的选项
  | { kind: 'question'; wordId: number; questionId: string; repeat?: boolean; options?: string[] };

/** 一道题答得怎样 */
export interface QuestionMark {
  /** 交过几次（再选、照着再写、重考都算） */
  tries: number;
  /** 第一次就答对 */
  first: boolean;
  /** 这一轮末尾重考，第一下就答对；还没重考过为空 */
  fixed?: boolean;
}

export interface StoredRound {
  format: RoundFormat;
  id: string;
  /** 取这一轮时的服务器时间：续做检查时原样当 since 传回去 */
  startedAt: string;
  /** 素材版本，交新题作答时带上 */
  materialVersion: string | null;
  /** 设备时间，毫秒 */
  createdAt: number;
  savedAt: number;
  words: RoundWord[];
  questions: Record<string, ReviewQuestion>;
  steps: RoundStep[];
  /** 现在到第几步 */
  at: number;
  /**
   * 现在这一步：划掉了哪些选项（连词成句是排错的那个顺序）；答完了（正在看结果）时的作答，补部件是选的部件；正在照着再写；
   * 打整词点了「给第一个字」（hint，没点没有这一项）
   */
  current: { eliminated: string[]; done: { answer: string; correct: boolean } | null; copying: boolean; hint?: boolean };
  marks: Record<string, QuestionMark>;
  /** 第一次答错、还没排进重考的题 */
  missed: string[];
  repeatsAdded: boolean;
  /** 连着几道第一次就答对 */
  streak: number;
  finishedAt: number | null;
}

/** 当天复习到哪了（按学习上的一天，见 studyDay） */
export interface ReviewDay {
  day: string;
  /** 今天复习完的词：万一作答没记进日程，也不会马上又排进下一轮 */
  done: number[];
  /** 今天因为有作答没记上、又放回来重做的词 → 为的是哪一节会话。一天只放回来一次，见 storage.ts 的 comesAgain */
  again?: Record<string, string>;
}

// ---- 交给界面的 ----

/** 进度条的一段：还没做、正在做、第一次答错正在再选或正在重考、对、错 */
export type SegmentState = 'todo' | 'now' | 'again' | 'right' | 'wrong';

export interface RoundProgress {
  /** 每道题一段（重考不另加段） */
  states: SegmentState[];
  /** 第几道（从 1 起）、一共几道；重考时是重考里的第几道、重考一共几道 */
  at: number;
  total: number;
  repeat: boolean;
}

/** 界面要显示的词的资料 */
export type WordInfo = Pick<RoundWord, 'wordId' | 'word' | 'pinyin' | 'audio' | 'definition' | 'reviewsRemaining' | 'missedTypes' | 'notes'>;

export interface WordSummary extends WordInfo {
  /** 这一轮考了几道、第一次就答对几道、第一次答错几道、答错的里重考答对几道 */
  total: number;
  right: number;
  missed: number;
  fixed: number;
  questions: { question: ReviewQuestion; first: boolean; fixed: boolean }[];
  /** 下次复习时间（UTC，'2026-12-28 20:00:00'，用 reviewTime.ts 的函数显示）；还没查到、查不到为 null */
  nextReviewAt: string | null;
}

/** 这一轮的词带出的易混淆词辨析：地址 /confusable-words?pair=<pairId>&from=review */
export interface ContrastLink {
  wordId: number;
  pairId: number;
  /** 这一对的两个词；没查到时为空 */
  names: string[];
  /** 以前做过、没全对 */
  attempted: boolean;
}

/**
 * 这一轮刚去掉了几个词，说一声为什么：elsewhere 在别的设备上复习过了；new-day 隔了天，这几个词要重新来（另开一轮）。
 * 只在去掉以后的第一步带着。updated：这几个词的题目更新过，有作答没存上，要再做一次；小结里、又排进来时说
 */
export interface RoundNote {
  kind: 'elsewhere' | 'new-day' | 'updated';
  words: number;
}

export type RoundView =
  | { phase: 'loading' }
  /** 取不到：offline 是没连上，server 是服务器出错。给重试（retry） */
  | { phase: 'failed'; reason: 'offline' | 'server' }
  /** 没有要复习的。note：本来有没做完的，都在别的设备上做过了 */
  | { phase: 'empty'; nextReviewAt: string | null; note: RoundNote | null }
  /** 混合复习关着，或这几个词进不了混合轮（第一次练习还没做完、题坏了、取题的接口没有或一直出错）：用旧的练习页逐词做 words */
  | { phase: 'one-by-one'; words: number[]; reason: 'off' | 'unavailable' }
  /** 另一个标签页正在复习：给「在这里继续」（takeOver） */
  | { phase: 'elsewhere' }
  /** 先看这一步学习材料（module 对应的内容按 word.wordId 取），看完点 next(key) */
  /** look：要先看的几张学习材料里的第几张、一共几张 */
  | { phase: 'material'; key: string; word: WordInfo; module: MaterialModule; look: { at: number; total: number }; progress: RoundProgress; note: RoundNote | null }
  /**
   * 一道题。word 是这道题考的词，多半就是答案：答完（stage 为 result）之前不能显示它的汉字、拼音、意思，也不能放它的录音。
   * 听音题（question.type 是 listen）答完之前也不能放各个选项的录音（optionAudio），一放就知道选哪个
   */
  | {
    phase: 'question';
    key: string;
    word: WordInfo;
    /** options 已经是要显示的顺序 */
    question: ReviewQuestion;
    /** answer 作答；again 第一次选错、划掉 eliminated 再选；result 看结果；copy 填字题照着再写 */
    stage: 'answer' | 'again' | 'result' | 'copy';
    eliminated: string[];
    /** 打整词：第一个字给出来了（学习者点的，或者上次答错、一打开就给） */
    hinted: boolean;
    result: { answer: string; correct: boolean; firstTry: boolean; comesBack: boolean } | null;
    /** 这一轮末尾的重考 */
    repeat: boolean;
    streak: number;
    progress: RoundProgress;
    note: RoundNote | null;
  }
  | {
    phase: 'summary';
    words: WordSummary[];
    /** saving 正在交；saved 都交上了；waiting 没交上，存在本机，连上网会自动补 */
    saving: 'saving' | 'saved' | 'waiting';
    /** 下次复习时间、辨析、还剩几个词：交上作答以后才去查，查不到也算 ready */
    details: 'loading' | 'ready';
    contrasts: ContrastLink[];
    /** 今天还有几个词要复习（没做完的里剩下的也算）；不知道为 null */
    dueLeft: number | null;
    /** 这一轮进不来、要用旧的练习页做的词 */
    oneByOne: number[];
    note: RoundNote | null;
  };
