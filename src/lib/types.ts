export interface WordCharacter {
  character: string;
  pinyin: string;
  definition: string;
  audio: string;
}

export interface WordCollocation {
  collocation: string;
  /** 拼音行，写法同例句（「改变/gǎibiàn 不/bu 了/liǎo」）；没有时为空 */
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
  definition: string;
  hanzi?: string;
  /** 整词发音地址（/api/audio/<指纹>.mp3）；空字符串表示没有音频文件，用浏览器朗读 */
  audio?: string;
  /** 单字词另有一个常用读音（得 děi / de）：自评时要带上拼音，不然学习者按另一个读音自评。旧接口没有 */
  ambiguousReading?: boolean;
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
  /** 中文选项的发音地址（晓晓录音，见 学习资料制作/工具/step8b_option_audio.py）；没有的选项用浏览器朗读 */
  optionAudio?: Record<string, string>;
  /** 别的选项是什么意思（短释义），选错了告诉学习者；不含正确答案，多音字、素材里没有的也没有。旧后端没有这个字段 */
  optionMeaning?: Record<string, string>;
  /** 看词选意思（只在混合复习里）：别的选项各是哪个词的意思 */
  optionWord?: Record<string, string>;
  /** 搭配题：这条搭配的英文意思，显示在题干下面。只给一个词和括号时几乎什么词都能接上，有了意思才只有一个答案 */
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
