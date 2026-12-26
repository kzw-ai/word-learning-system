// 例句的汉字和拼音对齐（src/lib/rubyPinyin.ts）。用法：node --test tests/unit/ruby_pinyin.test.js
// 要拿整个词库核对时：WORDS_DB=<words_extended.db 的副本> node --test tests/unit/ruby_pinyin.test.js（只读，要有 sqlite3 命令）
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const ts = require('typescript');

const compiled = ts.transpileModule(fs.readFileSync(path.resolve(__dirname, '../../src/lib/rubyPinyin.ts'), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
}).outputText;
const lib = { exports: {} };
new Function('module', 'exports', 'require', compiled)(lib, lib.exports, require);
const { rubyPinyin, markTarget, splitMarks, keepParticles } = lib.exports;

const show = words => words && words.map(w => (w.target ? '*' : '') + `${w.zh} ${w.pinyin}`.trim()).join(' | ');
/** 「汉字/拼音」的写法去掉汉字，就是整行拼音的写法 */
const pinyinOnly = line => line.replace(/[^\s/，、。！？；：“”‘’《》（）]+\//g, '');

const BOTH = [
  ['标点归前一个词，每句开头大写', '不愿意发生的事情终于出现了。',
    '不/bú 愿意/yuànyì 发生/fāshēng 的/de 事情/shìqing 终于/zhōngyú 出现/chūxiàn 了/le 。',
    '不 Bú | 愿意 yuànyì | 发生 fāshēng | 的 de | 事情 shìqing | 终于 zhōngyú | 出现 chūxiàn | 了。 le'],
  ['标点粘在后一个词上的素材', '很好，其实不远。', '很/hěn 好/hǎo ，其实/qíshí 不/bù 远/yuǎn 。', '很 Hěn | 好， hǎo | 其实 qíshí | 不 bù | 远。 yuǎn'],
  ['前引号、书名号归后一个词', '我说“你好”，他看《红楼梦》。', '我/wǒ 说/shuō “ 你好/nǐhǎo ” ， 他/tā 看/kàn 《 红楼梦/Hónglóumèng 》 。',
    '我 Wǒ | 说 shuō | “你好”， nǐhǎo | 他 tā | 看 kàn | 《红楼梦》。 Hónglóumèng'],
  ['引号开头的句子', '“生命在于运动”。', '“ 生命/shēngmìng 在于/zàiyú 运动/yùndòng ” 。', '“生命 Shēngmìng | 在于 zàiyú | 运动”。 yùndòng'],
  ['对话两句，后一句也大写', '你好！你呢？', '你好/nǐhǎo ！ 你/nǐ 呢/ne ？', '你好！ Nǐhǎo | 你 Nǐ | 呢？ ne'],
  ['数字、年份、百分号', '从1957年开始，71%的人花了1200万。', "从/cóng 1957/yījiǔwǔqī 年/nián 开始/kāishǐ ， 71%/bǎifēnzhīqīshíyī 的/de 人/rén 花/huā 了/le 1200/yìqiān'èrbǎi 万/wàn 。",
    "从 Cóng | 1957 yījiǔwǔqī | 年 nián | 开始， kāishǐ | 71% bǎifēnzhīqīshíyī | 的 de | 人 rén | 花 huā | 了 le | 1200 yìqiān'èrbǎi | 万。 wàn"],
  ['小数和钟点里的点不是句号', '8:30到，20.5元。', '8:30/bādiǎnbàn 到/dào ， 20.5/èrshídiǎnwǔ 元/yuán 。', '8:30 Bādiǎnbàn | 到， dào | 20.5 èrshídiǎnwǔ | 元。 yuán'],
  ['儿化和单独的「儿」「二」', '一会儿女儿在那儿玩儿，二儿子没去。', "一会儿/yíhuìr 女儿/nǚ'ér 在/zài 那儿/nàr 玩儿/wánr ， 二儿子/èr'érzi 没/méi 去/qù 。",
    "一会儿 Yíhuìr | 女儿 nǚ'ér | 在 zài | 那儿 nàr | 玩儿， wánr | 二儿子 èr'érzi | 没 méi | 去。 qù"],
  ['「一」「不」照实际读的声调', '一不小心，要不要试一试？', '一不小心/yíbùxiǎoxīn ， 要/yào 不/bu 要/yào 试一试/shìyishì ？', '一不小心， Yíbùxiǎoxīn | 要 yào | 不 bu | 要 yào | 试一试？ shìyishì'],
  ['n、ng 后面跟元音时归下一个音节', '尴尬的蛋糕很难爱。', "尴尬/gāngà 的/de 蛋糕/dàngāo 很/hěn 难爱/nán'ài 。", "尴尬 Gāngà | 的 de | 蛋糕 dàngāo | 很 hěn | 难爱。 nán'ài"],
];

for (const [name, sentence, line, expected] of BOTH) {
  test(name, () => {
    assert.equal(show(rubyPinyin(sentence, line)), expected);
    assert.equal(show(rubyPinyin(sentence, pinyinOnly(line))), expected, '整行只有拼音的写法');
  });
}

test('夹着字母', () => {
  assert.equal(show(rubyPinyin('A：你去KTV吗？', 'A ： 你/nǐ 去/qù KTV/KTV 吗/ma ？')), 'A： | 你 nǐ | 去 qù | KTV KTV | 吗？ ma');
  assert.equal(show(rubyPinyin('你去KTV吗？', 'nǐ qù KTV ma?')), '你 Nǐ | 去 qù | KTV KTV | 吗？ ma');
});

test('整行拼音用半角标点、句首大写', () => {
  assert.equal(show(rubyPinyin('真没想到，找工作这么顺利。', 'Zhēn méi xiǎngdào, zhǎo gōngzuò zhème shùnlì.')), '真 Zhēn | 没 méi | 想到， xiǎngdào | 找 zhǎo | 工作 gōngzuò | 这么 zhème | 顺利。 shùnlì');
});

test('对不上就不标', () => {
  assert.equal(rubyPinyin('我们走吧。', '我/wǒ 走/zǒu 吧/ba 。'), null, '少一个字');
  assert.equal(rubyPinyin('我走。', '我/wǒ 走/zǒu 吧/ba 。'), null, '多一个字');
  assert.equal(rubyPinyin('我走吧。', '我/wǒ 走/zǒu 。'), null, '后面没标完');
  assert.equal(rubyPinyin('我们走吧。', 'wǒ zǒu ba.'), null, '音节数和字数不一样');
  assert.equal(rubyPinyin('我走。', 'xyz zǒu'), null, '拼不成音节');
  assert.equal(rubyPinyin('我走。', ''), null, '没有拼音');
  assert.equal(rubyPinyin('', ''), null);
});

test('目标词', () => {
  const mark = (sentence, line, target, pinyin) => show(markTarget(rubyPinyin(sentence, line), target, pinyin));
  assert.equal(mark('工作这么顺利。', '工作/gōngzuò 这么/zhème 顺利/shùnlì 。', '顺利', 'shùnlì'), '工作 Gōngzuò | 这么 zhème | *顺利。 shùnlì');
  // 分成两段写的词并成一格
  assert.equal(mark('他干得更好！', '他/tā 干/gàn 得/de 更/gèng 好/hǎo ！', '更好', 'gèng hǎo'), '他 Tā | 干 gàn | 得 de | *更好！ gèng hǎo');
  // 只圈正好是这个词的，别的词里的不圈
  assert.equal(mark('爷爷，看看爷爷奶奶。', '爷爷/yéye ， 看看/kànkan 爷爷奶奶/yéyenǎinai 。', '爷爷', 'yéye'), '*爷爷， Yéye | 看看 kànkan | 爷爷奶奶。 yéyenǎinai');
  // 只在别的词里出现：拆开，声调不一样（一 yī 读 yì、轻声）也认得
  assert.equal(mark('写了一篇作文。', '写/xiě 了/le 一篇/yìpiān 作文/zuòwén 。', '篇', 'piān'), '写 Xiě | 了 le | 一 yì | *篇 piān | 作文。 zuòwén');
  assert.equal(mark('留给客人。', '留给/liúgěi 客人/kèrén 。', '留', 'liú'), '*留 Liú | 给 gěi | 客人。 kèrén');
  assert.equal(mark('没有女儿。', "没有/méiyǒu 女儿/nǚ'ér 。", '儿', 'ér'), "没有 Méiyǒu | 女 nǚ | *儿。 ér");
  // 拆不开（读音和词条对不上）：整格圈出来
  assert.equal(mark('他还给我。', '他/tā 还给/huángěi 我/wǒ 。', '还', 'hái'), '他 Tā | *还给 huángěi | 我。 wǒ');
  // 中间隔着标点的不算
  assert.equal(mark('更，好。', '更/gèng ， 好/hǎo 。', '更好', 'gènghǎo'), '更， Gèng | 好。 hǎo');
});

test('「的、了、吗」跟着前一个词，不掉到行首', () => {
  const runs = (sentence, line, target = '', room) => keepParticles(markTarget(rubyPinyin(sentence, line), target, ''), room).map(run => run.map(w => w.zh).join('+')).join(' | ');
  assert.equal(runs('他的病好了吗？', '他/tā 的/de 病/bìng 好/hǎo 了/le 吗/ma ？'), '他+的 | 病 | 好+了+吗？');
  assert.equal(runs('看过，过了年。', '看/kàn 过/guo ， 过/guò 了/le 年/nián 。'), '看+过， | 过+了 | 年。', '动词「过」照常换行');
  assert.equal(runs('他得走了。', '他/tā 得/děi 走/zǒu 了/le 。'), '他 | 得 | 走+了。');
  assert.equal(runs('在桌子上，在房间里。', '在/zài 桌子/zhuōzi 上/shang ， 在/zài 房间/fángjiān 里/li 。'), '在 | 桌子+上， | 在 | 房间+里。');
  assert.equal(runs('我上去。', '我/wǒ 上/shàng 去/qù 。'), '我 | 上 | 去。', '动词「上」照常换行');
  assert.equal(runs('“是”的意思。', '“ 是/shì ” 的/de 意思/yìsi 。'), '“是” | 的 | 意思。', '中间隔着标点');
  assert.equal(runs('好的。', '好/hǎo 的/de 。', '的'), '好+的。', '正在学的就是这个字');
  assert.equal(runs('好的。', '好/hǎo 的/de 。', '', () => false), '好 | 的。', '连着放不下');
});

test('词和前后标点拆开', () => {
  assert.deepEqual(splitMarks('“运动”，'), ['“', '运动', '”，']);
  assert.deepEqual(splitMarks('71%。'), ['', '71%', '。']);
  assert.deepEqual(splitMarks('。'), ['', '。', '']);
});

test('整个词库：每条例句都对得齐，目标词都圈得出来', { skip: !process.env.WORDS_DB && '没有给 WORDS_DB' }, () => {
  const query = sql => JSON.parse(execFileSync('sqlite3', ['-readonly', '-json', process.env.WORDS_DB, sql], { maxBuffer: 1e8 }).toString());
  const words = {};
  for (const { word_id: id, character } of query('select word_id, character from character order by id')) words[id] = (words[id] ?? '') + character;
  const pinyins = Object.fromEntries(query('select id, pinyin from word').map(word => [word.id, word.pinyin]));
  const failed = [];
  for (const example of query('select id, word_id, sentence, pinyin from example')) {
    const text = example.sentence.replace(/\s+/g, '');
    const tagged = rubyPinyin(example.sentence, example.pinyin);
    const counted = rubyPinyin(example.sentence, pinyinOnly(example.pinyin));
    const marked = tagged && markTarget(tagged, words[example.word_id], pinyins[example.word_id]);
    const good = tagged && tagged.map(w => w.zh).join('') === text && show(counted) === show(tagged)
      && marked.map(w => w.zh).join('') === text && marked.some(w => w.target && splitMarks(w.zh)[1] === words[example.word_id]);
    if (!good) failed.push(`${example.id} ${example.sentence}`);
  }
  assert.deepEqual(failed, []);
});
