import { curly, definitionParts, definitionPlain, definitionSenses, keepMeanings, loosen, splitAsides, splitLastAside, splitMeanings, tidyDefinition } from '../definition';

describe('tidyDefinition', () => {
  it('去掉量词、反义词，繁简并列只留简体', () => {
    expect(tidyDefinition('n. sofa (CL:條|条,張|张)')).toBe('n. sofa');
    expect(tidyDefinition('n. key (for a lock); CL: 把')).toBe('n. key (for a lock)');
    expect(definitionParts('n. sofa; CL:條|条,張|张 | adj. soft')).toEqual(['n. sofa', 'adj. soft']);
    expect(tidyDefinition('similar to 於|于[yu2]')).toBe('similar to 于');
    expect(tidyDefinition('adj. first-rate(opp. 最坏 )')).toBe('adj. first\u2011rate');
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

  it('窄栏里：十二个字母以内的意思连着，再长的可以在词间折行', () => {
    const text = 'to\u00a0rest; to\u00a0take\u00a0a\u00a0break; apple\u00a0(only\u00a0in\u00a0苹果)';
    expect(loosen(text)).toBe('to\u00a0rest; to take a break; apple (only in 苹果)');
    // 汉字算两个字母宽
    expect(loosen('in\u00a0a\u00a0苹果树上')).toBe('in a 苹果树上');
  });
});

describe('splitMeanings', () => {
  it('按分号拆开；分号在括号里的不拆；接回去和原来一样', () => {
    const cases: Record<string, string[]> = {
      'to think; to believe; to consider': ['to think', 'to believe', 'to consider'],
      'to put; to set off (fireworks; crackers); to give (a holiday)': ['to put', 'to set off (fireworks; crackers)', 'to give (a holiday)'],
      'minute (unit of time); point (in a game; or a (hard; long) test)': ['minute (unit of time)', 'point (in a game; or a (hard; long) test)'],
      carefully: ['carefully'],
      // 素材里括号没写全：后面的都算一条，不丢字
      'to fix (a price; to set': ['to fix (a price; to set'],
      '': [''],
    };
    Object.entries(cases).forEach(([text, meanings]) => {
      expect(splitMeanings(text)).toEqual(meanings);
      expect(meanings.join('; ')).toBe(text);
    });
  });
});

describe('splitAsides', () => {
  it('括号里的补充拆出来，去掉以后还通顺；整条都是括号、括号没写全、套着的不拆', () => {
    const cases: Record<string, string> = {
      'to receive (praise, an education, punishment etc)': 'to receive',
      '(of weather, environment, etc.) warm': 'warm',
      'within (a time or range), as in 三天内 (within three days)': 'within, as in 三天内',
      'to know (sb) well': 'to know well',
      carefully: 'carefully',
      '(classifier used before a noun)': '(classifier used before a noun)',
      'to fix (a price': 'to fix (a price',
      'point (in a (hard) game)': 'point (in a (hard) game)',
    };
    Object.entries(cases).forEach(([text, short]) => {
      const parts = splitAsides(text);
      expect(parts.join('')).toBe(text);
      expect(parts.filter((_, i) => i % 2 === 0).join('')).toBe(short);
    });
  });
});

test('词性：缩写换成全称，一、二级直接写全称的也认出来；量词带冒号的拆开，「measure word for …」是整句话不拆', () => {
  const cases = {
    'aux. must | v. to need': [['modal verb', 'must'], ['verb', 'to need']],
    'modal verb can; may (it is allowed)': [['modal verb', 'can; may (it is allowed)']],
    'phrase for a moment | n. noodles': [['phrase', 'for a moment'], ['noun', 'noodles']],
    'suffix side': [['suffix', 'side']],
    'interj. hello (on the phone)': [['interjection', 'hello (on the phone)']],
    'measure word for people': [[null, 'measure word for people']],
    'measure word: some; a few': [['measure word', 'some; a few']],
    'measure word: minutes (how long something takes)': [['measure word', 'minutes (how long something takes)']],
    'measure word: yuan (Chinese money) | measure word for a piece (of bread, meat)':
      [['measure word', 'yuan (Chinese money)'], [null, 'measure word for a piece (of bread, meat)']],
    'num. two (before a measure word)': [['number', 'two (before a measure word)']],
    'pron. you': [['pronoun', 'you']],
  };
  Object.entries(cases).forEach(([raw, senses]) => {
    expect(definitionSenses(raw).map(({ pos, text }) => [pos, text.replace(/\u00a0/g, ' ')])).toEqual(senses);
  });
});

test('短的词里的连字符不断行', () => {
  expect(curly('to ask a yes-or-no question')).toBe('to ask a yes\u2011or\u2011no question');
  // 长的照常断
  expect(curly('state-of-the-art, fast (-ly)')).toBe('state-of-the-art, fast (\u2011ly)');
});

test('大字释义：最后一句长的补充另起一行', () => {
  const plain = (text: string) => { const { main, aside } = splitLastAside(text); return [main.replace(/\u00a0/g, ' '), aside]; };
  expect(plain('to spend (time); to celebrate (a birthday, a holiday)')).toEqual(['to spend (time); to celebrate', '(a birthday, a holiday)']);
  // 很短的是一口气读的
  expect(plain('to wait (for)')).toEqual(['to wait (for)', null]);
  // 不在最后
  expect(plain('(read guo) used after a verb')).toEqual(['(read guo) used after a verb', null]);
  // 整条都在括号里
  expect(plain('(only a sound)')).toEqual(['(only a sound)', null]);
});
