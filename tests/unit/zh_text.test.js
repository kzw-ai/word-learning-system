// 中文句子折行时不拆开的词（src/lib/zhText.ts）：浏览器自带的分词会拆开的，按名单（keepWords.json）改正。用法：node --test tests/unit/zh_text.test.js
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { splitWords } = require('./load_ts').loader()('src/lib/zhText');

const whole = text => splitWords(text).filter(run => run.word).map(run => run.text);
const holds = (text, ...words) => words.forEach(word => assert.ok(whole(text).some(run => run.includes(word)), `${text}：${word} 拆开了，${JSON.stringify(splitWords(text))}`));

test('浏览器会拆开的词不拆开', () => {
  holds('你的鞋子真好看，在哪儿买的？', '好看');
  holds('我去图书馆借书，骑自行车去。', '图书馆', '自行车');
  holds('我今天有点儿累，休息一会儿怎么样？', '有点儿', '一会儿', '怎么样');
});

test('「们」和后缀「儿」跟着前面的词', () => {
  holds('住院的时候，同学们都来看我。', '同学们');
  holds('孩子们在画画儿。', '孩子们', '画画儿');
  assert.ok(!whole('他有一个儿子，一个女儿。').some(run => /个儿/.test(run)), '儿子的「儿」不是后缀');
});

test('两边都说得通时不硬拆：「以后来」里没有「后来」', () => {
  holds('你以后来北京要告诉我。', '以后', '北京');
});

test('切开以后接回去和原来一样，词都是两到四个汉字', () => {
  for (const text of ['一二三，好的！', '3 个人 A 和 B', '好', '', '他们俩都会说一点儿汉语。']) {
    assert.equal(splitWords(text).map(run => run.text).join(''), text);
    whole(text).forEach(run => assert.match(run, /^[\u3400-\u9fff]{2,4}$/));
  }
});
