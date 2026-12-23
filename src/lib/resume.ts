import type { LearningSessionState } from '@/src/context/LearningSessionContext';

/** 学一个词的五步。停在其中一步、第一轮练习又没做完，就是「学到一半」。自评、看板不算 */
export const STUDY_STEPS = ['character', 'word', 'collocation', 'sentence', 'exercise'];

/** 学到一半的词，和回到原处要用的 */
export interface UnfinishedWord {
  wordId: number;
  word: string;
  /** 停在哪一步 */
  module: string;
  /** 这一轮从哪一步进来的（自评决定） */
  entryModule?: string | null;
  vksLevel?: string | null;
  recommendationId?: number | null;
}

/** 学习位置停在一个词的某一步上（选好了词、还停在自评的不算） */
export const atStudyStep = ({ wordId, word, module }: LearningSessionState): boolean =>
  Boolean(wordId && word) && STUDY_STEPS.includes(module ?? '');

/**
 * 学到一半的词。学习位置就停在它上面时以学习位置为准（这台设备上刚翻过的一步，服务器可能还没收到）；
 * 不在它上面时用服务器从学习记录里推出来的那个：学习位置只有一个，中间去复习了别的词、换了设备，就被盖掉了，
 * 首页说的「先复习，再回到这个词」会回不去。
 * current：学习位置上那个词第一轮练完了没有；unfinished：都是到期列表接口带回来的
 */
export const partwayWord = (
  session: LearningSessionState,
  current: { wordId: number; practiced: boolean } | null | undefined,
  unfinished: UnfinishedWord | null | undefined
): UnfinishedWord | null => {
  if (atStudyStep(session) && current?.wordId === session.wordId && !current?.practiced) {
    // 学习位置是从服务器取回来的（换了设备）没有「从哪一步进来」这一项：同一个词的话用学习记录里的，步骤条才画得对
    const recorded = unfinished?.wordId === session.wordId ? unfinished : null;
    return {
      wordId: session.wordId as number,
      word: session.word as string,
      module: session.module as string,
      entryModule: session.entryModule ?? recorded?.entryModule,
      vksLevel: session.vksLevel ?? recorded?.vksLevel,
      recommendationId: session.recommendationId ?? recorded?.recommendationId
    };
  }
  return unfinished && STUDY_STEPS.includes(unfinished.module) ? unfinished : null;
};

/** 学习位置就是它：接着学时不用再写一遍（再写会刷新时间戳，盖掉另一台设备上更新的进度） */
export const atPosition = (session: LearningSessionState, word: UnfinishedWord): boolean =>
  session.wordId === word.wordId && session.module === word.module && !session.reviewMode
  && (session.entryModule ?? null) === (word.entryModule ?? null);

/** 接着学它时写进学习位置的。复习模式要清掉：练完去的是小结，不是复习列表 */
export const resumePosition = (word: UnfinishedWord): Partial<LearningSessionState> => ({
  wordId: word.wordId,
  word: word.word,
  module: word.module,
  entryModule: word.entryModule ?? null,
  vksLevel: word.vksLevel ?? undefined,
  recommendationId: word.recommendationId ?? null,
  reviewMode: null,
  // 用户主动开始：即使内容与原来相同也要刷新时间戳，不能被稍后到的服务器旧状态覆盖
  lastUpdated: new Date().toISOString()
});
