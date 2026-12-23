import type { LearningSessionState } from '@/context/LearningSessionContext';
import { atPosition, atStudyStep, partwayWord, resumePosition, type UnfinishedWord } from '../resume';

const session = (over: Partial<LearningSessionState>) => ({ wordId: 5, word: '认真', module: 'collocation', ...over }) as LearningSessionState;
const elsewhere: UnfinishedWord = { wordId: 9, word: '发生', module: 'sentence' };

describe('学到一半的词', () => {
  it('学习位置停在五步之一才算学着；停在自评、看板的不算', () => {
    expect(atStudyStep(session({}))).toBe(true);
    expect(atStudyStep(session({ module: 'entrance' }))).toBe(false);
    expect(atStudyStep(session({ wordId: undefined }))).toBe(false);
  });

  it('这台设备上停着的、第一轮没练完的优先', () => {
    expect(partwayWord(session({}), { wordId: 5, practiced: false }, elsewhere)).toMatchObject({ wordId: 5, word: '认真', module: 'collocation' });
  });

  it('位置是从服务器取回来的（没有从哪一步进来）：用学习记录里同一个词的补上，别的词的不用', () => {
    const recorded: UnfinishedWord = { wordId: 5, word: '认真', module: 'word', entryModule: 'word', vksLevel: 'B', recommendationId: 7 };
    const found = partwayWord(session({ entryModule: null }), { wordId: 5, practiced: false }, recorded);
    expect(found).toMatchObject({ module: 'collocation', entryModule: 'word', vksLevel: 'B', recommendationId: 7 });
    expect(partwayWord(session({ entryModule: null }), { wordId: 5, practiced: false }, { ...elsewhere, entryModule: 'word' })?.entryModule).toBeUndefined();
  });

  it('学习位置就是它才不用再写：缺了从哪一步进来、还带着复习模式的都要写', () => {
    const word: UnfinishedWord = { wordId: 5, word: '认真', module: 'collocation', entryModule: 'word' };
    expect(atPosition(session({ entryModule: 'word' }), word)).toBe(true);
    expect(atPosition(session({ entryModule: null }), word)).toBe(false);
    expect(atPosition(session({ entryModule: 'word', reviewMode: true }), word)).toBe(false);
    expect(atPosition(session({ entryModule: 'word', module: 'word' }), word)).toBe(false);
    expect(atPosition(session({ entryModule: null }), { ...word, entryModule: undefined })).toBe(true);
  });

  it('停着的那个已经练完了、或中间去复习了别的词：用服务器推出来的', () => {
    expect(partwayWord(session({}), { wordId: 5, practiced: true }, elsewhere)).toBe(elsewhere);
    expect(partwayWord(session({ module: 'exercise' }), null, elsewhere)).toBe(elsewhere);
    expect(partwayWord(session({}), { wordId: 5, practiced: true }, null)).toBeNull();
  });

  it('服务器给的步骤这一版不认识：不带去一个打不开的地方', () => {
    expect(partwayWord(session({ module: 'entrance' }), null, { ...elsewhere, module: 'entrance' })).toBeNull();
  });

  it('接着学时清掉复习模式：练完去的是小结，不是复习列表', () => {
    expect(resumePosition(elsewhere)).toMatchObject({ wordId: 9, word: '发生', module: 'sentence', reviewMode: null, recommendationId: null });
  });
});
