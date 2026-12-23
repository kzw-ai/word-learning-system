import { definitionParts, definitionPlain, definitionSenses, keepMeanings, tidyDefinition } from '../definition';

describe('tidyDefinition', () => {
  it('去掉量词、反义词，繁简并列只留简体', () => {
    expect(tidyDefinition('n. sofa (CL:條|条,張|张)')).toBe('n. sofa');
    expect(tidyDefinition('n. key (for a lock); CL: 把')).toBe('n. key (for a lock)');
    expect(definitionParts('n. sofa; CL:條|条,張|张 | adj. soft')).toEqual(['n. sofa', 'adj. soft']);
    expect(tidyDefinition('similar to 於|于[yu2]')).toBe('similar to 于');
    expect(tidyDefinition('adj. first-rate(opp. 最坏 )')).toBe('adj. first-rate');
  });

  it('括号统一成半角，和前后的单词隔开，friend(s) 不拆', () => {
    expect(tidyDefinition('adj. （ of weather ） warm')).toBe('adj. (of weather) warm');
    expect(tidyDefinition('n. toilet(room)')).toBe('n. toilet (room)');
    expect(tidyDefinition('n. friend(s)')).toBe('n. friend(s)');
  });
});

describe('释义按词性拆开', () => {
  it('词性写全称，兼类的两个都写；不露出竖线', () => {
    expect(definitionSenses('n. science | adj. scientific')).toEqual([
      { pos: 'noun', text: 'science' },
      { pos: 'adjective', text: 'scientific' },
    ]);
    expect(definitionSenses('aux. can')).toEqual([{ pos: 'modal verb', text: 'can' }]);
    expect(definitionSenses('v./adj. open')[0].pos).toBe('verb / adjective');
    expect(definitionSenses('suf. noun suffix | pref. ordinal prefix | onom. bang').map(sense => sense.pos)).toEqual(['suffix', 'prefix', 'sound word']);
    expect(definitionSenses('surname Li')).toEqual([{ pos: null, text: 'surname\u00a0Li' }]);
    expect(definitionSenses(null)).toEqual([]);
  });

  it('不带词性的写成一行', () => {
    expect(definitionPlain('n. sofa (CL:條|条) | adj. soft')).toBe('sofa; soft');
  });

  it('短的一条意思折行时不拆开，长的照常折', () => {
    expect(keepMeanings('to need to; must')).toBe('to\u00a0need\u00a0to; must');
    const long = 'to be on very good terms with someone';
    expect(keepMeanings(long)).toBe(long);
  });
});
