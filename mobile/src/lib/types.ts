// 源文件：src/lib/types.ts（网页版）。纯类型定义，改动需与网页版同步。
import type { UnfinishedWord } from '@/lib/resume';
import type { StudyCalendar } from '@/lib/studyCalendar';

export interface WordCharacter {
  character: string;
  pinyin: string;
  definition: string;
  audio: string;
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
  definition: string;
  hanzi?: string;
  /** 整词发音地址（/api/audio/<指纹>.mp3）；空字符串表示没有音频文件，用 TTS 朗读 */
  audio?: string;
  examples: WordExample[];
  collocations: WordCollocation[];
  characters: WordCharacter[];
}

export interface WordSummary {
  id: number;
  pinyin: string;
  definition: string;
}

export type ExerciseQuestionType = 'definition' | 'collocation' | 'fill_word' | 'choose_word';

export interface ExerciseQuestionPayload {
  id: string;
  type: ExerciseQuestionType;
  question: string;
  options: string[];
  /** 中文选项的发音地址；没有的选项用 TTS 朗读 */
  optionAudio?: Record<string, string>;
  /** 别的选项是什么意思 {选项: 短释义}：选错了告诉学习者选的那个词的意思。旧接口没有，素材里没有的词也不带 */
  optionMeaning?: Record<string, string>;
  /** 看词选意思（只在混合复习里）：别的选项各是哪个词的意思 */
  optionWord?: Record<string, string>;
  /** 搭配题：这条搭配的英文意思，显示在题干下面 */
  gloss?: string | null;
  correctAnswer: string;
  feedback?: string;
}

export interface ExerciseSetResponse {
  wordId: number;
  word: string;
  definition: string;
  options: string[];
  questionCount: number;
  questions: ExerciseQuestionPayload[];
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
}

export interface DashboardData {
  overallProgress: {
    totalWords: number;
    hskLevel?: 3 | 4;
    levels?: Record<string, { words: number; studied: number }>;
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
}

export interface ContrastQuestion {
  stem: string;
  options: string[];
  correct_answer: string;
  /** 英文讲解：为什么这句用这个词，答完显示 */
  explanation?: string;
  /** 后端按题干、选项、答案算出的版本号；作答时带回去，题目改过时后端返回 409 */
  version: string;
}
