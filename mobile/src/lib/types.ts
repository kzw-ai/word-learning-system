// 源文件：src/lib/types.ts（网页版）。纯类型定义，改动需与网页版同步。
import type { UnfinishedWord } from '@/lib/resume';
import type { StudyCalendar } from '@/lib/studyCalendar';

/** 学几级的词，都按 2025 年的新大纲 */
export type Level = 1 | 2 | 3 | 4;

/** 学完了的那一级、它有几个词，和接着去哪一级 */
export interface FinishedLevel {
  level: Level;
  words: number;
  next: Level;
}

/** 字的一个部件 */
export interface CharacterPart {
  part: string;
  /** 表示意思、表示读音、古时表音现在不准了，还是现在只剩字形 */
  role: 'meaning' | 'sound' | 'old sound' | 'shape';
  /** 表示意思的：英文意思 */
  meaning?: string;
  /** 表示读音的：它自己的读音。它自己不常用、读音帮不上忙的没有 */
  pinyin?: string;
  /** 它是这个字的哪几笔（从 0 数，同 hanzi-writer-data 的笔画）；分不出来的没有 */
  strokes?: number[];
}

export interface WordCharacter {
  character: string;
  pinyin: string;
  definition: string;
  audio: string;
  /** 以下三项只有一、二级词的字有（data/character_parts.json）：部件、一句讲解、同部件的字 */
  parts?: CharacterPart[];
  note?: string;
  family?: { part: string; meaning?: string; chars: { character: string; pinyin: string; definition: string }[] };
  /** 以前学过的别的词里有这个字、读音也相同。只有一、二级的词带，没有这一项就当没学过 */
  known?: boolean;
}

/** 单字词带出的词（水 → 水果） */
export interface WordBuild {
  hanzi: string;
  pinyin: string;
  definition: string;
}

export interface WordCollocation {
  collocation: string;
  /** 拼音行，写法同例句（「改变/gǎibiàn 不/bu 了/liǎo」）；旧接口没有 */
  pinyin?: string;
  translation: string;
  audio: string;
}

export interface WordExample {
  sentence: string;
  pinyin: string;
  translation: string;
  audio: string;
}

export interface WordResponse {
  id: number;
  pinyin: string;
  /** 有两个常用读音的单字词：自评时要写出问的是哪一个 */
  ambiguousReading?: boolean;
  /** 写法、读音都一样的另一个词是什么意思（四级的「两」：two）；没有这样的词是 null，旧接口没有这个字段 */
  notMeaning?: string | null;
  definition: string;
  hanzi?: string;
  /** 整词发音地址（/api/audio/<指纹>.mp3）；空字符串表示没有音频文件，用 TTS 朗读 */
  audio?: string;
  examples: WordExample[];
  collocations: WordCollocation[];
  characters: WordCharacter[];
  /** 带出的词，只有一、二级的单字词有（data/word_builds.json） */
  builds?: WordBuild[];
  /** 照片（/word-photos/<指纹>.webp，正方形），只有一、二级能拍出来的词有（data/word_photos.json） */
  photo?: string;
}

export interface WordSummary {
  id: number;
  pinyin: string;
  definition: string;
}

export type ExerciseQuestionType = 'definition' | 'collocation' | 'fill_word' | 'choose_word';

/** 笔画的外框 [左, 下, 右, 上]：1024 见方，纵轴朝上（同 hanzi-writer-data） */
export type GlyphBox = [number, number, number, number];

/** 补部件题的一个选项。部件一律用笔画画：照 char 这个字里的 strokes 那几笔（𠃓、𢀖、⺍ 这些字体里没有） */
export interface PartOption {
  part: string;
  char: string;
  strokes: number[];
  box: GlyphBox;
  /** 它表示什么意思，或者自己读什么：选错了告诉学习者 */
  meaning?: string;
  pinyin?: string;
}

/** 补部件（只有一、二级的词有，由 scripts/import_hsk12.py 从素材生成）：一个字缺一块，从四个部件里选 */
export interface PartPuzzle {
  /** 哪个字，缺的是它的哪几笔、在哪一块 */
  char: string;
  strokes: number[];
  box: GlyphBox;
  answer: string;
  options: PartOption[];
  /** 缺的部件在这个字里管意思还是读音，和字页上的那句讲解 */
  about: Pick<CharacterPart, 'role' | 'meaning' | 'pinyin'>;
  note?: string;
}

/** 连词成句（只有一、二级的词有）：把词块排成一句话 */
export interface OrderPuzzle {
  /** 正确顺序的词块，标点跟着词块 */
  tiles: string[];
  /** 别的也算对的顺序 */
  accept: string[][];
  sentence: string;
  /** 拼音行（写法同例句）、英文、录音 */
  pinyin: string;
  translation: string;
  audio: string;
  /** 每块词块的拼音，和 tiles 一一对应，不带标点，句首的普通词不大写。旧后端没有，字和拼音对不上的也没有 */
  tilePinyin?: string[];
  /** 含要考的词的是第几块（从 0 起） */
  target?: number;
}

/**
 * 不算进复习次数、掌握度和排期的几种题：听音选词、看词选意思、补部件、连词成句。
 * 三、四级只在混合复习里出前两种；后两种只有一、二级的词有
 */
export type ExtraQuestionType = 'listen' | 'meaning' | 'part' | 'order';

/** 练习页、混合复习里的一道题：论文的几种，加上面几种。整理成同样的形状 */
export interface PracticeQuestion extends Omit<ExerciseQuestionPayload, 'type'> {
  type: ExerciseQuestionType | ExtraQuestionType;
  /** 听音题放的录音 */
  audio?: string;
  /** 看词选意思：多音字要带上的拼音，别的词为空 */
  pinyin?: string | null;
}

export interface ExerciseQuestionPayload {
  id: string;
  type: ExerciseQuestionType;
  question: string;
  options: string[];
  /** 中文选项的发音地址；没有的选项用 TTS 朗读 */
  optionAudio?: Record<string, string>;
  /** 别的选项是什么意思 {选项: 短释义}：选错了告诉学习者选的那个词的意思。旧接口没有，素材里没有的词也不带 */
  optionMeaning?: Record<string, string>;
  /** 听音题：各选项怎么读，选错了写出来（买 mǎi: to buy）。拿不准读音的没有，旧后端没有这个字段 */
  optionPinyin?: Record<string, string>;
  /** 看词选意思（只在混合复习里）：别的选项各是哪个词的意思 */
  optionWord?: Record<string, string>;
  /** 搭配题：这条搭配的英文意思，显示在题干下面 */
  gloss?: string | null;
  correctAnswer: string;
  feedback?: string;
  /** 一、二级的填字题：整句的英文。旧后端没有，用词条里的 */
  translation?: string;
  /** 一、二级的题：题干那句话（那条搭配）的拼音行，标在每个词上面。含要考的词的，答完以前不显示那一个 */
  reading?: string;
  /** 补部件。填字题带着它时先补部件，学习者可以改成手写 */
  part?: PartPuzzle;
  /** 连词成句 */
  order?: OrderPuzzle;
}

export interface ExerciseSetResponse {
  wordId: number;
  word: string;
  /** 整词的拼音。词条接口出错时补部件的题面用它。旧后端没有 */
  pinyin?: string;
  definition: string;
  options: string[];
  questionCount: number;
  questions: PracticeQuestion[];
}

export interface UserProfileSummary {
  userId: string;
  username?: string;
  languageLevel?: string;
  nativeLanguage?: string;
  createdAt?: string | null;
  updatedAt?: string | null;
  wordsStudied?: number;
  lastStudied?: string | null;
  lastSession?: {
    wordId?: number | null;
    word?: string | null;
    moduleType?: string | null;
    sessionType?: string | null;
    startedAt?: string | null;
  };
}

export interface RecentSessionSummary {
  sessionId: string;
  wordId?: number | null;
  word?: string | null;
  moduleType?: string | null;
  sessionType?: string | null;
  startTime?: string | null;
  endTime?: string | null;
  durationSeconds?: number | null;
}

// —— 今日复习 / 学习看板 ——
export interface ReviewItem {
  word_id: number;
  word: string;
  pinyin?: string;
  mastery_level: number;
  days_overdue: number;
  review_count: number;
  priority_score: number;
  recommended_module: string;
  /** 还要复习几次（各题型中最多的那个），0 表示已达标、进入长期巩固 */
  reviews_remaining?: number;
  /** 还需复习的题型 */
  review_types?: string[];
  /** 最近一次作答是错的 */
  missed_last_time?: boolean;
}

export interface Recommendation {
  type: string;
  priority: string;
  /** 暂时没有任务（all_caught_up）时为空 */
  word_id: number | null;
  word?: string;
  reason: string;
  recommended_module: string | null;
  confidence: number;
  estimated_time: number;
  recommendationId?: number | null;
  next_review_at?: string | null;
  /** 学到一半的词（见 lib/resume.ts）；旧接口没有 */
  unfinished?: UnfinishedWord | null;
  /** 这一级学完了（all_caught_up 时） */
  finishedLevel?: FinishedLevel;
}

export interface DashboardData {
  overallProgress: {
    totalWords: number;
    /** 没选过的也是 4，看 levelChosen */
    hskLevel?: Level;
    /** 服务器上选过等级。旧后端没有这一项 */
    levelChosen?: boolean;
    /** 各级的词一共几个、学过几个（键是 "1" 到 "4"）。旧后端只有三、四级 */
    levels?: Record<string, { words: number; studied: number }>;
    /** 这一级学完、没有新词了才有 */
    finishedLevel?: FinishedLevel;
    studiedWords: number;
    masteredWords: number;
    averageMastery: number;
  };
  todayStats: {
    studyTimeMinutes: number;
    wordsReviewed: number;
    exercisesCompleted: number;
    averageAccuracy: number;
  };
  recommendations: Recommendation[];
  dueReviews: number;
  /** 到期的是哪些词；旧接口没有 */
  dueWordIds?: number[];
  /** 还没到期的词里最早的那个什么时候到（UTC 字符串）；旧接口没有 */
  nextReviewAt?: string | null;
  /** 哪天练过、哪天要复习；旧接口没有 */
  calendar?: StudyCalendar;
  /** 最近 30 天各题型的正确率，再练的那几次也算 */
  accuracyByType?: { questionType: string; accuracy: number; totalAttempts: number }[];
  strengths: string[];
  weaknesses: string[];
}

// —— 易混淆词辨析 ——
export interface ConfusableWord {
  id: number;
  /** 后端从 character 表拼出；拼不出时为 null，此时只能显示拼音 */
  hanzi: string | null;
  pinyin: string;
  definition: string;
  /** 整词发音地址；没有时用 TTS 朗读 */
  audio?: string | null;
}

export interface ConfusablePair {
  id: number;
  word1: ConfusableWord;
  word2: ConfusableWord;
  reason: string;
  /** 「为什么会混」里的比例出自哪个语料库 */
  reason_source?: string | null;
  difference: string;
  examples: string;
  tips: string;
  difficulty_level: number;
  /** 辨析题：句子来自学习材料里的例句，两个选项是这两个词 */
  questions?: ContrastQuestion[];
  /** 一、二级：例句、常见错误里各句的拼音行 */
  readings?: Record<string, string>;
}

export interface ContrastQuestion {
  stem: string;
  options: string[];
  correct_answer: string;
  /** 英文讲解：为什么这句用这个词，答完显示 */
  explanation?: string;
  /** 一、二级：题干填好以后的拼音行 */
  reading?: string;
  /** 一、二级：整句的英文，答完才显示（先给的话，多半看英文就知道选哪个） */
  translation?: string;
  /** 后端按题干、选项、答案算出的版本号；作答时带回去，题目改过时后端返回 409 */
  version: string;
}
