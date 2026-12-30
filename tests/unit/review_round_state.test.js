// 混合复习：一轮的状态怎么变、本机存储、计时器（src/lib/reviewRound/round.ts、storage.ts、clock.ts）。
// 用法：node --test tests/unit/review_round_state.test.js
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { loader } = require('./load_ts');
const { fakeStorage, seeded, DAY } = require('./review_round_env');

const load = loader();
const round = load('src/lib/reviewRound/round');
const storage = load('src/lib/reviewRound/storage');
const { RoundClock } = load('src/lib/reviewRound/clock');

const NOW = new Date(2026, 11, 25, 10).getTime();
const same = items => items;
const reversed = items => [...items].reverse();

/** counts：[释义, 搭配, 填字] 各几道；extra：'listen'、'meaning'、'both'、null */
const item = (wordId, counts = [1, 2, 1], { extra = 'both', preferred = 'listen', module = 'exercise', phase = 'learning' } = {}) => ({
  wordId, word: `词${wordId}`, pinyin: 'cí', audio: 'a', definition: 'word', phase, recommendedModule: module, missedTypes: [], reviewsRemaining: 2,
  questions: ['definition', 'collocation', 'fill_word'].flatMap((type, t) => Array.from({ length: counts[t] }, (_, i) => ({
    id: `${type}-${wordId}-${i}`, type, question: 'q', options: type === 'fill_word' ? ['也对'] : ['对', 'x', 'y', 'z'], correctAnswer: '对',
  }))),
  extra: extra && {
    preferred,
    listen: extra === 'meaning' ? null : { id: `listen-${wordId}`, type: 'listen', audio: 'a.mp3', options: ['对', 'x', 'y', 'z'].map(text => ({ text, audio: `${text}.mp3` })), answer: '对' },
    meaning: extra === 'listen' ? null : { id: `meaning-${wordId}`, type: 'meaning', stem: '词', options: ['对', 'x', 'y', 'z'].map(text => ({ text })), answer: '对' },
  },
});
const create = (items, options = {}) => round.createRound({
  id: 'r1', items, startedAt: '2026-12-25T02:00:00.000Z', version: 'v1', now: NOW, sessionIdFor: id => `s${id}`, ...options,
});
const ids = r => r.steps.map(step => (step.kind === 'material' ? `material-${step.wordId}` : step.questionId + (step.repeat ? '*' : '')));
const words = r => r.steps.map(step => step.wordId);
const take = (r, answer, correct = answer === '对') => round.takeAnswer(r, answer, correct, NOW);
/** 答这一步再往下 */
const go = (r, ok = true) => {
  let next = r;
  if (round.currentStep(r).kind === 'question') {
    next = take(r, ok ? '对' : 'x', ok).round;
    if (!next.current.done) next = take(next, 'y', false).round;
  }
  return round.advance(next, NOW, same);
};
const typeOf = id => id.split('-')[0];

test('先看材料，再全部释义、全部搭配、全部填字，新题最后；接口给的题一道不多一道不少', () => {
  const random = seeded(3);
  for (let n = 0; n < 800; n += 1) {
    const items = Array.from({ length: 1 + Math.floor(random() * 4) }, (_, i) => item(i + 1,
      [Math.floor(random() * 2), Math.floor(random() * 4), 1 + Math.floor(random() * 2) - (i ? 1 : 0)],
      { extra: ['both', 'listen', 'meaning', null][Math.floor(random() * 4)], preferred: random() < 0.5 ? 'listen' : 'meaning',
        module: ['exercise', 'word', 'collocation'][Math.floor(random() * 3)] }));
    const r = create(items);
    const order = ids(r).map(id => ['material', 'definition', 'collocation', 'fill_word', 'listen', 'meaning'].indexOf(typeOf(id))).map(k => Math.min(k, 4));
    assert.deepEqual(order, [...order].sort((a, b) => a - b), ids(r).join());
    const thesis = ids(r).filter(id => !['material', 'listen', 'meaning'].includes(typeOf(id)));
    assert.deepEqual([...thesis].sort(), items.flatMap(it => it.questions.map(q => q.id)).sort());
    items.forEach(it => {
      const extras = ids(r).filter(id => id === `listen-${it.wordId}` || id === `meaning-${it.wordId}`);
      const wanted = it.extra && (it.extra[it.extra.preferred] ?? it.extra.listen ?? it.extra.meaning);
      assert.deepEqual(extras, wanted ? [wanted.id] : [], '每个词最多一道，默认用 preferred');
      assert.equal(ids(r).includes(`material-${it.wordId}`), it.recommendedModule !== 'exercise');
    });
  }
});

test('四个词的正常一轮：同一个词从不连着出现', () => {
  const r = create([1, 2, 3, 4].map(id => item(id)));
  assert.equal(r.steps.length, 20);
  assert.ok(words(r).every((id, i) => i === 0 || id !== words(r)[i - 1]), words(r).join());
});

test('没有录音的听音题换成看词选意思', () => {
  const quietItem = item(1);
  quietItem.extra.listen.audio = '';
  assert.ok(ids(create([quietItem])).includes('meaning-1'));
  assert.ok(ids(create([item(1)], { quiet: true })).includes('meaning-1'));
  assert.ok(!ids(create([item(1, [1, 0, 0], { extra: 'listen' })], { quiet: true })).some(id => id.startsWith('listen')));
});

test('选择题第一次选错：划掉再选；揭晓后往下，末尾重考一次、选项换过顺序', () => {
  let r = create([item(1, [1, 0, 0], { extra: null }), item(2, [1, 0, 0], { extra: null })]);
  const first = take(r, 'x');
  assert.equal(first.outcome, 'again');
  assert.deepEqual(first.round.current.eliminated, ['x']);
  assert.equal(take(first.round, 'x'), null, '划掉的不能再选');
  assert.equal(take(first.round, '没有的'), null);
  assert.equal(round.advance(first.round, NOW, same), first.round, '没答完不能往下');
  const second = take(first.round, '对');
  assert.equal(second.outcome, 'right');
  assert.equal(second.tries, 2);
  assert.equal(take(second.round, '对'), null, '答完了不再收');
  r = go(round.advance(second.round, NOW, reversed));
  assert.deepEqual(ids(r), ['definition-1-0', 'definition-2-0', 'definition-1-0*']);
  const again = round.questionAt(r, round.currentStep(r));
  assert.deepEqual([...again.options].sort(), ['x', 'y', 'z', '对'].sort());
  assert.deepEqual(round.summaryOf(r).map(({ right, missed, fixed }) => [right, missed, fixed]), [[0, 1, 0], [1, 0, 0]]);
  r = go(r);
  assert.ok(r.finishedAt);
  assert.deepEqual(round.summaryOf(r).map(({ right, missed, fixed }) => [right, missed, fixed]), [[0, 1, 1], [1, 0, 0]]);
});

test('重考又答错不再排；小结记没重考对；划掉以后再选对的不算重考对', () => {
  let r = go(create([item(1, [1, 0, 0], { extra: null })]), false);
  const again = take(r, 'x');
  r = round.advance(take(again.round, '对').round, NOW, same);
  assert.ok(r.finishedAt);
  assert.equal(round.summaryOf(r)[0].fixed, 0);
  assert.equal(r.steps.length, 2);
});

test('填字题答错可以照着再写，再写不改第一次的对错', () => {
  let r = create([item(1, [0, 0, 1], { extra: null })]);
  assert.equal(round.writeAgain(r), r);
  r = take(r, '错', false).round;
  r = round.writeAgain(r);
  assert.equal(r.current.copying, true);
  const copied = take(r, '对', true);
  assert.equal(copied.tries, 2);
  r = round.advance(copied.round, NOW, same);
  assert.deepEqual(ids(r), ['fill_word-1-0', 'fill_word-1-0*'], '照样重考');
  assert.equal(r.marks['fill_word-1-0'].first, false);
  assert.equal(r.steps[1].options, undefined, '填字题的 options 是另一种写法，不当选项打乱');
});

test('重考也轮着来，不和刚做的那道同一个词', () => {
  let r = create([1, 2, 3].map(id => item(id, [1, 0, 0], { extra: null })));
  while (!r.finishedAt && !r.repeatsAdded) r = go(r, false);
  assert.ok(words(r).every((id, i) => i === 0 || id !== words(r)[i - 1]), words(r).join());
  assert.equal(r.steps.length, 6);
});

test('不方便听：剩下的听音题都换成看词选意思，没有的去掉，选错过的不再考', () => {
  const start = create([item(1, [1, 0, 0]), item(2, [1, 0, 0], { extra: 'listen' }), item(3, [1, 0, 0]), item(4, [1, 0, 0])]);
  let r = round.withoutListening(start, NOW, same);
  assert.deepEqual(ids(r).slice(4).sort(), ['meaning-1', 'meaning-3', 'meaning-4']);
  assert.equal(round.progressOf(r).total, 7);
  // 只有这一道放不出来：别的听音题不动
  r = go(go(go(go(start))));
  const before = ids(r);
  r = round.withoutListening(r, NOW, same, true);
  assert.equal(before[4], 'listen-1');
  assert.deepEqual(ids(r).slice(4).sort(), ['listen-2', 'listen-3', 'listen-4', 'meaning-1']);
  // 选错过一次：直接去掉，末尾也不重考
  r = take(go(r), 'x').round;
  const gone = round.currentStep(r).questionId;
  r = round.withoutListening(r, NOW, same, true);
  assert.ok(!ids(r).includes(gone));
  assert.deepEqual(r.missed, []);
  assert.deepEqual(r.current, { eliminated: [], done: null, copying: false });
});

test('最后一道是换不了的听音题：去掉就是做完了', () => {
  let r = go(create([item(1, [1, 0, 0], { extra: 'listen' })]));
  assert.equal(round.currentStep(r).questionId, 'listen-1');
  r = round.withoutListening(r, NOW, same);
  assert.ok(r.finishedAt);
  // 前面有答错的：接着重考
  r = go(create([item(1, [1, 0, 0], { extra: 'listen' })]), false);
  r = round.withoutListening(r, NOW, same);
  assert.deepEqual(ids(r), ['definition-1-0', 'definition-1-0*']);
});

test('去掉几个词：别的词的进度、对错、待重考都不变，剩下的照样不连着', () => {
  const random = seeded(5);
  for (let n = 0; n < 500; n += 1) {
    let r = create([1, 2, 3, 4].map(id => item(id, undefined, { module: id % 2 ? 'word' : 'exercise' })));
    const steps = Math.floor(random() * 22);
    for (let i = 0; i < steps; i += 1) r = go(r, random() < 0.7);
    if (r.finishedAt) continue;
    if (random() < 0.3 && round.currentStep(r).kind === 'question') r = take(r, 'x', false).round;
    const out = [1, 2, 3, 4].filter(() => random() < 0.4);
    const kept = round.removeWords(r, out, NOW, same);
    const mine = id => !out.some(w => round.questionAt(r, { questionId: id }).wordId === w);
    assert.deepEqual(kept.words.map(w => w.wordId), [1, 2, 3, 4].filter(id => !out.includes(id)));
    assert.deepEqual(kept.marks, Object.fromEntries(Object.entries(r.marks).filter(([id]) => mine(id))));
    if (kept.finishedAt) {
      assert.equal(round.wordsLeft(r).filter(id => !out.includes(id)).length, 0);
      continue;
    }
    assert.deepEqual(round.wordsLeft(kept), round.wordsLeft(r).filter(id => !out.includes(id)));
    const left = ids(r).slice(r.at).filter((_, i) => !out.includes(r.steps[r.at + i].wordId));
    // 剩下的题一道不少；走到头时把待重考的排了进来
    assert.deepEqual(ids(kept).slice(kept.at).filter(id => !(kept.repeatsAdded && !r.repeatsAdded) || !id.endsWith('*')).sort(), left.sort());
    if (r.current.eliminated.length && !out.includes(r.steps[r.at].wordId)) {
      assert.deepEqual(round.currentStep(kept), round.currentStep(r), '选错过一次的那道留在原位');
      assert.deepEqual(kept.current, r.current);
    } else if (!r.current.done || out.includes(r.steps[r.at].wordId)) {
      assert.deepEqual(kept.current, { eliminated: [], done: null, copying: false });
    }
  }
});

test('分出一个词单独做：会话、时长、进度跟着走，两边加起来正好是原来的', () => {
  let r = create([1, 2, 3].map(id => item(id)));
  for (let i = 0; i < 5; i += 1) r = go(r, i !== 1);
  r = round.addTime(r, 2, 5000, 6000);
  const { picked, rest } = round.splitOff(r, [2], 'r2', NOW, same);
  assert.equal(picked.id, 'r2');
  assert.equal(rest.id, 'r1');
  assert.deepEqual(picked.words, r.words.filter(w => w.wordId === 2));
  assert.deepEqual(rest.words, r.words.filter(w => w.wordId !== 2));
  assert.deepEqual({ ...picked.marks, ...rest.marks }, r.marks);
  assert.equal(picked.startedAt, r.startedAt, '续做检查仍从原来那轮开始算');
});

test('隔了天，巩固期答错过的词要重新来；学习期的、没答错的接着做', () => {
  const tomorrow = NOW + DAY;
  const wrongOnce = phase => go(create([item(1, undefined, { phase })]), false);
  assert.deepEqual(round.wordsToRestart(wrongOnce('consolidation'), tomorrow), [1]);
  assert.deepEqual(round.wordsToRestart(wrongOnce('relearning'), tomorrow), [1]);
  assert.deepEqual(round.wordsToRestart(wrongOnce('learning'), tomorrow), []);
  assert.deepEqual(round.wordsToRestart(wrongOnce('consolidation'), NOW + 3600_000), [], '同一天接着做');
  assert.deepEqual(round.wordsToRestart(wrongOnce('consolidation'), new Date(2026, 11, 26, 1).getTime()), [], '半夜还没到清早 4 点，服务器也还没排');
  assert.deepEqual(round.wordsToRestart(go(create([item(1, undefined, { phase: 'consolidation' })])), tomorrow), []);
  // 只错了新题的不算
  let r = create([item(1, [1, 0, 0], { phase: 'consolidation' })]);
  r = go(go(r), false);
  assert.deepEqual(round.wordsToRestart(r, tomorrow), []);
});

test('进度条：做到哪一段、重考时数重考的', () => {
  let r = create([item(1, [1, 0, 0], { extra: null }), item(2, [1, 0, 0], { extra: null })]);
  assert.deepEqual(round.progressOf(r), { states: ['now', 'todo'], at: 1, total: 2, repeat: false });
  const again = take(r, 'x').round;
  assert.deepEqual(round.progressOf(again).states, ['again', 'todo']);
  const done = take(again, '对').round;
  assert.deepEqual(round.progressOf(done), { states: ['wrong', 'todo'], at: 1, total: 2, repeat: false });
  r = go(round.advance(done, NOW, same));
  assert.deepEqual(round.progressOf(r), { states: ['again', 'right'], at: 1, total: 1, repeat: true });
  assert.deepEqual(round.progressOf(take(r, '对').round).states, ['right', 'right']);
});

// ---- 本机存储 ----

test('存了再读出来一样；坏了的、对不上的删掉，不影响别的', () => {
  const raw = fakeStorage();
  const store = new storage.LocalStore(() => raw);
  const r = go(create([item(1), item(2)]), false);
  storage.writeRound(store, 'u', r);
  const text = raw.getItem('reviewRound:u:r1');
  assert.deepEqual(storage.readRounds(store, 'u'), [r]);
  const broken = [
    '', '{', 'null', '[]', '"x"', '{}', text.slice(0, -20),
    JSON.stringify({ ...r, steps: [...r.steps, { kind: 'question', wordId: 1, questionId: '没有的' }] }),
    JSON.stringify({ ...r, at: 99 }), JSON.stringify({ ...r, at: null }), JSON.stringify({ ...r, words: [] }), JSON.stringify({ ...r, startedAt: 'x' }),
    JSON.stringify({ ...r, current: null }), JSON.stringify({ ...r, questions: null }), JSON.stringify({ ...r, missed: ['没有的'] }),
    JSON.stringify({ ...r, marks: { 'definition-1-0': {} } }),
  ];
  broken.forEach((value, i) => {
    raw.setItem('reviewRound:u:r2', value);
    assert.deepEqual(storage.readRounds(store, 'u').map(x => x.id), ['r1'], `${i}`);
    assert.equal(raw.getItem('reviewRound:u:r2'), null, `${i} 没删掉`);
  });
});

test('不认得的格式版本：不用也不删，30 天后清掉', () => {
  const raw = fakeStorage();
  const store = new storage.LocalStore(() => raw);
  raw.setItem('reviewRound:u:new', JSON.stringify({ format: 99, savedAt: NOW }));
  assert.deepEqual(storage.readRounds(store, 'u'), []);
  assert.equal(storage.unfinishedOf(store, 'u', NOW), null);
  storage.pruneRounds(store, NOW + 29 * DAY);
  assert.ok(raw.getItem('reviewRound:u:new'));
  storage.pruneRounds(store, NOW + 30 * DAY);
  assert.equal(raw.getItem('reviewRound:u:new'), null);
});

test('写不进浏览器：这一页照常用，知道没存住；空出地方以后又能存', () => {
  const raw = fakeStorage();
  const store = new storage.LocalStore(() => raw);
  store.set('a', '1');
  raw.full = true;
  store.set('a', '2');
  store.set('b', '3');
  assert.equal(store.get('a'), '2');
  assert.deepEqual(store.keys(''), ['a', 'b']);
  assert.deepEqual([store.persists('a'), store.persists('b')], [false, false]);
  raw.full = false;
  store.set('a', '4');
  assert.equal(raw.getItem('a'), '4');
  assert.ok(store.persists('a'));
  store.remove('b');
  assert.deepEqual(store.keys(''), ['a']);
  // 整个用不了（一访问就抛错）
  const none = new storage.LocalStore(() => { throw new Error('SecurityError'); });
  none.set('x', '1');
  assert.equal(none.get('x'), '1');
  none.remove('x');
  assert.equal(none.get('x'), null);
  assert.deepEqual(none.keys(''), []);
});

test('没做完的一轮给首页看：还剩哪几个词、几道题；做完的、太久的不算', () => {
  const raw = fakeStorage();
  const store = new storage.LocalStore(() => raw);
  let r = create([item(1, [1, 0, 0], { extra: null }), item(2, [1, 0, 0], { extra: null })]);
  storage.writeRound(store, 'u', go(r, false));
  assert.deepEqual(storage.unfinishedOf(store, 'u', NOW), { words: [{ wordId: 1, word: '词1' }, { wordId: 2, word: '词2' }], questionsLeft: 2 });
  assert.equal(storage.unfinishedOf(store, 'other', NOW), null);
  assert.equal(storage.unfinishedOf(store, 'u', NOW + 31 * DAY), null);
  while (!r.finishedAt) r = go(r);
  storage.writeRound(store, 'u', r);
  assert.equal(storage.unfinishedOf(store, 'u', NOW), null);
  // 点了其中一个词分成两轮：合起来算，先开的在前
  const both = create([item(1, [1, 0, 0], { extra: null }), item(2, [1, 1, 0], { extra: null })]);
  const { picked, rest } = round.splitOff(both, [1], 'r0', NOW + 1000, same);
  [picked, rest].forEach(part => storage.writeRound(store, 'u', part));
  const open = storage.unfinishedOf(store, 'u', NOW + 2000);
  assert.deepEqual(open, { words: [{ wordId: 2, word: '词2' }, { wordId: 1, word: '词1' }], questionsLeft: 3 });
  assert.deepEqual(storage.stillToReview(open, [7, 1, 8], [8, 2]), [2, 1, 7], '没做完的轮里剩下的，加上到期、今天还没复习的');
  assert.deepEqual(storage.stillToReview(null, [7, 8], [8]), [7]);
});

test('访客注册后改名：只动自己的键，新账号已有的不盖掉；删除同理', () => {
  const raw = fakeStorage();
  const store = new storage.LocalStore(() => raw);
  const mine = { 'reviewRound:guest_a:r1': '1', 'reviewRoundDay:guest_a': '2', 'reviewRoundAnswer:guest_a:00000001:x': '3', 'reviewRoundEnd:guest_a:s1': '4' };
  Object.entries({ ...mine, 'reviewRoundTab:guest_a': 't', 'reviewRound:guest_ab:r1': '别人', 'reviewRoundDay:user9': '已有' }).forEach(([k, v]) => raw.setItem(k, v));
  storage.renameStored(store, 'guest_a', 'user9');
  assert.deepEqual(raw.all(), {
    'reviewRound:guest_ab:r1': '别人', 'reviewRoundDay:user9': '已有', 'reviewRound:user9:r1': '1',
    'reviewRoundAnswer:user9:00000001:x': '3', 'reviewRoundEnd:user9:s1': '4',
  });
  storage.forgetStored(store, 'user9');
  assert.deepEqual(raw.all(), { 'reviewRound:guest_ab:r1': '别人' });
});

test('改名时浏览器存不下：旧的留在存储里，重开页面接着挪；这一页里照常用新的', () => {
  const disk = fakeStorage();
  const page = () => new storage.LocalStore(() => disk);
  let store = page();
  const mine = () => storage.readRounds(store, 'user9').map(({ id }) => id);
  storage.writeRound(store, 'guest_a', create([item(1)]));
  storage.writeDay(store, 'guest_a', { day: '2026-12-25', done: [3] });
  const before = disk.getItem('reviewRound:guest_a:r1');
  disk.full = key => key.startsWith('reviewRound:'); // 一轮有几十 KB，写不下；短的写得下
  storage.renameStored(store, 'guest_a', 'user9');
  assert.deepEqual([mine(), storage.readRounds(store, 'guest_a')], [['r1'], []]);
  assert.equal(disk.getItem('reviewRound:guest_a:r1'), before, '新的没存住，旧的不能删');
  assert.equal(disk.getItem('reviewRoundMove:reviewRound:guest_a:r1'), 'reviewRound:user9:r1', '记下没搬完的是哪个键');

  store = page(); // 重开，这时有空间了
  disk.full = false;
  storage.resumeMoves(store);
  assert.deepEqual(mine(), ['r1']);
  assert.deepEqual(Object.keys(disk.all()).sort(), ['reviewRound:user9:r1', 'reviewRoundDay:user9']);
});

test('存满以后又答过、旧的那份已经不是最新的，再改名：存储里那份照样留着，重开接着搬', () => {
  const disk = fakeStorage();
  let store = new storage.LocalStore(() => disk);
  storage.writeRound(store, 'guest_a', { ...create([item(1)]), savedAt: 1 });
  disk.full = key => key.startsWith('reviewRound:');
  storage.writeRound(store, 'guest_a', { ...create([item(1)]), savedAt: 2 });
  assert.ok(!store.persists('reviewRound:guest_a:r1'), '(前提) 最新的只在内存里');
  storage.renameStored(store, 'guest_a', 'user9');
  assert.equal(storage.readRounds(store, 'user9')[0].savedAt, 2, '这一页用最新的');
  assert.ok(disk.getItem('reviewRound:guest_a:r1'), '存储里的旧一份不能删');
  store = new storage.LocalStore(() => disk);
  disk.full = false;
  storage.resumeMoves(store);
  assert.equal(storage.readRounds(store, 'user9')[0].savedAt, 1);
  assert.deepEqual(Object.keys(disk.all()), ['reviewRound:user9:r1']);
});

test('没搬完的键只搬那几个：之后这个访客新开的一轮、新答的题不跟着走；搬完记号马上清掉', () => {
  const disk = fakeStorage();
  let store = new storage.LocalStore(() => disk);
  storage.writeRound(store, 'guest_a', create([item(1)]));
  disk.full = key => key.startsWith('reviewRound:user9');
  storage.renameStored(store, 'guest_a', 'user9');
  // 没登录上，还是原来的访客，又开了一轮
  storage.writeRound(store, 'guest_a', { ...create([item(2)]), id: 'r2' });
  store.set('reviewRoundAnswer:guest_a:00000001:x', '{}');
  store = new storage.LocalStore(() => disk);
  disk.full = false;
  storage.resumeMoves(store);
  assert.deepEqual(Object.keys(disk.all()).sort(), ['reviewRound:guest_a:r2', 'reviewRound:user9:r1', 'reviewRoundAnswer:guest_a:00000001:x']);
});

test('退出时同意丢掉的才删：清理进行到一半别的标签页又写进来一条，留着', () => {
  const disk = fakeStorage();
  const store = new storage.LocalStore(() => disk);
  const answer = n => `reviewRoundAnswer:user9:0000000${n}:x`;
  [1, 2].forEach(n => store.set(answer(n), '{}'));
  storage.writeRound(store, 'user9', create([item(1)]));
  const { removeItem } = disk;
  disk.removeItem = key => {
    disk.removeItem = removeItem;
    disk.setItem(answer(3), '{}');
    removeItem(key);
  };
  storage.forgetStored(store, 'user9', [answer(1)]);
  assert.deepEqual(Object.keys(disk.all()).sort(), [answer(2), answer(3)]);
  storage.forgetStored(store, 'user9');
  assert.deepEqual(disk.all(), {});
});

test('退出时，注册那会儿没搬完的作答不在同意丢掉的清单里：原来那份和记号都留着', () => {
  const disk = fakeStorage();
  const signedUp = new storage.LocalStore(() => disk);
  signedUp.set('reviewRoundAnswer:guest_a:00000001:x', '{}');
  storage.writeRound(signedUp, 'guest_a', create([item(1)]));
  disk.full = key => /^reviewRound(Answer)?:user9/.test(key);
  storage.renameStored(signedUp, 'guest_a', 'user9');
  // 另一个早就开着的标签页退出：看不到那一页内存里的
  storage.forgetStored(new storage.LocalStore(() => disk), 'user9', []);
  assert.deepEqual(Object.keys(disk.all()).sort(), ['reviewRoundAnswer:guest_a:00000001:x', 'reviewRoundMove:reviewRoundAnswer:guest_a:00000001:x']);
});

test('改名时存不下、之后同一页里存住了或者做完删掉了：旧的跟着删，不会又冒出来；删账号也不留', () => {
  for (const [name, then] of [
    ['存住了', store => storage.writeRound(store, 'user9', { ...create([item(1)]), savedAt: NOW })],
    ['做完删掉', store => storage.deleteRound(store, 'user9', 'r1')],
    ['删账号', store => storage.forgetStored(store, 'user9')],
  ]) {
    const disk = fakeStorage();
    const store = new storage.LocalStore(() => disk);
    storage.writeRound(store, 'guest_a', create([item(1)]));
    disk.full = key => key.startsWith('reviewRound:');
    storage.renameStored(store, 'guest_a', 'user9');
    disk.full = false;
    then(store);
    const left = name === '存住了' ? ['reviewRound:user9:r1'] : [];
    assert.deepEqual(Object.keys(disk.all()), left, `${name}：旧的和记号当场就清`);
    const again = new storage.LocalStore(() => disk);
    storage.resumeMoves(again);
    assert.deepEqual(Object.keys(disk.all()), left, name);
  }
});

// ---- 计时 ----

test('计时：每一刻只算给一个词；发呆最多 90 秒；切到后台的不算有效', () => {
  let now = 0;
  const clock = new RoundClock(() => now, true);
  const pass = ms => { now += ms; };
  clock.focus(1);
  pass(10_000);
  clock.focus(2); // 换到第二个词
  pass(5_000);
  clock.activity();
  pass(300_000); // 发呆 5 分钟
  clock.activity();
  pass(4_000);
  clock.hide();
  pass(600_000); // 锁屏 10 分钟
  clock.show();
  clock.show();
  pass(6_000);
  assert.deepEqual(clock.take(), [
    { wordId: 1, activeMs: 10_000, totalMs: 10_000 },
    { wordId: 2, activeMs: 5_000 + 90_000 + 4_000 + 6_000, totalMs: 915_000 },
  ]);
  assert.deepEqual(clock.take(), [], '取走就清掉，不重复算');
  clock.focus(null);
  pass(50_000);
  clock.focus(1);
  pass(1_000);
  assert.deepEqual(clock.take(), [{ wordId: 1, activeMs: 1_000, totalMs: 1_000 }], '看小结、取题的时间不算');
});

test('计时：随机来回切换，几个词的有效时长加起来等于只有一个计时器时的', () => {
  const random = seeded(9);
  for (let n = 0; n < 200; n += 1) {
    let now = 0;
    const split = new RoundClock(() => now, true);
    const whole = new RoundClock(() => now, true);
    split.focus(1);
    whole.focus(1);
    for (let i = 0; i < 60; i += 1) {
      now += Math.floor(random() * 40_000);
      const what = Math.floor(random() * 4);
      if (what === 0) {
        split.activity(); // 换题总是点出来的
        whole.activity();
        split.focus(1 + Math.floor(random() * 4));
      } else [split, whole].forEach(clock => [clock.activity, clock.hide, clock.show][what - 1].call(clock));
    }
    const sum = (list, key) => list.reduce((all, entry) => all + entry[key], 0);
    const [a, b] = [split.take(), whole.take()];
    assert.equal(sum(a, 'activeMs'), sum(b, 'activeMs'));
    assert.equal(sum(a, 'totalMs'), now);
  }
});

test('新题的选项带上意思、是哪个词的，选错了好告诉学习者；没有的不带', () => {
  const extra = {
    preferred: 'listen',
    listen: { id: 'listen-1', type: 'listen', audio: 'a', answer: '顺利', options: [{ text: '顺利', audio: 'b', meaning: 'smooth' }, { text: '顺便', audio: 'c', meaning: null }] },
    meaning: { id: 'meaning-1', type: 'meaning', stem: '顺利', pinyin: null, answer: 'smooth', options: [{ text: 'smooth', word: '顺利' }, { text: 'important', word: '重要' }] },
  };
  const made = round.createRound({
    id: 'r', startedAt: '2026-12-25T00:00:00Z', version: 'v', now: 0, sessionIdFor: id => `s${id}`,
    items: [{ wordId: 1, word: '顺利', pinyin: '', audio: '', definition: '', phase: 'learning', recommendedModule: 'exercise', missedTypes: [], reviewsRemaining: 1, questions: [], extra }],
  });
  assert.deepEqual(made.questions['listen-1'].optionMeaning, { 顺利: 'smooth' });
  assert.deepEqual(made.questions['listen-1'].optionAudio, { 顺利: 'b', 顺便: 'c' });
  assert.deepEqual(made.questions['meaning-1'].optionWord, { smooth: '顺利', important: '重要' });
});
