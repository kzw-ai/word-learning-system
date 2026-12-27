// 填字题题干里的拼音提示拿出来单独说明，汉字之间多出来的空格去掉
const test = require('node:test');
const assert = require('node:assert');
const { loader } = require('./load_ts');

const { parseFillHint, completeSentence } = loader()('src/lib/fillHint');

test('没有提示的题干', () => {
  assert.deepStrictEqual(parseFillHint('我认 ( ) 都很正常。'), { stem: '我认 ( ) 都很正常。', hint: null, initialOnly: false });
});

test('声母和完整拼音分得清', () => {
  assert.deepStrictEqual(parseFillHint('为什么 ( d ) 有人'), { stem: '为什么 ( ) 有人', hint: 'd', initialOnly: true });
  assert.equal(parseFillHint('他的声 ( yīn ) 很大').initialOnly, false);
  // 「嗯」没有元音，声调标在 n 上
  assert.deepStrictEqual(parseFillHint('他“ ( ǹg ) ”了一声。'), { stem: '他“ ( ) ”了一声。', hint: 'ǹg', initialOnly: false });
});

test('两个字之间多出来的空格去掉，空位两边的留着', () => {
  const { stem } = parseFillHint('对，我得努力 改 ( b ) 自己。');
  assert.equal(stem, '对，我得努力改 ( ) 自己。');
  assert.equal(completeSentence(stem, '变'), '对，我得努力改变自己。');
});

test('空位挨着字母的一边留一个空格，和搭配页的写法一样', () => {
  assert.equal(completeSentence('被 X ( )', '发现'), '被 X 发现');
  assert.equal(completeSentence('( ) X 的影响', '受到'), '受到 X 的影响');
});
