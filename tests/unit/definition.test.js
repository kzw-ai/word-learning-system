// 释义拆成一条一条的意思（src/lib/definition.ts 的 splitMeanings、splitAsides、splitLastAside、definitionSenses）。用法：node --test tests/unit/definition.test.js
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { curly, definitionSenses, loosen, splitAsides, splitLastAside, splitMeanings } = require('./load_ts').loader()('src/lib/definition');

test('短的词里的连字符不断行', () => {
  assert.equal(curly('to ask a yes-or-no question'), 'to ask a yes\u2011or\u2011no question');
  assert.equal(curly('state-of-the-art, fast (-ly)'), 'state-of-the-art, fast (\u2011ly)', '长的照常断');
});

test('窄栏里：十二个字母以内的意思连着，再长的可以在词间折行', () => {
  const text = 'to\u00a0rest; to\u00a0take\u00a0a\u00a0break; apple\u00a0(only\u00a0in\u00a0苹果)';
  assert.equal(loosen(text), 'to\u00a0rest; to take a break; apple (only in 苹果)');
  assert.equal(loosen('in\u00a0a\u00a0苹果树上'), 'in a 苹果树上', '汉字算两个字母宽');
});

test('大字释义：最后一句长的补充另起一行', () => {
  const plain = text => { const { main, aside } = splitLastAside(text); return [main.replace(/\u00a0/g, ' '), aside]; };
  assert.deepEqual(plain('to spend (time); to celebrate (a birthday, a holiday)'), ['to spend (time); to celebrate', '(a birthday, a holiday)']);
  assert.deepEqual(plain('to wait (for)'), ['to wait (for)', null], '很短的是一口气读的');
  assert.deepEqual(plain('(read guo) used after a verb'), ['(read guo) used after a verb', null], '不在最后');
  assert.deepEqual(plain('(only a sound)'), ['(only a sound)', null], '整条都在括号里');
});

test('按分号拆开；分号在括号里的不拆；接回去和原来一样', () => {
  const cases = {
    'to think; to believe; to consider': ['to think', 'to believe', 'to consider'],
    'to put; to set off (fireworks; crackers); to give (a holiday)': ['to put', 'to set off (fireworks; crackers)', 'to give (a holiday)'],
    'minute (unit of time); point (in a game; or a (hard; long) test)': ['minute (unit of time)', 'point (in a game; or a (hard; long) test)'],
    'carefully': ['carefully'],
    // 素材里括号没写全：后面的都算一条，不丢字
    'to fix (a price; to set': ['to fix (a price; to set'],
    '': [''],
  };
  Object.entries(cases).forEach(([text, meanings]) => {
    assert.deepEqual(splitMeanings(text), meanings);
    assert.equal(meanings.join('; '), text);
  });
});

test('括号里的补充拆出来，去掉以后还通顺；整条都是括号、括号没写全、套着的不拆', () => {
  const cases = {
    'to receive (praise, an education, punishment etc)': 'to receive',
    '(of weather, environment, etc.) warm': 'warm',
    'within (a time or range), as in 三天内 (within three days)': 'within, as in 三天内',
    'to know (sb) well': 'to know well',
    'carefully': 'carefully',
    '(classifier used before a noun)': '(classifier used before a noun)',
    'to fix (a price': 'to fix (a price',
    'point (in a (hard) game)': 'point (in a (hard) game)',
  };
  Object.entries(cases).forEach(([text, short]) => {
    const parts = splitAsides(text);
    assert.equal(parts.join(''), text);
    assert.equal(parts.filter((_, i) => i % 2 === 0).join(''), short);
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
    assert.deepEqual(definitionSenses(raw).map(({ pos, text }) => [pos, text.replace(/\u00a0/g, ' ')]), senses);
  });
});
