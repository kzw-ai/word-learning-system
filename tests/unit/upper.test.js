// 五级：打整词怎么判、等级给哪几个、用法和区别、混合复习里的两种新题（src/lib/exercise/upper.ts、levels.ts、wordNotes.ts、reviewRound/）。
// 用法：node --test tests/unit/upper.test.js
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { loader } = require('./load_ts');
const { act, fakeDevice, fakeServer, fakeStorage, fakeTime, play, seeded, settle } = require('./review_round_env');

const load = loader();
const { facedSentence, firstCharacter, gradeWholeWord, isSentenceChoice, isWholeWord } = load('src/lib/exercise/upper');
const { answerPhrase, answerSentence, questionTitle } = load('src/lib/exercise/questions');
const { isLevel, levelAfter, offeredLevels, MAX_LEVEL } = load('src/lib/levels');
const { missedWordPage, notesFrom } = load('src/lib/wordNotes');
const rounds = load('src/lib/reviewRound/round');
const storage = load('src/lib/reviewRound/storage');

const TYPED = { id: 'authored-2', type: 'fill_word', face: 'typed', question: '医院已经 ( ) 措施。', options: [], correctAnswer: '采取', also: ['实施', '制定'],
  sentence: '医院已经采取措施。', translation: 'The hospital has taken measures.', audio: '/a.mp3', startWithHint: false };
const SENTENCE = { ...TYPED, id: 'authored-1', type: 'collocation', face: 'sentence', options: ['参加', '引起', '采取', '进行'], audio: '' };

test('打整词：空格、全角不管；带上旁边最多两个字的算对', () => {
  const grade = typed => gradeWholeWord(typed, TYPED);
  ['采取', ' 采取 ', '采 取', '采\ufeff取', '采取\u3000', '采取了', '已经采取', '采取。'].forEach(typed => assert.equal(grade(typed), 'right', typed));
  ['采用', '采\u0085取', '取', '采', '取采', '已经采取了', '采取措施了'].forEach(typed => assert.equal(grade(typed), 'wrong', typed));
  ['', '  ', '\u3000'].forEach(typed => assert.equal(grade(typed), 'empty'));
});

test('打整词：也说得通的词请他换一个；要一模一样才算', () => {
  assert.equal(gradeWholeWord('ＧＰＳ', { correctAnswer: '定位', also: ['GPS'] }), 'also');
  assert.equal(gradeWholeWord('实施', TYPED), 'also');
  assert.equal(gradeWholeWord(' 制 定 ', TYPED), 'also');
  assert.equal(gradeWholeWord('实施了', TYPED), 'wrong');
  assert.equal(gradeWholeWord('不得不', { correctAnswer: '不得不', also: ['不得'] }), 'right', '先看是不是这个词');
  assert.equal(gradeWholeWord('用', { correctAnswer: '采取' }), 'wrong', '没给 also 的');
});

test('打整词：只有拼音、汉字里还夹着拼音的不算作答', () => {
  ['caiqu', 'cǎiqǔ', 'ｃａｉｑｕ', 'cai取', '1'].forEach(typed => assert.equal(gradeWholeWord(typed, TYPED), 'pinyin', typed));
});

test('认得出两种题；平常的搭配题、填字题不算', () => {
  assert.deepEqual([isWholeWord(TYPED), isSentenceChoice(TYPED), isWholeWord(SENTENCE), isSentenceChoice(SENTENCE)], [true, false, false, true]);
  [{ type: 'collocation' }, { type: 'fill_word' }].forEach(q => assert.ok(!isWholeWord(q) && !isSentenceChoice(q)));
  assert.equal(firstCharacter(TYPED), '采');
  assert.deepEqual([questionTitle(TYPED, 'type'), questionTitle(SENTENCE, 'write'), questionTitle({ type: 'collocation' }, 'write'), questionTitle({ type: 'fill_word' }, 'write')],
    ['Type the missing word', 'Complete the sentence', 'Complete the phrase', 'Write the missing character']);
});

test('答完看的是题里带的那一句，不当成一条搭配', () => {
  const whole = { text: '医院已经采取措施。', pinyin: '', translation: 'The hospital has taken measures.' };
  assert.deepEqual(facedSentence(TYPED), { ...whole, audio: '/a.mp3' });
  assert.deepEqual(answerSentence(SENTENCE, null), { ...whole, audio: undefined }, '没有录音的用浏览器朗读');
  assert.equal(answerPhrase(SENTENCE, null), null);
  assert.equal(facedSentence({ type: 'collocation', question: '( ) 措施', correctAnswer: '采取' }), null);
});

test('五级有词才给选；正选着的也要有', () => {
  const four = { 1: { words: 300, studied: 0 }, 4: { words: 994, studied: 0 } };
  assert.deepEqual(offeredLevels(undefined), [1, 2, 3, 4]);
  assert.deepEqual(offeredLevels(four), [1, 2, 3, 4]);
  assert.deepEqual(offeredLevels({ ...four, 5: { words: 0, studied: 0 } }), [1, 2, 3, 4]);
  assert.deepEqual(offeredLevels({ ...four, 5: { words: 60, studied: 0 } }), [1, 2, 3, 4, 5]);
  assert.deepEqual(offeredLevels(four, 5), [1, 2, 3, 4, 5]);
  assert.equal(MAX_LEVEL, 6);
  assert.deepEqual(offeredLevels({ ...four, 6: { words: 1 } }), [1, 2, 3, 4, 6]);
  assert.deepEqual(offeredLevels({ ...four, 5: { words: 1 } }, 6), [1, 2, 3, 4, 5]);
  assert.deepEqual(offeredLevels({ ...four, 5: { words: 1 }, 6: { words: 1 } }), [1, 2, 3, 4, 5, 6]);
  assert.ok(isLevel(5) && isLevel(6) && !isLevel(7) && !isLevel('6') && !isLevel('5') && !isLevel(null));
});

test('学完一级去上一级；最高的回下一级', () => {
  assert.deepEqual([1, 2, 3, 4].map(level => levelAfter(level, [1, 2, 3, 4])), [2, 3, 4, 3]);
  assert.deepEqual([5, 6].map(level => levelAfter(level, [1, 2, 3, 4, 5, 6])), [6, 5]);
  assert.equal(levelAfter(6, [1, 2, 3, 4, 6]), 4);
  assert.deepEqual([4, 5].map(level => levelAfter(level, [1, 2, 3, 4, 5])), [5, 4]);
});

test('引导、首页和设置都显示六级，数字按钮保留完整读屏名称', () => {
  const { createElement } = require('react');
  const { renderToStaticMarkup } = require('react-dom/server');
  const { Onboarding } = load('components/Onboarding');
  const Picker = load('components/app/LevelPicker').default;
  const counts = { 5: { words: 1594 }, 6: { words: 1790 } };
  const dialog = renderToStaticMarkup(createElement(Onboarding, { open: true, ask: { levels: counts } }));
  assert.match(dialog, /I can read novels/);
  assert.match(dialog, /HSK 6 · 1790 words/);
  const picker = renderToStaticMarkup(createElement(Picker, { levels: offeredLevels(counts), value: 6 }));
  assert.equal((picker.match(/role="radio"/g) || []).length, 6);
  assert.match(picker, /aria-checked="true" aria-label="HSK 6"/);
});

test('五、六级写明现在免费，一到四级不写', () => {
  const { levelNote } = load('src/hooks/useHskLevel');
  const stats = { levels: { 4: { words: 600 }, 6: { words: 1790 } } };
  assert.equal(levelNote(6, stats, false, true).replace(/\u00a0/g, ' '), 'HSK 6 (2025) · 1790 words\nEarly access: free for now');
  assert.doesNotMatch(levelNote(4, stats), /free/);
});

test('用法和区别：三样都没有是空；不认得的不要；用第一处有的', () => {
  [undefined, null, {}, 'x', { tone: 'both' }, { use: ' ' }, { unlike: { word: '用' } }, { unlike: null }].forEach(raw => assert.equal(notesFrom(raw), null));
  assert.deepEqual(notesFrom({}, { tone: 'spoken', extra: 1 }, { use: 'x' }), { tone: 'spoken' });
  assert.deepEqual(notesFrom({ use: 'Say it.', unlike: { word: '用', text: 'Both work.' } }), { use: 'Say it.', unlike: { word: '用', text: 'Both work.' } });
});

test('搭配页、例句页：没看过词页的才再写一遍', () => {
  assert.deepEqual(['character', 'word', 'collocation', 'sentence', null, undefined].map(missedWordPage), [false, false, true, true, true, true]);
});

// ---------- 混合复习 ----------

const REVIEW = { definition: 1, collocation: 2, fill_word: 1 };
const setup = (words, options = {}) => {
  const time = fakeTime();
  const server = fakeServer(time, words);
  return { time, server, device: fakeDevice(load, { time, server, random: seeded(1), ...options }) };
};
const upper = (more = {}) => ({ remaining: REVIEW, upper: true, ...more });
const stored = device => Object.entries(device.storage.all()).filter(([key]) => /^reviewRound:/.test(key)).map(([, value]) => JSON.parse(value))[0];
const typedView = page => {
  const view = page.view();
  assert.ok(view.phase === 'question' && view.question.face === 'typed', `${view.phase} ${view.question?.id}`);
  return view;
};

test('打整词排在最前，再是意思、搭配和句子、补字、新题；同一个词不连着', async () => {
  const { time, device } = setup({ 1: upper(), 2: upper(), 3: { remaining: REVIEW } });
  const page = await device.open();
  const asked = await play(page, time);
  const kinds = asked.map(id => id.replace(/-.*/, ''));
  assert.deepEqual(kinds, ['fill_word', 'fill_word', 'definition', 'definition', 'definition', ...Array(6).fill('collocation'), 'fill_word', ...kinds.slice(12)]);
  assert.deepEqual(asked.slice(0, 2).map(id => id.split('-')[1]).sort(), ['1', '2']);
  assert.equal(asked[11], 'fill_word-3-0', '平常的补字题照旧排在后面');
  const of = asked.map(id => id.split('-')[1]);
  assert.ok(of.every((id, i) => i === 0 || id !== of[i - 1]), asked.join());
  assert.equal(page.view().phase, 'summary');
});

test('错了的打整词末尾重考，也排在同一个词别的题前面', async () => {
  const { time, device } = setup({ 1: upper() });
  const page = await device.open();
  const asked = await play(page, time, { right: (q, view) => view.repeat || q.type === 'listen' });
  assert.deepEqual(asked.filter(id => id.endsWith('*'))[0], 'fill_word-1-0*');
  const [word] = page.view().words;
  assert.deepEqual([word.total, word.missed, word.fixed], [5, 4, 4]);
  assert.deepEqual(word.notes, { tone: 'written', use: 'Use it.' });
  assert.deepEqual(word.questions.map(({ question }) => question.face ?? question.type).sort(), ['collocation', 'definition', 'listen', 'sentence', 'typed'].sort());
});

test('存储格式：有这两种题的写 3，以前的网页认不得、不接着用；没有的照旧', () => {
  const question = (id, more) => ({ id, type: 'definition', question: 'q', options: ['对', 'x', 'y'], correctAnswer: '对', ...more });
  const create = questions => rounds.createRound({ id: 'r', startedAt: '2026-12-25T02:00:00.000Z', version: null, now: 1, sessionIdFor: id => `s${id}`,
    items: [{ wordId: 1, word: '采取', pinyin: '', audio: '', definition: '', phase: 'learning', recommendedModule: 'exercise', missedTypes: [], reviewsRemaining: 1, notes: {}, questions, extra: null }] });
  assert.equal(create([question('a')]).format, 1);
  assert.ok(!('notes' in create([question('a')]).words[0]), '没有用法的不多存一项');
  assert.equal(create([question('a'), TYPED]).format, 3);
  assert.equal(create([question('a'), SENTENCE]).format, 3);
  const raw = fakeStorage();
  const store = new storage.LocalStore(() => raw);
  const good = create([TYPED, SENTENCE]);
  storage.writeRound(store, 'u', good);
  assert.equal(storage.readRounds(store, 'u').length, 1);
  // 少了界面要用的：整轮不要
  [['authored-2', 'also'], ['authored-2', 'sentence'], ['authored-1', 'translation']].forEach(([id, field]) => {
    storage.writeRound(store, 'u', { ...good, questions: { ...good.questions, [id]: { ...good.questions[id], [field]: undefined } } });
    assert.deepEqual(storage.readRounds(store, 'u'), [], field);
  });
  storage.writeRound(store, 'u', { ...good, questions: { ...good.questions, 'authored-2': { ...good.questions['authored-2'], face: 'spoken' } } });
  assert.deepEqual(storage.readRounds(store, 'u'), [], '不认得的题');
});

test('打整词：对错由总控判；要过第一个字的带上 hintUsed，刷新以后还在', async () => {
  const { time, server, device } = setup({ 1: upper() });
  let page = await device.open();
  const { key } = typedView(page);
  assert.equal(page.view().hinted, false);
  page.round.showHint();
  assert.deepEqual([page.view().hinted, page.view().key], [true, key], '还是同一次作答，接着计时');
  assert.equal(stored(device).current.hint, true);
  assert.equal(stored(device).questions['fill_word-1-0'].contentVersion, 'v1');
  page.kill();
  page = await device.open();
  assert.equal(typedView(page).hinted, true);
  page.round.answer({ answer: '词1了', correct: false });
  await settle();
  assert.equal(page.view().result.correct, true, '界面给的对错不用');
  const [record] = server.records;
  assert.equal(record.contentVersion, 'v1');
  assert.deepEqual([record.questionId, record.hintUsed, record.isCorrect, record.questionType, record.userAnswer], ['fill_word-1-0', true, true, 'fill_word', '词1了']);
  page.round.next(page.view().key);
  assert.equal(page.view().hinted, false, '下一题不带过去');
  page.round.showHint();
  assert.ok(!('hint' in stored(device).current), '别的题没有这个提示');
  await act(page, time);
  assert.ok(!('hintUsed' in server.records[1]), '别的题不带 hintUsed');
});

test('上次打错的一打开就给第一个字，没点按钮的不算用了提示；答错照着再打一遍也不算', async () => {
  const { server, device } = setup({ 1: upper({ hint: true }) });
  const page = await device.open();
  assert.equal(typedView(page).hinted, true);
  page.round.answer({ answer: '不对' });
  await settle();
  assert.deepEqual([page.view().result.correct, page.view().result.comesBack], [false, true]);
  page.round.writeAgain();
  assert.equal(page.view().stage, 'copy');
  page.round.showHint();
  page.round.answer({ answer: '词1' });
  await settle();
  assert.deepEqual(server.records.map(r => [r.isCorrect, r.hintUsed, r.attemptCount]), [[false, false, 1], [true, false, 2]]);
});

test('断网打的整词存着，连上以后按先后补交', async () => {
  const { time, server, device } = setup({ 1: upper(), 2: upper() });
  let page = await device.open();
  server.online = false;
  page.round.showHint();
  await play(page, time, { limit: 2 });
  assert.equal(server.records.length, 0);
  page.kill();
  server.online = true;
  page = await device.open();
  await play(page, time);
  await time.pass(60_000);
  const typed = server.records.filter(r => r.questionId.startsWith('fill_word'));
  assert.deepEqual(typed.map(r => r.hintUsed), [true, false]);
  typed.forEach(r => assert.equal(r.contentVersion, 'v' + r.questionId.split('-')[1]));
  assert.equal(page.view().saving, 'saved');
  assert.equal(new Set(server.records.map(r => r.attemptId)).size, server.records.length);
});

test('拆轮重排不会把已点的首字提示给另一个词', () => {
  const item = wordId => ({
    wordId, recommendedModule: 'exercise', questions: [
      { ...TYPED, id: 'typed' + wordId }, { type: 'definition', id: 'definition' + wordId },
      ...(wordId === 1 ? [] : [0, 1].map(i => ({ type: 'collocation', id: 'phrase' + wordId + i })))
    ]
  });
  const round = rounds.createRound({ items: [1, 2, 3].map(item), sessionIdFor: String, now: 1 });
  assert.equal(rounds.currentStep(round).questionId, 'typed1');
  const { rest, picked } = rounds.splitOff(rounds.showHint(round), [2], 'other', 2, arr => arr);
  assert.equal(rounds.currentStep(rest).questionId, 'typed1');
  assert.equal(rest.current.hint, true);
  assert.ok(!picked.current.hint);
});

test('拆出五级题后，留下的题用旧版也认得的存储格式', async () => {
  const { device } = setup({ 1: upper(), 2: { remaining: REVIEW }, 3: { remaining: REVIEW } });
  const page = await device.open();
  const round = stored(device);
  page.kill();
  const { rest, picked } = rounds.splitOff(round, [1], 'other', 2, arr => arr);
  assert.equal(picked.format, 3);
  assert.equal(rest.format, 1);
  assert.equal(rounds.splitOff(round, [2], 'other', 2, arr => arr).picked.format, 1);
});

for (const level of [5, 6]) test(`访客登录新账号，只继承仍可选的 HSK ${level}`, t => {
  const local = loader();
  const { useStartLevel } = local('src/hooks/useStartLevel');
  t.mock.method(require('react'), 'useEffect', effect => effect());
  t.mock.method(local('components/Onboarding'), 'onboardingSeen', () => true);
  t.mock.method(local('src/hooks/useHskLevel'), 'chosenLevel', () => ({ userId: 'guest_1234567890123456', level }));
  const choose = levels => {
    const saves = [];
    const hsk = { level: 4, levelKnown: true, stats: { levelChosen: false, studiedWords: 0, levels }, chooseLevel: n => saves.push(n) };
    const result = useStartLevel('account', hsk, { returning: false, isNewLearner: true, provenNew: true, looked: true });
    result.settle();
    return [result.level, result.pending, saves];
  };
  assert.deepEqual(choose({ 4: { words: 12 } }), [4, false, []]);
  assert.deepEqual(choose({ [level]: { words: 1 } }), [level, true, [level, level]]);
});

test('逐词练习提交打整词时把题目的内容版本原样发回', async t => {
  const local = loader();
  const { TimeTracker } = local('utils/timeTracker');
  let sent;
  t.mock.method(local('src/lib/authClient'), 'authenticatedFetch', async (_, request) => {
    sent = JSON.parse(request.body);
    return { ok: true, json: async () => ({ success: true }) };
  });
  const tracker = { config: {}, ensureSessionStarted: async () => false };
  await TimeTracker.prototype.trackExercise.call(tracker, {
    questionId: TYPED.id, startTime: new Date(), endTime: new Date(), hintUsed: false, contentVersion: 'abc123'
  });
  assert.equal(sent.contentVersion, 'abc123');
});
