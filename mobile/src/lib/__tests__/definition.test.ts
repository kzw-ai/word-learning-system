import { definitionLine, definitionParts, tidyDefinition } from '../definition';

describe('tidyDefinition', () => {
  it('去掉量词、反义词，繁简并列只留简体', () => {
    expect(tidyDefinition('n. sofa (CL:條|条,張|张)')).toBe('n. sofa');
    expect(tidyDefinition('n. key (for a lock); CL: 把')).toBe('n. key (for a lock)');
    expect(definitionLine('n. sofa; CL:條|条,張|张 | adj. soft')).toBe('n. sofa; adj. soft');
    expect(tidyDefinition('similar to 於|于[yu2]')).toBe('similar to 于');
    expect(tidyDefinition('adj. first-rate(opp. 最坏 )')).toBe('adj. first-rate');
  });

  it('括号统一成半角，和前后的单词隔开，friend(s) 不拆', () => {
    expect(tidyDefinition('adj. （ of weather ） warm')).toBe('adj. (of weather) warm');
    expect(tidyDefinition('n. toilet(room)')).toBe('n. toilet (room)');
    expect(tidyDefinition('n. friend(s)')).toBe('n. friend(s)');
  });
});

describe('definitionLine', () => {
  it('词性之间用分号，不露出竖线', () => {
    expect(definitionParts('n. science | adj. scientific')).toEqual(['n. science', 'adj. scientific']);
    expect(definitionLine('n. sofa (CL:條|条) | adj. soft')).toBe('n. sofa; adj. soft');
    expect(definitionLine(null)).toBe('');
  });
});
