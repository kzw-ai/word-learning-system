// 填字题的题干：叠字词（爷爷、常常）两个字一起空、一起填，只空一个的话旁边那个就是答案
const test = require('node:test');
const assert = require('node:assert/strict');
const { createElement } = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const { loader } = require('./load_ts');

const Stem = loader()('components/learning/Stem').default;
const draw = props => renderToStaticMarkup(createElement(Stem, { oneChar: true, ...props }));
const blanks = html => html.split('border-dashed').length - 1;
const filled = html => html.split('ring-ios-green').length - 1;

test('叠字词：空位在前面、在后面，都是两个字一起空，题面上看不到那个字', () => {
  for (const [text, word] of [['爷 ( ) 每天早上都去跑步。', '爷爷'], ['弟弟身体不太好， ( ) 常感冒。', '常常'], ['她 ( ) 仅学了三个月汉语。', '仅仅']]) {
    const html = draw({ text, word });
    assert.equal(blanks(html), 2, text);
    assert.ok(!html.includes(word[0]), text);
  }
});

test('叠字词揭晓以后两个字都填上，整句对得上', () => {
  const html = draw({ text: '爷 ( ) 每天早上都去跑步。', word: '爷爷', answer: '爷' });
  assert.equal(filled(html), 2);
  assert.equal(blanks(html), 0);
  assert.ok(html.replace(/<[^>]+>/g, '').includes('爷爷每天早上都去跑步。'));
});

test('别的词照旧只空一个字；叠字词的字在句子别处的不动', () => {
  assert.equal(blanks(draw({ text: '他在银 ( ) 工作。', word: '银行' })), 1);
  assert.equal(blanks(draw({ text: '这个 ( ) 里有很多鱼。', word: '河' })), 1);
  const far = draw({ text: '我 ( ) 刚到家，还没吃饭。', word: '刚刚' });
  assert.equal(blanks(far), 2);
  assert.ok(far.includes('到家'));
});
