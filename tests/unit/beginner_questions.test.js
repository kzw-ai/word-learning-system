// 一、二级的新题：补部件、连词成句的规则（src/lib/exercise/kinds.ts、order.ts），题干标拼音（reading.ts），写成同音字认得出来（soundAlikes.ts），
// 在混合复习里怎么走。
// 用法：node --test tests/unit/beginner_questions.test.js
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const { loader } = require('./load_ts');
const { act, fakeDevice, fakeServer, fakeStorage, fakeTime, play, seeded, settle, ORDER, PART } = require('./review_round_env');

const load = loader();
const kinds = load('src/lib/exercise/kinds');
const order = load('src/lib/exercise/order');
const { stemWords, tilePinyin } = load('src/lib/exercise/reading');
const { sentenceToSay, shuffled } = load('src/lib/exercise/questions');
const storage = load('src/lib/reviewRound/storage');

const fill = { id: 'authored-1', type: 'fill_word', question: '他 ( méi ) 有车。', options: ['另一种写法'], correctAnswer: '没', part: PART, reading: '他/tā 没有/méiyǒu 车/chē 。' };
const part = { id: 'part-1', type: 'part', question: '没有', options: ['讠', '氵', '亻', '口'], correctAnswer: '氵', part: PART };
const sentence = { id: 'order-1', type: 'order', question: ORDER.translation, options: ORDER.tiles, correctAnswer: ORDER.tiles.join(' '), order: ORDER };

// ---- 题型 ----

test('字形题默认补部件，改成手写以后不是；单独的补部件题总是', () => {
  assert.equal(kinds.asksForPart(fill), true);
  assert.equal(kinds.asksForPart(fill, true), false);
  assert.equal(kinds.asksForPart(part, true), true);
  assert.equal(kinds.asksForPart({ ...fill, part: undefined }), false);
  assert.deepEqual(kinds.asPractice(fill).options, ['讠', '氵', '亻', '口']);
  assert.equal(kinds.asPractice(fill).correctAnswer, '氵');
  assert.equal(kinds.asPractice(fill, true).type, 'fill_word');
  assert.deepEqual(['definition', 'collocation', 'fill_word', 'listen', 'meaning', 'part', 'order'].filter(kinds.isExtraType), ['listen', 'meaning', 'part', 'order']);
});

test('字形题补部件记的是整个字，补错了记选了哪个部件；单独的题记部件', () => {
  assert.equal(kinds.partAnswerText(fill, '氵'), '没');
  assert.equal(kinds.partAnswerText(fill, '讠'), '[part 讠]');
  assert.equal(kinds.partAnswerText(part, '讠'), '讠');
  assert.equal(kinds.isRightChoice(fill, '氵', true), true);
  assert.equal(kinds.isRightChoice(fill, '没', true), false);
});

test('能选的几项：填字题的 options 是另一种写法，不是选项；换先后只动能选的', () => {
  assert.deepEqual(kinds.choicesOf({ ...fill, part: undefined }), []);
  assert.deepEqual(kinds.choicesOf(fill), ['讠', '氵', '亻', '口']);
  const reversed = kinds.withChoices(fill, ['口', '亻', '氵', '讠']);
  assert.deepEqual(reversed.part.options.map(option => option.part), ['口', '亻', '氵', '讠']);
  assert.deepEqual(reversed.options, ['另一种写法']);
  assert.deepEqual(kinds.withChoices(part, ['口', '亻', '氵', '讠']).options, ['口', '亻', '氵', '讠']);
  assert.equal(kinds.withChoices({ ...fill, part: undefined }, []).options[0], '另一种写法');
  assert.deepEqual(PART.options.map(option => option.part), ['讠', '氵', '亻', '口'], '不改原来的');
});

test('连词成句收的是每块正好用一次的，不管对不对', () => {
  assert.equal(kinds.isOffered(sentence, '学校。 去 我 明天'), true);
  assert.equal(kinds.isOffered(sentence, '学校。 去 我'), false);
  assert.equal(kinds.isOffered(sentence, '学校。 去 我 我'), false);
  assert.equal(kinds.isRightChoice(sentence, '明天 我 去 学校。'), true, '另一种也对的');
  assert.equal(kinds.isRightChoice(sentence, '去 我 明天 学校。'), false);
});

// ---- 连词成句 ----

test('打乱：不会正好是答案，不以正确的第一块开头，挨着就对的几块拆开', () => {
  const random = seeded(7);
  const seen = new Set();
  for (let n = 0; n < 200; n += 1) {
    const tiles = order.scramble(ORDER, count => Math.floor(random() * count));
    seen.add(tiles.join(' '));
    assert.deepEqual([...tiles].sort(), [...ORDER.tiles].sort());
    assert.ok(!order.isRightOrder(ORDER, order.orderText(tiles)));
    const text = tiles.join(' ');
    ['我 明天', '明天 去', '去 学校。', '明天 我', '我 去'].forEach(pair => assert.ok(!text.includes(pair), text));
    assert.ok(!['我', '明天'].includes(tiles[0]), text);
  }
  assert.ok(seen.size > 1, '不总是同一个样子');
});

test('怎么打乱都有几块挨着的，挑最少的；只有两块、三块的也打得乱', () => {
  const short = { ...ORDER, tiles: ['你', '好', '吗？'], accept: [] };
  for (let n = 0; n < 20; n += 1) {
    const tiles = order.scramble(short);
    assert.ok(!order.isRightOrder(short, tiles.join(' ')) && tiles[0] !== '你', tiles.join());
  }
  const same = { ...ORDER, tiles: ['我', '也', '是', '我'], accept: [] };
  assert.deepEqual([...order.scramble(same)].sort(), ['我', '也', '是', '我'].sort(), '有两块一样的，一块不少');
});

test('答完看的是课文那句：折行不拆开词块；排成另一种也对的顺序时说一声', () => {
  const said = answer => sentenceToSay(sentence, answer);
  assert.deepEqual(said('我 明天 去 学校。').pieces, ORDER.tiles);
  assert.equal(said('我 明天 去 学校。').another, false);
  assert.equal(said('明天 我 去 学校。').another, true);
  assert.equal(said('去 我 明天 学校。').another, false, '排错的不说');
  assert.equal(sentenceToSay({ ...sentence, order: { ...ORDER, sentence: '我明天去学校！' } }, '').pieces, undefined, '词块拼起来不是这句：照平时的分词');
  assert.equal(sentenceToSay(part, ''), undefined);
});

test('哪几块不在位置上：和最接近的那种正确顺序比，位置对的不算', () => {
  assert.deepEqual(order.wrongPlaces(ORDER, ['我', '明天', '学校。', '去']), [2, 3]);
  assert.deepEqual(order.wrongPlaces(ORDER, ['明天', '我', '学校。', '去']), [2, 3], '和「明天 我 去 学校。」比');
  assert.deepEqual(order.wrongPlaces(ORDER, ['去', '明天', '我', '学校。']), [0, 2], '中间、最后排对的不算错');
  assert.deepEqual(order.wrongPlaces(ORDER, ORDER.tiles), []);
  assert.deepEqual(order.wrongPlaces(ORDER, ['学校。', '去', '明天', '我']), [0, 1, 2, 3]);
});

test('从中间拿走一块留空位，下一块先补最前面的空位；最后面的空位不留', () => {
  const gap = tile => ({ gap: tile });
  let row = [0, 1, 2, 3].reduce(order.placeTile, []);
  assert.deepEqual(row, [0, 1, 2, 3]);
  assert.deepEqual(order.arrangedTiles(row, ORDER.tiles), ORDER.tiles);
  row = order.takeTile(row, 2);
  assert.deepEqual(row, [0, 1, gap(2), 3]);
  assert.equal(order.arrangedTiles(row, ORDER.tiles), null, '有空位不能交');
  row = order.takeTile(row, 0);
  assert.deepEqual(row, [gap(0), 1, gap(2), 3]);
  row = order.placeTile(row, 2);
  assert.deepEqual(row, [2, 1, gap(2), 3]);
  assert.deepEqual(order.placeTile(row, 1), row, '已经在上面的不再放');
  assert.deepEqual(order.takeTile(row, 3), [2, 1], '最后一块拿走，它前面的空位也不留');
  assert.deepEqual(order.takeLast([2, 1, gap(2), 3]), [2, 1], '退格键拿回最后那块');
  assert.deepEqual(order.takeLast(order.takeLast([2, 1])), []);
  assert.deepEqual(order.placeTile(row, 0), [2, 1, 0, 3]);
});

test('打乱的词块上面标拼音：要考的词答完再标，和它一样的另一块也不标；对不上就都不标', () => {
  const marked = { ...ORDER, tilePinyin: ['wǒ', 'míngtiān', 'qù', 'xuéxiào'], target: 1 };
  assert.deepEqual(order.pinyinOnTiles(marked, ['去', '明天', '学校。', '我'], false), ['qù', '', 'xuéxiào', 'wǒ']);
  assert.deepEqual(order.pinyinOnTiles(marked, ['去', '明天', '学校。', '我'], true), ['qù', 'míngtiān', 'xuéxiào', 'wǒ']);
  assert.equal(order.pinyinOnTiles(ORDER, ['去', '明天', '学校。', '我'], false), undefined, '旧后端没给');
  assert.equal(order.pinyinOnTiles({ ...marked, tilePinyin: ['wǒ'] }, ['去', '明天', '学校。', '我'], false), undefined);
  assert.equal(order.pinyinOnTiles(marked, ['去', '明天', '学校。', '你'], false), undefined);
  const twice = { ...ORDER, tiles: ['他', '不', '是', '他'], accept: [], tilePinyin: ['tā', 'bú', 'shì', 'tā'], target: 0 };
  assert.deepEqual(order.pinyinOnTiles(twice, ['是', '他', '他', '不'], false), ['shì', '', '', 'bú']);
});

// ---- 写成了同音字 ----

/** 照标准笔画写一遍的笔迹 */
const HANZI = path.join(__dirname, '../../node_modules/hanzi-writer-data');
const strokesOf = char => JSON.parse(fs.readFileSync(path.join(HANZI, `${char}.json`), 'utf8'));
const written = char => strokesOf(char).medians.map(stroke => stroke.map(([x, y]) => [x * 0.2 + 10, (900 - y) * 0.2 + 10]));
const withStrokes = async (run, missing = []) => {
  const { withClose } = await import('../../scripts/copy_hanzi_data.js');
  const real = globalThis.fetch;
  const asked = [];
  globalThis.fetch = async url => {
    const char = decodeURIComponent(/hanzi-data\/(.+)\.json/.exec(url)[1]);
    asked.push(char);
    // 六级的「仗」也用来和「他」比。和网页一样随答案带上形近字，才能单独检查有没有多取同音字。
    return missing.includes(char) ? new Response('', { status: 404 })
      : new Response(withClose(char) ?? JSON.stringify(strokesOf(char)));
  };
  try {
    return { asked, result: await run(loader()) };
  } finally {
    globalThis.fetch = real;
  }
};

test('写错的字像哪个同音字就说哪个，声调不同的也比；写得谁都不像的不说', async () => {
  const wrote = (char, answer, pinyin) => withStrokes(fresh => fresh('src/lib/exercise/soundAlikes').wroteInstead(written(char), answer, pinyin));
  const { result, asked } = await wrote('她', '他', 'tā');
  assert.deepEqual(result, { wrote: { char: '她', pinyin: 'tā', meaning: 'she' }, answer: { char: '他', pinyin: 'tā', meaning: 'he' } });
  assert.deepEqual([...asked].sort(), ['她', '它', '地', '把'].sort(), '只比同音的几个，和跟「她」容易混的');
  assert.equal((await wrote('再', '在', 'zài')).result.wrote.char, '再');
  assert.equal((await wrote('买', '卖', 'mài')).result.wrote.char, '买');
  assert.equal((await wrote('得', '的', 'de')).result.wrote.pinyin, 'de', '有两个读音的，先取和题目一样的那个');
  assert.equal((await wrote('绿', '旅', 'lǚ')).result.wrote.char, '绿', 'ü 的两点不是声调');
  assert.equal((await wrote('一', '他', 'tā')).result, null);
  assert.equal((await wrote('我', '你', 'nǐ')).result, null, '没有同音字');
  assert.equal((await withStrokes(fresh => fresh('src/lib/exercise/soundAlikes').wroteInstead(written('她'), '他', 'tā'), ['她', '它'])).result, null, '笔画没取到');
});

test('写的是第三个字，不说成同音字；要比的字没取到也不说', async () => {
  const wrote = (char, answer, pinyin, missing) => withStrokes(fresh => fresh('src/lib/exercise/soundAlikes').wroteInstead(written(char), answer, pinyin), missing);
  for (const [answer, pinyin, char] of [['二', 'èr', '几'], ['的', 'de', '她'], ['会', 'huì', '四'], ['百', 'bǎi', '句']]) {
    assert.equal((await wrote(char, answer, pinyin)).result, null, `${answer} 写成 ${char}`);
  }
  assert.equal((await wrote('她', '他', 'tā', ['地'])).result, null);
});

test('手写判分：给了拼音的（一、二级）才比同音字，不改对错', async () => {
  const grade = (char, pinyin) => withStrokes(fresh => fresh('src/lib/exercise/answers').gradeWritten(written(char), '他', [], () => true, pinyin));
  const wrong = await grade('她', 'tā');
  assert.deepEqual([wrong.result.status, wrong.result.result.correct, wrong.result.instead.wrote.char], ['graded', false, '她']);
  const plain = await grade('她');
  assert.deepEqual([plain.result.result.correct, plain.result.instead, plain.asked], [false, null, ['他']], '三、四级不多取');
  const right = await grade('他', 'tā');
  assert.deepEqual([right.result.result.correct, right.result.instead], [true, null]);
  assert.equal(kinds.fillPinyin({ ...fill, part: undefined }), 'méi');
  assert.equal(kinds.fillPinyin({ ...fill, reading: undefined }), undefined);
  assert.equal(kinds.fillPinyin(part), undefined);
});

test('同音字表：每组两个字以上、读音对得上，都有笔画数据', () => {
  const table = JSON.parse(fs.readFileSync(path.join(__dirname, '../../src/lib/exercise/homophones.json'), 'utf8'));
  const toneless = pinyin => pinyin.normalize('NFD').replace(/[\u0300\u0301\u0304\u030c]/g, '').normalize('NFC');
  Object.entries(table).forEach(([sound, rows]) => {
    assert.ok(new Set(rows.map(([char]) => char)).size > 1, sound);
    assert.equal(new Set(rows.map(([char, pinyin]) => char + pinyin)).size, rows.length, sound);
    rows.forEach(([char, pinyin, meaning]) => {
      assert.equal(toneless(pinyin), sound, char);
      assert.ok(meaning && fs.existsSync(path.join(HANZI, `${char}.json`)), char);
    });
  });
});

// ---- 题干标拼音 ----

const marks = found => found.words.map(({ zh, pinyin, target }) => `${zh}:${pinyin}${target ? '*' : ''}`).join(' ');

test('句子里每个词标拼音，考的那个词答完以前不标', () => {
  assert.equal(marks(stemWords(fill, '没有', false)), '他:Tā 没有:* 车。:chē');
  assert.equal(marks(stemWords(fill, '没有', true)), '他:Tā 没有:méiyǒu* 车。:chē');
  assert.equal(stemWords({ ...fill, reading: undefined }, '没有', false), null, '三、四级的题没有拼音行');
  assert.equal(stemWords({ ...fill, reading: '他/tā 有/yǒu 车/chē 。' }, '没有', false), null, '对不上就不标，不标错');
});

test('搭配题的词块：开头不大写，考的词是空位', () => {
  const phrase = { id: 'authored-2', type: 'collocation', question: '( ) 朋友吃饭', options: [], correctAnswer: '请', reading: '请/qǐng 朋友/péngyou 吃饭/chīfàn' };
  assert.deepEqual(tilePinyin(phrase, '请', false), ['', 'péngyou chīfàn']);
  assert.deepEqual(tilePinyin(phrase, '请', true), ['qǐng', 'péngyou chīfàn']);
  assert.equal(tilePinyin({ ...phrase, reading: '' }, '请', false), undefined);
});

test('搭配开头的专名照样大写：中国、李先生', () => {
  const phrase = (question, correctAnswer, reading) => ({ id: 'authored-3', type: 'collocation', question, options: [], correctAnswer, reading });
  assert.deepEqual(tilePinyin(phrase('中国 ( )', '人', '中国/Zhōngguó 人/rén'), '人', true), ['Zhōngguó', 'rén']);
  assert.equal(marks(stemWords(phrase('李 ( )', '先生', '李/Lǐ 先生/xiānsheng'), '先生', true)), '李:Lǐ 先生:xiānsheng*');
  assert.equal(marks(stemWords(phrase('( ) 菜', '中国', 'Zhōngguó cài'), '中国', true)), '中国:Zhōngguó* 菜:cài', '没有斜杠的写法');
  assert.equal(marks(stemWords(phrase('( ) 菜', '好', 'hǎo cài'), '好', true)), '好:hǎo* 菜:cài');
});

test('写字题答题前给拼音留好位置，选词的题不留：空格宽窄看不出是哪个词', () => {
  const reserved = question => stemWords(question, '没有', false).words.map(item => item.reserved);
  assert.deepEqual(reserved(fill), [undefined, 'méiyǒu', undefined]);
  assert.deepEqual(reserved({ id: 'a', type: 'collocation', question: '( ) 车', options: [], correctAnswer: '没有', reading: '没有/méiyǒu 车/chē' }), [undefined, undefined]);
});

// ---- 混合复习 ----

const REVIEW = { definition: 1, collocation: 1, fill_word: 1 };
const setup = words => {
  const time = fakeTime();
  const server = fakeServer(time, Object.fromEntries(Object.entries(words).map(([id, beginner]) => [id, { remaining: REVIEW, beginner }])));
  return { time, server, device: fakeDevice(load, { time, server, random: seeded(1) }) };
};
const until = async (page, time, id, options) => {
  while (page.view().phase !== 'summary' && page.view().question?.id !== id) await act(page, time, options);
  return page.view();
};

test('一、二级的词混在一轮里：补部件按选择题走，作答记成整个字；新题记选的和选项', async () => {
  const { time, server, device } = setup({ 1: 'part', 2: 'order' });
  const page = await device.open();
  const wrongOnce = (q, view) => view.stage === 'again' || view.repeat || !(q.part || q.order);
  const asked = await play(page, time, { right: wrongOnce });
  assert.ok(asked.includes('part-1') && asked.includes('order-2'), `${asked}`);
  assert.equal(page.view().phase, 'summary');
  const answers = id => server.records.filter(r => r.questionId === id).map(r => [r.userAnswer, r.ok, r.attemptCount]);
  const [wrong, right, again] = answers('fill_word-1-0');
  assert.match(wrong[0], /^\[part [讠亻口]\]$/);
  assert.deepEqual([wrong.slice(1), right, again], [[false, 1], ['词1', true, 2], ['词1', true, 3]], '第一次选错划掉再选，末尾重考');
  assert.ok(answers('part-1')[0][0].length === 1 && !answers('part-1')[0][1]);
  assert.deepEqual(answers('part-1').slice(1).map(a => a[0]), ['氵', '氵']);
  const ordered = server.records.filter(r => r.questionId === 'order-2');
  assert.equal(ordered.length, 3);
  ordered.forEach(r => {
    assert.deepEqual([...r.options].sort(), [...ORDER.tiles].sort());
    assert.equal(r.selectedAnswer, r.userAnswer);
    assert.equal(r.correctAnswer, ORDER.tiles.join(' '));
  });
  assert.ok(ordered.every(r => r.options.join(' ') !== r.correctAnswer), '给出来的总是打乱的');
  assert.equal(server.state(1).remaining.fill_word, 0, '补部件算做过这次的字形题');
});

test('改成手写：照手写的判，写错了可以再写一遍', async () => {
  const { time, server, device } = setup({ 1: 'order' });
  const page = await device.open();
  let view = await until(page, time, 'fill_word-1-0');
  assert.equal(page.round.answer({ answer: '[strokes 2/5]', correct: false }), 'wrong');
  assert.equal(page.view().stage, 'result');
  page.round.writeAgain();
  assert.equal(page.view().stage, 'copy');
  assert.equal(page.round.answer({ answer: '词1', correct: true }), 'right');
  await settle();
  assert.deepEqual(server.records.filter(r => r.questionId === view.question.id).map(r => r.userAnswer), ['[strokes 2/5]', '词1']);
  view = page.view();
  assert.equal(view.stage, 'result');
});

test('选错一次以后关掉再打开：划掉的部件、排错的顺序还在，不能再交同一个', async () => {
  const { time, device } = setup({ 1: 'part', 2: 'order' });
  let page = await device.open();
  for (const id of ['fill_word-1-0', 'part-1', 'order-2']) {
    await until(page, time, id);
    await act(page, time, { right: () => false });
    const { eliminated } = page.view();
    assert.equal(eliminated.length, 1, id);
    page.kill();
    page = await device.open();
    const view = page.view();
    assert.deepEqual([view.question.id, view.stage, view.eliminated], [id, 'again', eliminated]);
    assert.equal(page.round.answer({ answer: eliminated[0], byPart: Boolean(view.question.part) }), 'ignored');
    await act(page, time);
    assert.equal(page.view().result.correct, true);
  }
});

test('笔画取不到：单独的补部件换成看词选意思，说一声换了；字形题不换（界面改成手写）', async () => {
  const { time, server, device } = setup({ 1: 'part' });
  const page = await device.open();
  await until(page, time, 'fill_word-1-0');
  assert.equal(page.round.cannotAsk(), false);
  assert.equal(page.view().question.id, 'fill_word-1-0');
  await until(page, time, 'part-1');
  assert.equal(page.round.cannotAsk(), true);
  assert.equal(page.view().question.id, 'meaning-1');
  await play(page, time);
  assert.equal(page.view().phase, 'summary');
  assert.ok(!server.records.some(r => r.questionId === 'part-1'));
});

test('不方便听的时候：补部件、连词成句照出', async () => {
  const { time, device } = setup({ 1: 'part', 2: 'order', 3: 'listen' });
  const page = await device.open();
  await until(page, time, 'definition-1-0');
  page.round.cannotListen();
  const asked = await play(page, time);
  assert.ok(asked.includes('part-1') && asked.includes('order-2') && asked.includes('meaning-3') && !asked.includes('listen-3'), `${asked}`);
});

test('在练习页说过不方便听：接着做存着的一轮时去掉听音题', async () => {
  const { time, server, device } = setup({ 1: 'listen', 3: 'listen' });
  let page = await device.open();
  assert.deepEqual(server.quietAsked, [false]);
  assert.ok(Object.keys(JSON.parse(Object.entries(device.storage.all()).find(([key]) => key.startsWith('reviewRound:'))[1]).questions).includes('listen-3'));
  page.kill();
  device.quiet = true;   // 在练习页点了「I can’t listen right now」
  page = await device.open();
  const asked = await play(page, time);
  assert.ok(asked.length > 4 && !asked.some(id => id.startsWith('listen')), `${asked}`);
});

test('听音题带着各选项的拼音，没有的不放', async () => {
  const { time, device } = setup({ 1: 'listen' });
  const page = await device.open();
  const { question } = await until(page, time, 'listen-1');
  assert.deepEqual(question.optionPinyin, { 词1: 'pīn 词1', x: 'pīn x', y: 'pīn y' });
});

test('重考时四个部件换过先后', async () => {
  const { time, device } = setup({ 1: 'part', 2: 'part', 3: 'part' });
  const page = await device.open();
  const first = {};
  const repeats = {};
  while (page.view().phase !== 'summary') {
    const { question, repeat, stage } = page.view();
    if (question?.part && stage === 'answer') (repeat ? repeats : first)[question.id] = kinds.choicesOf(question).join('');
    await act(page, time, { right: (q, view) => view.repeat || view.stage === 'again' });
  }
  assert.equal(Object.keys(repeats).length, 6);
  assert.ok(Object.keys(repeats).some(id => repeats[id] !== first[id]), JSON.stringify({ first, repeats }));
});

test('里面有补部件、连词成句的一轮存成另一个格式版本：退回旧版网页时不会拿去接着做', async () => {
  const formats = async words => {
    const { device } = setup(words);
    await device.open();
    return Object.entries(device.storage.all()).filter(([key]) => key.startsWith('reviewRound:')).map(([, text]) => JSON.parse(text).format);
  };
  assert.deepEqual(await formats({ 1: 'part' }), [2]);
  assert.deepEqual(await formats({ 1: 'order' }), [2]);
  assert.deepEqual(await formats({ 1: 'listen' }), [1], '没有这两种的照旧，旧版网页也能接着做');
  assert.deepEqual(await formats({ 1: undefined }), [1]);
});

test('存着的题缺了内容：整轮不要，不会打开一道画不出来的题', async () => {
  const { device } = setup({ 1: 'part' });
  await device.open();
  const [key, text] = Object.entries(device.storage.all()).find(([name]) => name.startsWith('reviewRound:'));
  const round = JSON.parse(text);
  const raw = fakeStorage();
  const store = new storage.LocalStore(() => raw);
  raw.setItem(key, text);
  assert.equal(storage.readRounds(store, 'guest_a').length, 1);
  delete round.questions['part-1'].part;
  raw.setItem(key, JSON.stringify(round));
  assert.equal(storage.readRounds(store, 'guest_a').length, 0);
});

test('打乱选项用的洗牌一项不少', () => {
  assert.deepEqual(kinds.mixedChoices(part, shuffled).sort(), ['讠', '氵', '亻', '口'].sort());
  assert.deepEqual(kinds.mixedChoices({ ...fill, part: undefined }, shuffled), []);
});
