import { blockWidth, CLAUSE_END, clauseBlocks, closeQuote, groupClauses, keepClauses, splitClauses } from '../clauses';

const words = (text: string) => text.split(' ').map(zh => ({ zh }));
/** 每个词自己一块，一个字 10 宽 */
const blocks = (text: string, room: number) =>
  clauseBlocks(groupClauses(words(text).map(word => [word])), run => run[0].zh.length * 10, room, 0)
    .map(block => block.map(run => run[0].zh).join('')).join(' | ');

describe('中文句子按小句断行', () => {
  it('逗号、句号、问号后面算一小句，引号跟着；顿号不算', () => {
    expect(splitClauses('我不知道，你呢？')).toEqual(['我不知道，', '你呢？']);
    expect(splitClauses('他说：“好！”我们走吧。')).toEqual(['他说：', '“好！”', '我们走吧。']);
    expect(splitClauses('苹果、香蕉都好吃。')).toEqual(['苹果、香蕉都好吃。']);
    expect(splitClauses('没有标点')).toEqual(['没有标点']);
    expect(CLAUSE_END.test('雪吗？”')).toBe(true);
    expect(CLAUSE_END.test('苹果、')).toBe(false);
  });

  it('分好词的句子：看每一组最后那个词有没有标点', () => {
    const runs = [words('昨天'), words('下 雨 了，'), words('我'), words('没 去。')];
    expect(groupClauses(runs).map(clause => clause.map(run => run.map(({ zh }) => zh).join('')))).toEqual([['昨天', '下雨了，'], ['我', '没去。']]);
    expect(groupClauses([])).toEqual([]);
  });

  it('一行放得下的小句整块不拆；放不下的从词中间折，接着上一句往下排', () => {
    expect(blocks('今天 很 冷， 你 多 穿 点儿。', 60)).toBe('今天很冷， | 你多穿点儿。');
    // 「今天很冷，」50 宽放得下，后一句 60 宽放不下
    expect(blocks('今天 很 冷， 你 多 穿 点儿。', 50)).toBe('今天很冷， | 你 | 多 | 穿 | 点儿。');
  });

  it('只有一小句的不用管，照常按词折', () => {
    expect(blocks('我 明天 去 学校。', 500)).toBe('我 | 明天 | 去 | 学校。');
  });

  it('几块连着排的宽度算上中间的空', () => {
    expect(blockWidth([10, 20, 30], 6)).toBe(72);
    expect(blockWidth([], 6)).toBe(0);
    expect(clauseBlocks([['a', 'b'], ['c']], () => 10, 25, 6)).toEqual([['a'], ['b'], ['c']]);
    expect(clauseBlocks([['a', 'b'], ['c']], () => 10, 26, 6)).toEqual([['a', 'b'], ['c']]);
  });

  it('写在一个 Text 里的句子：放得下的小句粘住，只在标点后面换行；放不下的只粘住词', () => {
    const shown = (text: string, room: number, pinyin?: string) => keepClauses(text, room, 20, pinyin).replace(/\u2060/g, '-');
    expect(shown('他病了，没来。', 200)).toBe('他-病-了-，没-来-。');
    expect(shown('今天很冷，多穿点儿。', 100, '今天/jīntiān 很/hěn 冷/lěng ， 多/duō 穿/chuān 点儿/diǎnr 。')).toBe('今-天-很-冷-，多-穿-点-儿-。');
    expect(shown('今天很冷，多穿点儿。', 90, '今天/jīntiān 很/hěn 冷/lěng ， 多/duō 穿/chuān 点儿/diǎnr 。')).toBe('今-天很冷，多穿点-儿。');
    // 只有一小句的不粘
    expect(shown('我没去。', 200)).toBe('我没去。');
  });

  it('问号、叹号后面的引号往回收', () => {
    expect(closeQuote('？”')).toEqual(['？', '”']);
    expect(closeQuote('。”')).toEqual(['。”', '']);
    expect(closeQuote('')).toEqual(['', '']);
  });
});
