import type { WordData } from '@/hooks/useWordData';
import type { ExerciseQuestionPayload } from '../types';
import { answerPhrase, answerSentence, firstMeaning, firstSense, hasLongOptions, questionTitle } from '../exercise/questions';
import { describeHandwriting, gradeTyped, needsHanzi, writtenAnswerText } from '../exercise/answers';
import { fitsTiles } from '@/components/exercise/PhraseStem';

jest.mock('@react-native-async-storage/async-storage', () => ({ __esModule: true, default: {} }));

const word = {
  id: 245,
  hanzi: '顺利',
  pinyin: 'shùnlì',
  definition: 'adj. smooth; going well | adv. smoothly; without a hitch',
  characters: [],
  collocations: [{ collocation: '考试（二级） 顺利', pinyin: '考试/kǎoshì 顺利/shùnlì', translation: 'the exam goes smoothly', audio: '/a.mp3' }],
  examples: [{ sentence: '真没想到，找工作这么顺利。', pinyin: '真/zhēn 没/méi 想到/xiǎngdào ， 找/zhǎo 工作/gōngzuò 这么/zhème 顺利/shùnlì 。', translation: 'I never expected it.', audio: '/b.mp3' }],
} as WordData;
const question = (q: Partial<ExerciseQuestionPayload>): ExerciseQuestionPayload => ({ id: 'q', type: 'collocation', question: '考试 ( )', options: [], correctAnswer: '顺利', ...q });

describe('答完以后给学习者看、听的那一条', () => {
  it('搭配：带上词条里的拼音和录音，英文用题目自己的', () => {
    expect(answerPhrase(question({ gloss: 'to do well on an exam' }), word)).toEqual({ text: '考试顺利', pinyin: 'kǎoshì shùnlì', translation: 'to do well on an exam', audio: '/a.mp3' });
    expect(answerPhrase(question({ question: '生活 ( )' }), word)).toEqual({ text: '生活顺利', pinyin: '', translation: '', audio: undefined });
    expect(answerPhrase(question({ type: 'definition' }), word)).toBeNull();
  });

  it('整句：填字题去掉括号里的拼音提示，正好是词条的例句就带上拼音、翻译、录音和分词', () => {
    const answer = answerSentence(question({ type: 'fill_word', question: '真没想到，找工作这么顺 ( l ) 。', correctAnswer: '利' }), word);
    expect(answer).toMatchObject({ text: '真没想到，找工作这么顺利。', translation: 'I never expected it.', audio: '/b.mp3', segmented: word.examples[0].pinyin });
    expect(answer?.pinyin).toBe('Zhēn méi xiǎngdào, zhǎo gōngzuò zhème shùnlì.');
    expect(answerSentence(question({ type: 'choose_word', question: '一切 ( ) 。' }), null)).toEqual({ text: '一切顺利。', pinyin: '', translation: '' });
  });
});

describe('题目和面板里省字的规矩', () => {
  it('说明按题型和作答方式写', () => {
    expect(questionTitle('fill_word', 'type')).toBe('Type the missing character');
    expect(questionTitle('choose_word', 'write')).toBe('Complete the sentence');
  });

  it('有英文或四个字以上的选项排成一列', () => {
    expect(hasLongOptions(['一会儿', '难'])).toBe(false);
    expect(hasLongOptions(['公共汽车', '难'])).toBe(true);
    expect(hasLongOptions(['to go'])).toBe(true);
  });

  it('只写第一个词性、第一条意思，括号里的分号不拆', () => {
    expect(firstSense(word.definition, true)).toBe('smooth; going\u00a0well');
    expect(firstMeaning('the exam goes smoothly; to do well on an exam')).toBe('the exam goes smoothly');
    expect(firstMeaning('to bring (sth; sb) here')).toBe('to bring (sth; sb) here');
  });

  it('搭配题：整条短、正好缺一个词的拆成词块', () => {
    expect(fitsTiles('考试 ( )', ['顺利', '一会儿'], '顺利', '顺利')).toBe(true);
    expect(fitsTiles('因为今天天气不好 ( )', ['顺利', '难'], '顺利', '顺利')).toBe(false);
    expect(fitsTiles('顺 ( )', ['利', '力'], '利', '顺利')).toBe(false);
  });
});

describe('判分', () => {
  it('只打了拼音、汉字里夹着拼音的不算一次作答', () => {
    expect(needsHanzi('shun', '利')).toBe(true);
    expect(needsHanzi('li利', '利')).toBe(true);
    expect(needsHanzi('例', '利')).toBe(false);
  });

  it('打字严格相等，另一种也对的写法也算对', () => {
    expect(gradeTyped(' 利 ', '利')).toBe(true);
    expect(gradeTyped('改', '改变')).toBe(false);
    expect(gradeTyped('父', '傅', ['父'])).toBe(true);
  });

  it('手写错了说清楚差在哪，上报配对情况', () => {
    const result = { correct: false, matched: 5, expected: 7, extra: 0, meanCost: 0 };
    expect(describeHandwriting(result)).toBe('Matched 5 of 7 strokes.');
    expect(describeHandwriting({ ...result, extra: 1 })).toBe('Check the stroke count and shape.');
    expect(describeHandwriting({ ...result, matched: 7, extra: 1 })).toBe('Looks like there are extra strokes.');
    expect(describeHandwriting({ ...result, matched: 7 })).toBeNull();
    expect(writtenAnswerText({ result, writtenAs: '利' })).toBe('[handwriting 5/7 strokes, 0 extra]');
    expect(writtenAnswerText({ result: { ...result, correct: true }, writtenAs: '利' })).toBe('利');
  });
});
