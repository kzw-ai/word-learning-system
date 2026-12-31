import type { WordNotes } from './wordNotes';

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
  /** 以前学过的别的词里有这个字、读音也相同（五级的字换了意思的不算）。一、二级和五级的词带，没有这一项就当没学过 */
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
  /** 写法、读音都一样的另一个词是什么意思（四级的「两」：two）；没有这样的词是 null，旧接口没有这个字段 */
  notMeaning?: string | null;
  examples: WordExample[];
  collocations: WordCollocation[];
  characters: WordCharacter[];
  /** 带出的词，只有一、二级的单字词有（data/word_builds.json） */
  builds?: WordBuild[];
  /** 五级的词：偏书面还是口语、怎么用、和哪个词容易混（见 wordNotes.ts，用 notesFrom 取）。三样都没有的词没有这一项 */
  notes?: WordNotes;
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
  /** 看词选意思：多音字要带上的拼音，别的词为空 */
  pinyin?: string | null;
}

export interface ExerciseQuestionPayload {
  id: string;
  type: ExerciseQuestionType;
  /** 五级只在复习里出的两种题：sentence 没见过的句子里选词（type 是 collocation），typed 打出整个词（type 是 fill_word）。平常的题没有。见 exercise/upper.ts */
  face?: 'sentence' | 'typed';
  /** 上面两种题的整句。英文是 translation：选词的答完才显示，打整词的和题面一起显示 */
  sentence?: string;
  /** 上面两种题整句的录音（空的用浏览器朗读），听音题放的录音 */
  audio?: string;
  /** 打整词：也说得通的词。打了它不算错，请他换一个 */
  also?: string[];
  /** 打整词：题干和答案的版本，随题存下来，交作答时原样带回。旧轮次没有 */
  contentVersion?: string;
  /** 打整词：上次答错了，一打开就给第一个字 */
  startWithHint?: boolean;
  question: string;
  options: string[];
  /** 中文选项的发音地址（晓晓录音，见 学习资料制作/工具/step8b_option_audio.py）；没有的选项用浏览器朗读 */
  optionAudio?: Record<string, string>;
  /** 别的选项是什么意思（短释义），选错了告诉学习者；不含正确答案，多音字、素材里没有的也没有。旧后端没有这个字段 */
  optionMeaning?: Record<string, string>;
  /** 听音题：各选项怎么读，选错了写出来（买 mǎi: to buy）。拿不准读音的没有，旧后端没有这个字段 */
  optionPinyin?: Record<string, string>;
  /** 看词选意思（只在混合复习里）：别的选项各是哪个词的意思 */
  optionWord?: Record<string, string>;
  /** 搭配题：这条搭配的英文意思，显示在题干下面。只给一个词和括号时几乎什么词都能接上，有了意思才只有一个答案 */
  gloss?: string | null;
  correctAnswer: string;
  feedback?: string;
  /** 一、二级的填字题、五级的两种题（face）：整句的英文。旧后端没有，用词条里的 */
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
  /** 五级的词，同 WordResponse 的 notes；别的词是空对象。旧后端没有 */
  notes?: WordNotes;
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
