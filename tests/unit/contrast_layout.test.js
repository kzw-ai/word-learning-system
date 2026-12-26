// 辨析页一、二级的例句、常见错误、小测题干怎么标拼音（src/lib/contrastLayout.ts）。用法：node --test tests/unit/contrast_layout.test.js
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { loader } = require('./load_ts');

const load = loader();
const { pairRuby, stemRuby } = load('src/lib/contrastLayout');
const { keepParticles } = load('src/lib/rubyPinyin');
const show = words => words && words.map(w => `${w.target ? '*' : ''}${w.zh} ${w.pinyin}`.trim()).join(' | ');
const runs = stem => keepParticles(stem.words, () => true).map(run => run.map(w => w.zh).join('+')).join(' | ');

test('例句：两个词标出来，藏在别的词里的不算', () => {
  assert.equal(show(pairRuby('我现在从家里来。', '我/wǒ 现在/xiànzài 从/cóng 家/jiā 里/li 来/lái 。', ['从', '在'])), '我 Wǒ | 现在 xiànzài | *从 cóng | 家 jiā | 里 li | 来。 lái');
  assert.equal(show(pairRuby('你要哪个？', '你/nǐ 要/yào 哪/nǎ 个/ge ？', ['哪', '那'])), '你 Nǐ | 要 yào | *哪 nǎ | 个？ ge');
});

test('常见错误里没有句号的是半句，开头不大写；专名照旧大写', () => {
  assert.equal(show(pairRuby('慢慢地走', '慢慢/mànmàn 地/de 走/zǒu', ['地', '的'])), '慢慢 mànmàn | *地 de | 走 zǒu');
  assert.equal(show(pairRuby('李老师很好', '李/Lǐ 老师/lǎoshī 很/hěn 好/hǎo', ['太', '很'])), '李 Lǐ | 老师 lǎoshī | *很 hěn | 好 hǎo');
});

test('没有拼音、对不上：不标', () => {
  assert.equal(pairRuby('我很好。', undefined, ['很', '太']), null);
  assert.equal(pairRuby('我很好。', '我/wǒ 好/hǎo 。', ['很', '太']), null);
  assert.equal(stemRuby('我 ( ) 好。', '很', undefined, false), null);
  assert.equal(stemRuby('我 ( ) 好。', '很', '我/wǒ 太/tài 好/hǎo 。', false), null);
});

const STEM = ['我没吃 ( ) 这个菜，好吃吗？', '过', '我/wǒ 没/méi 吃/chī 过/guo 这个/zhège 菜/cài ， 好吃/hǎochī 吗/ma ？'];

test('小测题干：空位答完以前不带拼音，别的词都带', () => {
  const asked = stemRuby(...STEM, false);
  assert.equal(show(asked.words), '我 Wǒ | 没 méi | 吃 chī | *过 | 这个 zhège | 菜， cài | 好吃 hǎochī | 吗？ ma');
  assert.deepEqual([asked.before, asked.after], ['我没吃', '这个菜，好吃吗？']);
  assert.equal(show(stemRuby(...STEM, true).words), '我 Wǒ | 没 méi | 吃 chī | *过 guo | 这个 zhège | 菜， cài | 好吃 hǎochī | 吗？ ma');
});

test('同一个词出现几次，只有空位那个是空的；空位前有引号也认得出', () => {
  const line = '跟/gēn 朋友/péngyou 说/shuō “ 你好/nǐhǎo ”， 跟/gēn 老师/lǎoshī 说/shuō “ 您/nín 好/hǎo ”。';
  assert.equal(show(stemRuby('跟朋友说“你好”，跟老师说“ ( ) 好”。', '您', line, false).words), '跟 Gēn | 朋友 péngyou | 说 shuō | “你好”， nǐhǎo | 跟 gēn | 老师 lǎoshī | 说 shuō | *“您 | 好”。 hǎo');
  const twice = stemRuby('有些会， ( ) 不会。', '有些', '有些/yǒuxiē 会/huì ， 有些/yǒuxiē 不/bú 会/huì 。', false);
  assert.equal(show(twice.words), '有些 Yǒuxiē | 会， huì | *有些 | 不 bú | 会。 huì');
});

test('空位和前后的词排在同一行，答题前后一样；中间有标点、太宽的不连', () => {
  assert.equal(runs(stemRuby(...STEM, false)), '我 | 没 | 吃+过+这个 | 菜， | 好吃+吗？');
  assert.equal(runs(stemRuby(...STEM, true)), runs(stemRuby(...STEM, false)), '「过 guo」本来就跟着前一个词，「( )」也要跟着');
  assert.equal(runs(stemRuby('你去， ( ) 买什么？', '还', '你/nǐ 去/qù ， 还/hái 买/mǎi 什么/shénme ？', false)), '你 | 去， | 还+买 | 什么？');
  assert.equal(runs(stemRuby('出租车 ( ) 办公室门口。', '在', '出租车/chūzūchē 在/zài 办公室/bàngōngshì 门口/ménkǒu 。', false)), '出租车+在+办公室 | 门口。');
  assert.equal(runs(stemRuby('出租车 ( ) 办公室门口。', '在', '出租车/chūzūchē 在/zài 办公室门口/bàngōngshìménkǒu 。', false)), '出租车+在 | 办公室门口。');
});
