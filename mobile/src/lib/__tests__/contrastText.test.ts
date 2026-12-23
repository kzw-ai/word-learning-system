import { parseExample, parsePhrases, splitDifference } from '../contrastText';

describe('辨析讲解拆成一条一条的', () => {
  it('例句：中文、改对的句子、英文、说明', () => {
    expect(parseExample('✓ 昨天发生了一件事。 (Something happened yesterday.)')).toEqual({
      right: true, chinese: '昨天发生了一件事。', fixed: undefined, english: 'Something happened yesterday.', note: undefined,
    });
    expect(parseExample('✗ 我发生了问题。 → 我发现了问题。 (I found a problem.) 发生 has no person as its subject.')).toEqual({
      right: false, chinese: '我发生了问题。', fixed: '我发现了问题。', english: 'I found a problem.', note: '发生 has no person as its subject.',
    });
  });

  it('搭配一行两条，英文里的斜线不当成分隔', () => {
    expect(parsePhrases('· 发生事故 ✓ (an accident happens) / 发现事故 ✓ (discover an accident)')).toEqual([
      { right: true, chinese: '发生事故', english: 'an accident happens' },
      { right: true, chinese: '发现事故', english: 'discover an accident' },
    ]);
    expect(parsePhrases('· 要考虑 ✓ (need to consider / should consider)')).toHaveLength(1);
  });

  it('去掉和词卡重复的释义行；拆不开的照原样留着', () => {
    const text = '出现 chūxiàn = to appear; 发生 fāshēng = to happen\n1. First point.\nCollocations:\n· 出现问题 ✓ / 发生问题 ✓';
    const { points, phrases } = splitDifference(text);
    expect(points).toEqual(['1. First point.']);
    expect(phrases).toHaveLength(1);
    expect(splitDifference('Only text\nCollocations:\nnothing marked')).toEqual({
      points: ['Only text', 'Collocations:', 'nothing marked'], phrases: [],
    });
  });
});
