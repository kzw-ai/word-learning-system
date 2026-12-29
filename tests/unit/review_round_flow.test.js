// 混合复习：从打开复习页到小结的整个过程，接假后端（src/lib/reviewRound/controller.ts）。
// 用法：node --test tests/unit/review_round_flow.test.js
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { loader } = require('./load_ts');
const { act, fakeDevice, fakeServer, fakeTime, play, seeded, settle, DAY, HOUR } = require('./review_round_env');

const load = loader();
const REVIEW = { definition: 1, collocation: 1, fill_word: 1 };
const KNOWN = { definition: 0, collocation: 0, fill_word: 0 };
const MINUTE = 60_000;
/** ids 各词都到期；给了 word 就用它的状态 */
const setup = (ids, { word = () => ({ remaining: REVIEW }), ...options } = {}) => {
  const time = fakeTime();
  const server = fakeServer(time, Object.fromEntries(ids.map(id => [id, word(id)])));
  return { time, server, device: fakeDevice(load, { time, server, random: seeded(1), ...options }) };
};
/** 题号是哪个词的（collocation-2-1* → 2） */
const wordAt = id => Number(id.split('-')[1].replace('*', ''));
const wordsOf = view => [...new Set(view.words.map(word => word.wordId))].sort((a, b) => a - b);
const firstAnswers = server => {
  const first = {};
  server.records.forEach(r => { first[`${r.sessionId}/${r.questionId}`] ??= r.ok; });
  return first;
};

test('一轮从头到尾：四个词、每个词一节会话、作答齐全、小结对得上', async () => {
  const { time, server, device } = setup([1, 2, 3, 4], { word: id => ({ remaining: REVIEW, wrong: id === 2 ? 'collocation' : null }) });
  const page = await device.open();
  const opened = time.real;
  assert.deepEqual(page.view().module, 'collocation', '上次答错的先看材料');
  const missed = new Set(['definition-1-0', 'meaning-2']);
  const asked = await play(page, time, { right: (q, view) => view.repeat || !missed.has(q.id) || view.stage === 'again' });
  assert.equal(asked[0], 'material-2');
  assert.deepEqual(asked.slice(-2).sort(), ['definition-1-0*', 'meaning-2*']);
  const view = page.view();
  assert.equal(view.phase, 'summary');
  assert.deepEqual([view.saving, view.details, view.dueLeft], ['saved', 'ready', 0]);
  assert.deepEqual(view.words.map(w => [w.wordId, w.total, w.right, w.missed, w.fixed]), [[1, 5, 4, 1, 1], [2, 5, 4, 1, 1], [3, 5, 5, 0, 0], [4, 5, 5, 0, 0]]);
  assert.ok(view.words.every(w => /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(w.nextReviewAt)));
  assert.equal(Object.keys(server.sessions).length, 4);
  assert.equal(new Set(server.records.map(r => r.attemptId)).size, server.records.length);
  server.records.forEach(r => {
    assert.equal(typeof r.isRetry, 'boolean');
    assert.equal(r.isRetry, r.attemptCount > 1);
    if (/^(listen|meaning)/.test(r.questionId)) assert.ok(r.options.length === 4 && r.options.includes(r.selectedAnswer) && r.materialVersion === 'v1');
  });
  Object.values(server.sessions).forEach(s => assert.ok(!('initialLevel' in s) && s.sessionType === 'exercise' && s.moduleType === 'exercise'));
  assert.ok(Object.values(server.ends).every(end => end.completed));
  assert.equal(Date.parse(Object.values(server.sessions).find(s => s.wordId === 2).startTime), opened, '会话从第一次看到这个词算起');
  [1, 2, 3, 4].forEach(id => assert.equal(server.state(id).remaining.collocation, 0));
});

test('学习时长只计一次：几个词的加起来就是这一轮花的时间，续做带上之前的', async () => {
  const { time, server, device } = setup([1, 2, 3]);
  const start = time.real;
  let page = await device.open();
  await play(page, time, { limit: 5 });
  page.round.leave();
  await settle();
  // 每个词的：答一题 3 秒、看结果 3 秒，正好是它自己那几步的（前 5 题：释义 1、2、3，搭配 1、2；关掉时最后一题看完了结果）
  assert.deepEqual(Object.fromEntries(Object.values(server.ends).map(end => [server.sessions[end.sessionId].wordId, end.activeTimeSeconds])), { 1: 12, 2: 12, 3: 6 });
  const before = Object.values(server.ends).reduce((sum, end) => sum + end.activeTimeSeconds, 0);
  const answered = time.real - start;
  assert.ok(Math.abs(before - answered / 1000) <= 3, `${before} ${answered}`);
  assert.ok(Object.values(server.ends).every(end => !end.completed));
  await time.pass(2 * HOUR);
  const again = time.real;
  page = await device.open();
  await play(page, time);
  const total = Object.values(server.ends).reduce((sum, end) => sum + end.activeTimeSeconds, 0);
  assert.ok(Math.abs(total - (answered + time.real - again) / 1000) <= 3, `${total}`);
  assert.equal(Object.keys(server.sessions).length, 3, '续做用同一个会话号');
});

test('到期 9 个分成 3、3、3；每一轮都换新的词', async () => {
  const { time, server, device } = setup([1, 2, 3, 4, 5, 6, 7, 8, 9]);
  const page = await device.open();
  const rounds = [];
  while (page.view().phase !== 'empty') {
    await play(page, time);
    rounds.push(wordsOf(page.view()));
    void page.round.nextRound();
    await settle();
  }
  assert.deepEqual(rounds, [[1, 2, 3], [4, 5, 6], [7, 8, 9]]);
  assert.deepEqual(server.extrasAsked, [true, true, true]);
  assert.equal(page.view().nextReviewAt, '2026-12-28 20:00:00');
});

test('每天前 12 个词带新题，后面的不带；第二天重新数', async () => {
  const { time, server, device } = setup(Array.from({ length: 16 }, (_, i) => i + 1), { word: () => ({ remaining: { ...REVIEW, definition: 0 } }) });
  let page = await device.open();
  const asked = [];
  for (let i = 0; i < 4; i += 1) {
    asked.push(await play(page, time));
    page.round.leave();
    page = await device.open();
  }
  assert.equal(page.view().phase, 'empty');
  assert.deepEqual(server.extrasAsked, [true, true, true, false]);
  assert.deepEqual(asked.map(ids => ids.filter(id => /^(listen|meaning)/.test(id)).length), [4, 4, 4, 0]);
  server.words[20] = { remaining: REVIEW };
  await time.nextMorning();
  page = await device.open();
  assert.equal(server.extrasAsked.pop(), true);
});

for (const [name, close] of [['点关闭退出', page => page.round.leave()], ['直接被系统关掉', page => page.kill()]]) {
  test(`每天只做三四题就走（${name}）：每个词都能往前走，最后都做完`, async () => {
    for (let seed = 1; seed <= 8; seed += 1) {
      const random = seeded(seed);
      const { time, server, device } = setup([1, 2, 3, 4, 5], {
        random, word: id => (id % 2 ? { remaining: { definition: 1, collocation: 2, fill_word: 2 } } : { phase: 'consolidation', remaining: KNOWN }),
      });
      let days = 0;
      const level = id => server.state(id).level;
      const done = () => [1, 2, 3, 4, 5].every(id => (id % 2 ? Object.values(server.state(id).remaining).every(n => n === 0) : level(id) >= 1));
      for (; days < 150 && !done(); days += 1) {
        const page = await device.open();
        await play(page, time, { limit: 3 + Math.floor(random() * 2), right: () => random() < 0.93 });
        close(page);
        await time.nextMorning();
      }
      assert.ok(done(), `seed ${seed}：${days} 天还没做完 ${JSON.stringify([1, 2, 3, 4, 5].map(id => server.state(id)))}`);
    }
  });
}

test('首答没交上时退出：重开先补首答，重考的不会先到', async () => {
  const { time, server, device } = setup([1, 2]);
  let page = await device.open();
  const answersOnly = path => (path.endsWith('/record') || path.endsWith('/start') ? { status: 503, body: null } : null);
  server.override = answersOnly;
  await play(page, time, { limit: 4, right: () => false });
  assert.equal(server.records.length, 0);
  page.kill();
  server.override = null;
  await time.pass(HOUR);
  page = await device.open();
  assert.ok(server.records.length >= 4 && server.records.every(r => !r.ok));
  await play(page, time);
  assert.equal(page.view().phase, 'summary');
  const first = firstAnswers(server);
  assert.equal(first[Object.keys(first).find(key => key.endsWith('definition-1-0'))], false, '重考答对了也还是第一次答错');
  // 答完的时间按真正答的时候算，不是补交的时候
  assert.ok(server.records[0].at < time.real - HOUR);
});

test('隔天接着做：同一轮、同一个会话号、不重新取题', async () => {
  const { time, server, device } = setup([1, 2, 3]);
  let page = await device.open();
  const before = await play(page, time, { limit: 4 });
  const key = page.view().question.id;
  page.kill();
  await time.nextMorning(3);
  page = await device.open();
  assert.equal(page.view().question.id, key);
  const after = await play(page, time);
  assert.deepEqual(server.log.filter(line => line.startsWith('round')), ['round 1,2,3']);
  assert.equal(new Set([...before, ...after]).size, before.length + after.length, '没有哪道重问');
  assert.equal(Object.keys(server.sessions).length, 3);
});

test('正看着结果时被关掉：重开直接到下一题，不重问', async () => {
  const { time, device } = setup([1, 2]);
  let page = await device.open();
  const { question } = page.view();
  await act(page, time);
  assert.equal(page.view().stage, 'result');
  page.kill();
  page = await device.open();
  assert.notEqual(page.view().question.id, question.id);
  assert.equal(page.view().stage, 'answer');
  // 第一次选错、还没再选：接着再选
  await act(page, time, { right: () => false });
  const again = page.view();
  assert.equal(again.stage, 'again');
  page.kill();
  page = await device.open();
  assert.deepEqual([page.view().stage, page.view().question.id, page.view().eliminated], ['again', again.question.id, again.eliminated]);
});

test('巩固期的词昨天答错了：剩下的作废，按新会话重新来；同一轮别的词照旧', async () => {
  const { time, server, device } = setup([1, 2], { word: id => (id === 1 ? { phase: 'consolidation', remaining: KNOWN } : { remaining: REVIEW }) });
  let page = await device.open();
  await play(page, time, { limit: 3, right: q => q.wordId !== 1 });
  const old = Object.values(server.sessions).find(s => s.wordId === 1).sessionId;
  page.round.leave();
  await time.nextMorning();
  page = await device.open();
  const asked = await play(page, time);
  assert.ok(asked.every(id => wordAt(id) !== 1), `${asked}`);
  assert.deepEqual(wordsOf(page.view()), [2]);
  assert.equal(server.ends[old].completed, false);
  assert.equal(page.view().dueLeft, 1);
  void page.round.nextRound();
  await settle();
  await play(page, time);
  assert.deepEqual(wordsOf(page.view()), [1]);
  assert.equal(server.state(1).level, 0, '新会话全对，这次算通过');
  assert.equal(Object.values(server.sessions).filter(s => s.wordId === 1).length, 2);
});

test('换了设备做过的词：续做时去掉，不拿旧的盖掉新的', async () => {
  const { time, server, device } = setup([1, 2]);
  const phone = fakeDevice(load, { time, server });
  let page = await device.open();
  await play(page, time, { limit: 2 });
  page.round.leave();
  await time.nextMorning(3); // 释义题算复习过一次，两天后又到期
  const other = await phone.open({ words: [2] });
  assert.deepEqual(wordsOf({ words: [other.view().word] }), [2]);
  await play(other, time);
  other.round.leave();
  page = await device.open();
  const asked = await play(page, time);
  assert.ok(asked.length > 0 && asked.every(id => wordAt(id) !== 2), `${asked}`);
  assert.deepEqual(wordsOf(page.view()), [1]);
});

test('剩下的词都在别处做过了：不停在空的一轮上，直接开新的', async () => {
  const { time, server, device } = setup([1, 2]);
  const phone = fakeDevice(load, { time, server });
  let page = await device.open();
  page.round.leave();
  await play(await phone.open(), time);
  page = await device.open();
  assert.equal(page.view().phase, 'empty');
  assert.equal(device.storage.getItem('reviewRound'), null);
});

test('续做检查：没连上也先接着做，连上以后在后台补查；服务器一直出错就不查了，接着做', async () => {
  const { time, server, device } = setup([1, 2]);
  const phone = fakeDevice(load, { time, server });
  let page = await device.open();
  const { wordId } = page.view().word;
  page.kill();
  await play(await phone.open({ words: [wordId] }), time);
  server.online = false;
  page = await device.open();
  assert.equal(page.view().phase, 'question');
  assert.equal(page.view().word.wordId, wordId, '题都在本机');
  server.online = true;
  await time.pass(MINUTE);
  assert.notEqual(page.view().word.wordId, wordId, '那个词在别的设备上做过了');
  assert.deepEqual(page.view().note, { kind: 'elsewhere', words: 1 });
  page.kill();
  server.override = kind => (kind === 'GET' ? 500 : null);
  page = await device.open();
  assert.equal(page.view().phase, 'question');
  page.kill();
  server.override = kind => (kind === 'GET' ? 404 : null);
  page = await device.open();
  assert.equal(page.view().phase, 'question', '只回滚了后端，没有这个接口：手上的这一轮照样做完');
});

test('到期列表取不到给重试；混合复习关着、没有这个接口、一直出错、词都进不来时退回逐词做', async () => {
  const { server, device } = setup([1, 2]);
  server.override = kind => (kind === 'GET' ? 503 : null);
  let page = await device.open();
  assert.deepEqual(page.view(), { phase: 'failed', reason: 'server' });
  for (const status of [404, 500, 503]) {
    // 只有取题的接口出错：它的第二个参数是词号
    server.override = (kind, args) => (kind === 'GET' && Array.isArray(args[1]) && typeof args[1][0] === 'number' ? status : null);
    page = await device.open();
    assert.deepEqual(page.view(), { phase: 'one-by-one', words: [1, 2], reason: 'unavailable' }, `${status}`);
  }
  server.override = null;
  server.online = false;
  page = await device.open();
  assert.deepEqual(page.view(), { phase: 'failed', reason: 'offline' }, '断网不退回，给重试');
  server.online = true;
  server.enabled = false;
  page = await device.open();
  assert.deepEqual(page.view(), { phase: 'one-by-one', words: [1, 2], reason: 'off' });
  server.enabled = true;
  server.words[1].pending = server.words[2].pending = true;
  page = await device.open();
  assert.deepEqual(page.view(), { phase: 'one-by-one', words: [1, 2], reason: 'unavailable' });
});

test('第一次练习还没做完的词进不来：拿后面的补上，小结里说一声', async () => {
  const { time, server, device } = setup([1, 2, 3, 4, 5]);
  server.words[2].pending = true;
  const page = await device.open();
  await play(page, time);
  assert.deepEqual(wordsOf(page.view()), [1, 3, 4]);
  assert.deepEqual(page.view().oneByOne, [2]);
});

test('指定单词：只放那几个；超过一轮的留给下一轮，做完接到期列表', async () => {
  const { time, device } = setup([1, 2, 3, 4, 5, 6, 7]);
  const page = await device.open({ words: [6, 5, 4, 3, 2] });
  const rounds = [];
  for (let i = 0; i < 3; i += 1) {
    await play(page, time);
    rounds.push(wordsOf(page.view()));
    void page.round.nextRound();
    await settle();
  }
  assert.deepEqual(rounds, [[4, 5, 6], [2, 3], [1, 7]]);
});

test('指定的词今天已经复习过、还没到期：不又从头考一遍，接着做别的到期的', async () => {
  const { time, device } = setup([1, 2]);
  let page = await device.open({ words: [2] });
  await play(page, time);
  assert.deepEqual(wordsOf(page.view()), [2]);
  page.kill();
  page = await device.open({ words: [2] }); // 刷新
  await play(page, time);
  assert.deepEqual(wordsOf(page.view()), [1]);
  page.kill();
  page = await device.open({ words: [2] });
  assert.equal(page.view().phase, 'empty');
});

test('点了没做完的一轮里的一个词：只做它，其余的留着接着做，都用原来的会话', async () => {
  const { time, server, device } = setup([1, 2, 3]);
  let page = await device.open();
  await play(page, time, { limit: 4 });
  page.round.leave();
  page = await device.open({ words: [2] });
  const mine = await play(page, time);
  assert.ok(mine.length > 0 && mine.every(id => wordAt(id) === 2), `${mine}`);
  assert.deepEqual(wordsOf(page.view()), [2]);
  void page.round.nextRound();
  await settle();
  const rest = await play(page, time);
  assert.ok(rest.every(id => wordAt(id) !== 2));
  assert.deepEqual(wordsOf(page.view()), [1, 3]);
  assert.equal(Object.keys(server.sessions).length, 3);
});

test('不方便听：换成看词选意思，下一轮也不出听音题；放不出来的只换那一道', async () => {
  const { time, server, device } = setup([1, 3, 5, 7, 9, 11], { word: id => ({ remaining: REVIEW, noMeaning: id === 3 }) });
  const page = await device.open();
  while (page.view().question?.type !== 'listen') await act(page, time);
  const { key, question } = page.view();
  page.round.cannotAsk();
  assert.notEqual(page.view().key, key);
  assert.ok(page.view().question.type === 'meaning' || question.id === 'listen-3');
  page.round.cannotListen();
  const asked = [...await play(page, time)];
  void page.round.nextRound();
  await settle();
  asked.push(...await play(page, time));
  assert.ok(asked.every(id => !id.startsWith('listen')), `${asked}`);
  assert.ok(!server.quietAsked[0] && server.quietAsked.at(-1), '说过以后取的轮告诉后端');
  assert.ok(server.records.every(r => !r.questionId.startsWith('listen')));
  assert.equal(new Set(server.records.filter(r => r.questionId.startsWith('meaning')).map(r => r.questionId)).size, 5, '没有看词选意思的那个词就不考');
});

test('听音题第一次选错以后说不方便听：剩下的不做了，小结里这次错照样算', async () => {
  const { time, server, device } = setup([1, 3]);
  const page = await device.open();
  while (page.view().question?.type !== 'listen') await act(page, time);
  const { wordId } = page.view().word;
  await act(page, time, { right: () => false });
  assert.equal(page.view().stage, 'again');
  page.round.cannotListen();
  await play(page, time);
  const view = page.view();
  assert.equal(view.phase, 'summary');
  assert.equal(server.records.filter(r => r.questionId === `listen-${wordId}`).length, 1);
  assert.deepEqual(view.words.find(word => word.wordId === wordId).questions.map(({ question, first }) => [question.type, first]).at(-1), ['listen', false]);
  assert.deepEqual(view.words.map(w => [w.wordId, w.total, w.right, w.missed, w.fixed]).sort(),
    [1, 3].map(id => (id === wordId ? [id, 5, 4, 1, 0] : [id, 5, 5, 0, 0])), '交上去几道、错几道，小结就是几道');
});

test('连点不多走、不多交；旧的 key 不算到新的一步上', async () => {
  const { time, server, device } = setup([1, 2], { word: () => ({ remaining: REVIEW, wrong: 'definition' }) });
  const page = await device.open();
  const first = page.view();
  page.round.next(first.key);
  page.round.next(first.key);
  assert.equal(page.view().phase, 'material', '两个词都要看材料，连点只过一个');
  assert.deepEqual([first.look, page.view().look], [{ at: 1, total: 2 }, { at: 2, total: 2 }]);
  page.round.next();
  const { question } = page.view();
  const mark = page.round.check();
  assert.equal(page.round.answer({ answer: question.correctAnswer, mark }), 'right');
  assert.equal(page.round.answer({ answer: question.correctAnswer, mark }), 'ignored');
  assert.equal(page.round.answer({ answer: question.correctAnswer }), 'ignored');
  await settle();
  assert.equal(server.records.length, 1);
  while (page.view().question?.type !== 'fill_word') await act(page, time);
  assert.equal(page.round.answer({ answer: '错', correct: false, mark }), 'ignored', '换题以后才判完的旧作答不收');
  assert.equal(page.view().stage, 'answer');
});

test('用时：切到后台的不算；判不了、改用打字时等的那段不算；划掉再选重新计', async () => {
  const { time, server, device } = setup([1]);
  const page = await device.open();
  const { question } = page.view();
  await time.pass(4_000);
  const hide = () => { time.isHidden = true; page.handlers.onHide(); };
  const show = () => { time.isHidden = false; page.handlers.onShow(); };
  hide();
  await time.pass(60_000);
  show();
  const mark = page.round.check();
  await time.pass(8_000);
  page.round.uncheck(mark);
  await time.pass(1_000);
  const wrong = question.options.find(option => option !== question.correctAnswer);
  assert.equal(page.round.answer({ answer: wrong, hesitations: 2 }), 'again');
  await time.pass(2_000);
  page.round.answer({ answer: question.correctAnswer });
  await settle();
  assert.deepEqual(server.records.map(r => [r.responseTimeSeconds, r.hesitationCount, r.confidenceLevel, r.attemptCount, r.isRetry]),
    [[5, 2, 3, 1, false], [2, 0, 5, 2, true]]);
  page.round.leave();
  await settle();
  const [end] = Object.values(server.ends);
  assert.equal(end.activeTimeSeconds, 15, '后台那一分钟不算有效时长');
  assert.equal(end.durationSeconds, 75);
});

test('做完时断网：小结照样看，说没交上；连上以后自己补，再查出下次复习时间', async () => {
  const { time, server, device } = setup([1]);
  const page = await device.open();
  await play(page, time, { limit: 3 });
  server.online = false;
  await play(page, time);
  assert.equal(page.view().phase, 'summary');
  assert.equal(page.view().saving, 'waiting');
  assert.equal(page.round.hasUnsaved(), false, '已经存在本机，关掉不会丢');
  server.online = true;
  await time.pass(60_000);
  assert.deepEqual([page.view().saving, page.view().details], ['saved', 'ready']);
  assert.ok(page.view().words[0].nextReviewAt);
  assert.ok(Object.values(server.ends)[0].completed);
});

test('没交上的词不会又排进下一轮', async () => {
  const { time, server, device } = setup([1, 2, 3, 4, 5]);
  let page = await device.open();
  server.override = path => (path.endsWith('/record') ? { status: 500, body: null } : null);
  await play(page, time);
  page.round.leave();
  await time.nextMorning();
  page = await device.open();
  await time.pass(20_000);
  await play(page, time);
  assert.deepEqual(wordsOf(page.view()), [4, 5]);
  page.round.leave();
  // 一直交不上：过两天还是让他复习，不能永远藏着
  await time.nextMorning(3);
  page = await device.open();
  await time.pass(20_000);
  assert.equal(page.view().phase, 'question');
});

/** 题库更新：之前取的题里 stale 的那些判不了（同后端：200、recorded: false，记在会话上），之后取的轮次都是新题 */
const updateMaterial = (server, stale) => {
  const old = new Set();
  server.changed = body => {
    if (!server.updated && stale(body)) old.add(body.sessionId);
    return old.has(body.sessionId) && stale(body);
  };
};
const isPaper = body => /^(definition|collocation|fill_word)/.test(body.questionId);
const GOOD = () => ({ phase: 'consolidation', remaining: KNOWN });

test('断网答完、这期间题目更新了，一道都没存上：不当成存好了，小结说清楚，这个词马上放回来重做', async () => {
  const { time, server, device } = setup([1, 2], { word: GOOD });
  let page = await device.open();
  server.online = false;
  await play(page, time);
  assert.deepEqual([page.view().saving, page.view().note], ['waiting', null]);
  updateMaterial(server, body => isPaper(body) && wordAt(body.questionId) === 1);
  server.online = true;
  await time.pass(MINUTE);
  assert.equal(page.view().saving, 'saved', '不再一直重发');
  assert.equal(page.outbox.pending(), 0);
  assert.deepEqual(page.view().note, { kind: 'updated', words: 1 });
  assert.equal(page.view().dueLeft, 1);
  server.updated = true;
  void page.round.nextRound();
  await settle();
  assert.deepEqual(page.view().note, { kind: 'updated', words: 1 }, '刚做过的词又来了：说一声为什么');
  const asked = await play(page, time);
  assert.ok(asked.length >= 4 && asked.every(id => wordAt(id) === 1), `${asked}`);
  assert.deepEqual([page.view().note, page.view().dueLeft], [null, 0]);
  assert.equal(server.state(1).level, 1);
  void page.round.nextRound();
  await settle();
  assert.equal(page.view().phase, 'empty');
  page.round.leave();
  await time.nextMorning(20);
  page = await device.open();
  assert.equal(page.view().phase, 'question');
  assert.equal(page.view().note, null, '重做过了，下次到期不再说');
});

test('四道错一道、对的那道题目更新了没存上：照四对三算通过，不打回明天，也不说还要再来', async () => {
  const run = async changed => {
    const { time, server, device } = setup([1], { word: GOOD });
    const page = await device.open();
    if (changed) updateMaterial(server, body => body.questionId === 'fill_word-1-0');
    await play(page, time, { right: (q, view) => view.repeat || view.stage === 'again' || q.id !== 'definition-1-0' });
    const { due, level } = server.state(1);
    return { due: new Date(due).toDateString(), level, view: page.view(), page, time, device };
  };
  const full = await run(false);
  const changed = await run(true);
  assert.deepEqual([changed.due, changed.level], [full.due, full.level]);
  assert.ok(Date.parse(changed.due) > new Date(2026, 11, 27).getTime());
  assert.deepEqual([changed.view.saving, changed.view.note, changed.view.dueLeft], ['saved', null, 0]);
  // 过一阵自然到期再来：不再提题目更新的事
  changed.page.round.leave();
  await changed.time.nextMorning(20);
  assert.equal((await changed.device.open()).view().note, null);
});

test('一节里两道题目更新了没存上：这一节不算，不升不降，今天再来一次', async () => {
  for (const right of [() => true, q => q.type !== 'definition']) {
    const { time, server, device } = setup([1], { word: GOOD });
    const page = await device.open();
    updateMaterial(server, body => /^collocation-1/.test(body.questionId));
    await play(page, time, { right });
    assert.deepEqual([server.state(1).due, server.state(1).level], [0, 0]);
    assert.deepEqual([page.view().note, page.view().dueLeft], [{ kind: 'updated', words: 1 }, 1]);
    server.updated = true;
    void page.round.nextRound();
    await settle();
    await play(page, time);
    assert.deepEqual([server.state(1).level, page.view().note, page.view().dueLeft], [1, null, 0]);
  }
});

test('学习期搭配收到了、填字题目更新了没存上：两种次数都减，不说还要再来', async () => {
  const { time, server, device } = setup([1]);
  const page = await device.open();
  updateMaterial(server, body => body.questionId === 'fill_word-1-0');
  server.api.nextReviews = async () => { throw new Error('timeout'); }; // 下次时间查不到时看到期列表，不乱说
  await play(page, time);
  assert.deepEqual(server.state(1).remaining, KNOWN);
  assert.deepEqual([page.view().note, page.view().dueLeft], [null, 0]);
});

test('第一天有作答没存上、第二天才做完，服务器还排着要复习：小结照样说一声，今天再来一次', async () => {
  const { time, server, device } = setup([1], { word: GOOD });
  // 服务器没记下是哪道题（记的时候出错）：少一道，不算通过，也不算没通过
  server.override = (path, body) => (path.endsWith?.('/record') && body.questionId === server.lost
    ? { status: 200, body: { success: true, recorded: false, code: 'QUESTION_CHANGED' } } : null);
  let page = await device.open();
  server.lost = page.view().question.id;
  await play(page, time, { limit: 1 });
  page.round.leave();
  await time.nextMorning();
  page = await device.open();
  await play(page, time);
  assert.equal(page.view().phase, 'summary');
  assert.deepEqual([page.view().note, page.view().dueLeft], [{ kind: 'updated', words: 1 }, 1]);
  server.lost = null;
  void page.round.nextRound();
  await settle();
  assert.deepEqual(page.view().note, { kind: 'updated', words: 1 });
  await play(page, time);
  assert.deepEqual([page.view().note, page.view().dueLeft], [null, 0]);
});

test('关掉以后才补交、题目已经更新：下次打开复习时这个词还在，说一声为什么', async () => {
  const { time, server, device } = setup([1], { word: GOOD });
  let page = await device.open();
  server.online = false;
  await play(page, time);
  page.round.leave();
  await settle();
  updateMaterial(server, () => true);
  server.online = true;
  page = await device.open();
  assert.equal(page.view().phase, 'question');
  assert.deepEqual(page.view().note, { kind: 'updated', words: 1 });
});

test('新题没记上（不影响日程）、同一条重发答「已经存过」：都不用重做', async () => {
  const { time, server, device } = setup([1, 2], { word: GOOD });
  const page = await device.open();
  server.override = (path, body) => {
    if (!path.endsWith?.('/record')) return null;
    if (/^(listen|meaning)/.test(body.questionId)) return { status: 200, body: { success: true, recorded: false, reason: 'QUESTION_CHANGED' } };
    if (body.questionId !== 'definition-1-0' || server.repeated) return null;
    // 存上了、响应丢了
    server.repeated = true;
    return server.api.post(path, body).then(() => { throw new Error('timeout'); });
  };
  await play(page, time);
  await time.pass(MINUTE);
  assert.deepEqual([page.view().saving, page.view().note, page.view().dueLeft], ['saved', null, 0]);
});

for (const online of [true, false]) test(`服务器一直认不得作答、词一直到期：当天只放回来一次，不会一遍遍重做；每次都说清楚没存上（第二遍${online ? '联着网' : '断网做完再补交'}）`, async () => {
  const { time, server, device } = setup([1, 2]);
  server.override = path => (path.endsWith?.('/record') ? { status: 200, body: { success: true, recorded: false, code: 'QUESTION_CHANGED' } } : null);
  const page = await device.open();
  await play(page, time);
  assert.deepEqual([page.view().dueLeft, page.view().note], [2, { kind: 'updated', words: 2 }]);
  void page.round.nextRound();
  await settle();
  server.online = online;
  await play(page, time);
  server.online = true;
  await time.pass(MINUTE);
  assert.deepEqual([page.view().dueLeft, page.view().note], [0, { kind: 'updated', words: 2 }]);
  void page.round.nextRound();
  await settle();
  assert.equal(page.view().phase, 'empty');
});

test('没做完的有两轮：小结说清还剩几个，「接着复习」从最早的那轮起，两轮都做完才算完', async () => {
  const { time, server, device } = setup([1, 2, 3, 4]);
  let page = await device.open();
  // 每个词都练到了：服务器的到期列表上已经没有它们
  await play(page, time, { limit: 16 });
  page.round.leave();
  await settle();
  assert.deepEqual((await server.api.due()).words, []);
  page = await device.open({ words: [3] });
  page.round.leave();
  await settle();
  const { unfinishedOf } = load('src/lib/reviewRound/storage');
  const open = unfinishedOf(page.store, device.userId, time.now());
  assert.deepEqual(open.words.map(w => w.wordId), [1, 2, 4, 3], '先开的那轮在前');
  page = await device.open({ words: [3] });
  await play(page, time);
  assert.deepEqual(wordsOf(page.view()), [3]);
  assert.equal(page.view().dueLeft, 3, '另外三个没做完');
  void page.round.nextRound();
  await settle();
  await play(page, time);
  assert.deepEqual(wordsOf(page.view()), [1, 2, 4]);
  assert.equal(page.view().dueLeft, 0);
});

test('没做完的两轮并存，不指定词：先接最早的那轮，不重复取题', async () => {
  const { time, server, device } = setup([1, 2, 3]);
  let page = await device.open();
  await play(page, time, { limit: 1 });
  page.round.leave();
  page = await device.open({ words: [2] });
  await act(page, time);
  page.round.leave();
  await settle();
  page = await device.open();
  assert.notEqual(page.view().word.wordId, 2);
  await play(page, time);
  assert.deepEqual(wordsOf(page.view()), [1, 3]);
  assert.equal(page.view().dueLeft, 1);
  void page.round.nextRound();
  await settle();
  await play(page, time);
  assert.deepEqual(wordsOf(page.view()), [2]);
  assert.equal(server.log.filter(line => line.startsWith('round')).length, 1);
  assert.equal(Object.keys(server.sessions).length, 3);
});

test('地址里的词已经不用复习了、别的词有没做完的一轮：接着做那一轮，不把它的词又排进新的一轮', async () => {
  const { time, server, device } = setup([1, 2, 3]);
  let page = await device.open({ words: [3] });
  await play(page, time);
  page.round.leave();
  page = await device.open();
  await act(page, time);
  page.round.leave();
  await settle();
  page = await device.open({ words: [3] });
  await play(page, time);
  assert.deepEqual(wordsOf(page.view()), [1, 2]);
  assert.equal(server.log.filter(line => line.startsWith('round')).length, 2);
});

/** 切到后台，过 ms 再回来 */
const away = async (page, time, ms) => {
  time.isHidden = true;
  page.handlers.onHide();
  await time.pass(ms);
  time.isHidden = false;
  page.handlers.onShow();
  await settle();
};
/** 数续做检查问了几次 */
const countChecks = server => {
  const { superseded } = server.api;
  const asked = { count: 0 };
  server.api.superseded = (...args) => { asked.count += 1; return superseded(...args); };
  return asked;
};

test('离开超过 10 分钟回来：别处做过的词去掉。正在做别的词时不打断，做完这道再去掉', async () => {
  const { time, server, device } = setup([1, 2]);
  const phone = fakeDevice(load, { time, server });
  const page = await device.open();
  const checks = countChecks(server);
  await away(page, time, 9 * MINUTE);
  assert.equal(checks.count, 0, '短暂切走不查');
  const here = page.view();
  const other = [1, 2].find(id => id !== here.word.wordId);
  await play(await phone.open({ words: [other] }), time);
  await away(page, time, 11 * MINUTE);
  assert.equal(checks.count, 1);
  assert.equal(page.view(), here, '这道题原样留着：没打断正在写的字');
  const taken = page.round.answer({ answer: here.question.correctAnswer, correct: true });
  assert.equal(taken, 'right');
  page.round.next(page.view().key);
  assert.deepEqual(page.view().note, { kind: 'elsewhere', words: 1 });
  const asked = await play(page, time);
  assert.ok(asked.length > 0 && asked.every(id => wordAt(id) !== other), `${asked}`);
  assert.deepEqual(wordsOf(page.view()), [here.word.wordId]);
});

/** 手机取了一轮（巩固期的词 1，还有词 2）停在词 1 的题上，切走一分钟，词 1 在网页上复习完了；回到手机，还没答 */
const twoDevices = async () => {
  const env = setup([1, 2], { word: id => (id === 1 ? GOOD() : { remaining: REVIEW }) });
  const { time, server, device } = env;
  const web = fakeDevice(load, { time, server });
  const page = await device.open();
  while (page.view().word.wordId !== 1) await act(page, time);
  time.isHidden = true;
  page.handlers.onHide();
  await time.pass(MINUTE);
  await play(await web.open({ words: [1] }), time);
  const planned = server.state(1).due;
  assert.ok(planned > time.real + 5 * DAY);
  time.isHidden = false;
  page.handlers.onShow();
  await settle();
  assert.equal(page.view().word.wordId, 1, '(前提) 短暂切走不查');
  return { ...env, page, planned };
};

test('手机切走几分钟，同一个词在网页上复习完了，回来才答第一题、答错：作答照记，刚排好的日程不变，剩下的不用做', async () => {
  const { time, server, page, planned } = await twoDevices();
  await act(page, time, { right: () => false });
  assert.equal(server.records.filter(r => r.wordId === 1 && !r.ok).length, 1);
  assert.equal(server.state(1).due, planned);
  assert.deepEqual(page.view().note, { kind: 'elsewhere', words: 1 });
  const asked = await play(page, time);
  assert.ok(asked.length > 0 && asked.every(id => wordAt(id) === 2), `${asked}`);
  assert.equal(page.view().dueLeft, 0);
});

test('旧的一轮交上了、响应丢了：重发时一样知道已经在别处复习完', async () => {
  const { time, server, page } = await twoDevices();
  server.override = (path, body) => {
    if (!path.endsWith?.('/record')) return null;
    server.override = null;
    return server.api.post(path, body).then(() => { throw new Error('timeout'); });
  };
  await act(page, time, { right: () => false });
  await time.pass(MINUTE);
  assert.equal(server.records.filter(r => r.wordId === 1 && !r.ok).length, 1);
  assert.deepEqual(page.view().note, { kind: 'elsewhere', words: 1 });
});

test('旧的一轮断网答错、过了夜再打开：说在别处做过了，不说「重新来」', async () => {
  const { time, server, device, page, planned } = await twoDevices();
  server.online = false;
  await act(page, time, { right: () => false });
  page.kill();
  await time.nextMorning();
  server.online = true;
  const again = await device.open();
  assert.equal(server.state(1).due, planned);
  assert.deepEqual(again.view().note, { kind: 'elsewhere', words: 1 });
  assert.notEqual(again.view().word?.wordId, 1);
});

test('到期列表取回来以后、取题以前，这个词在网页上复习完了：这一轮算旧的，答错不改日程', async () => {
  const { time, server, device } = setup([1], { word: GOOD });
  const web = fakeDevice(load, { time, server });
  const { round } = server.api;
  server.api.round = async (...args) => {
    server.api.round = round;
    await play(await web.open(), time);
    return round(...args);
  };
  const page = await device.open();
  while (page.view().phase === 'loading') await settle();
  assert.equal(page.view().word.wordId, 1, '(前提) 照旧的列表取到了题');
  const planned = server.state(1).due;
  await act(page, time, { right: () => false });
  assert.equal(server.state(1).due, planned);
  assert.deepEqual(page.view(), { phase: 'empty', nextReviewAt: '2026-12-28 20:00:00', note: { kind: 'elsewhere', words: 1 } });
});

test('断网时留在这一页接着做，连上以后马上查：这期间在别处做过的词去掉', async () => {
  const { time, server, device } = setup([1, 2]);
  const phone = fakeDevice(load, { time, server });
  const page = await device.open();
  const here = page.view();
  const other = [1, 2].find(id => id !== here.word.wordId);
  await play(await phone.open({ words: [other] }), time);
  const checks = countChecks(server);
  page.handlers.onOnline();
  await settle();
  assert.equal(checks.count, 1);
  assert.equal(page.view(), here, '正在做的不打断');
  page.round.answer({ answer: here.question.correctAnswer, correct: true });
  page.round.next(page.view().key);
  assert.deepEqual(page.view().note, { kind: 'elsewhere', words: 1 });
  const asked = await play(page, time);
  assert.ok(asked.length > 0 && asked.every(id => wordAt(id) !== other), `${asked}`);
  page.handlers.onOnline();
  await settle();
  assert.equal(checks.count, 1, '做完了不再查');
});

test('过了清早 4 点，昨晚在练习页复习过的词又算进来：小结上的数、下一轮都有它', async () => {
  const { time, device } = setup([1, 2]);
  const { studyDay } = load('src/lib/reviewRound/plan');
  const date = new Date(time.real);
  await time.pass(new Date(date.getFullYear(), date.getMonth(), date.getDate() + 1, 3, 58).getTime() - time.real);
  const night = studyDay(time.real);
  const page = await device.open({ exclude: () => (studyDay(time.real) === night ? [1] : []) });
  await play(page, time, { limit: 2 });
  await time.pass(5 * MINUTE);
  const asked = await play(page, time);
  assert.ok(asked.every(id => wordAt(id) === 2));
  assert.equal(page.view().dueLeft, 1);
  void page.round.nextRound();
  await settle();
  assert.equal(page.view().phase, 'question');
  assert.equal(page.view().word.wordId, 1);
});

test('取到期列表、查别处做过没有的时候正好过了清早 4 点：按新的一天算', async () => {
  const beforeFour = time => {
    const date = new Date(time.real);
    return time.pass(new Date(date.getFullYear(), date.getMonth(), date.getDate() + 1, 3, 59, 58).getTime() - time.real);
  };
  const slow = (server, time, name) => {
    const { [name]: ask } = server.api;
    // 服务器马上就算好了，路上走 4 秒
    server.api[name] = async (...args) => { const answer = await ask(...args); await time.delay(4000); return answer; };
    return () => { server.api[name] = ask; };
  };
  // 昨天复习过的词，4 点又到期
  const { time, server, device } = setup([1], { word: () => ({ phase: 'consolidation', remaining: KNOWN }) });
  let page = await device.open();
  await play(page, time, { right: () => false });
  page.round.leave();
  await beforeFour(time);
  let restore = slow(server, time, 'due');
  page = await device.open();
  await time.pass(10_000);
  restore();
  assert.notEqual(page.view().phase, 'empty', '不停在「没有要复习的」');
  assert.equal(page.view().word.wordId, 1);
  // 答错、没做完就关掉，第二天 4 点前后回来接着做
  await play(page, time, { limit: 2, right: () => false });
  page.round.leave();
  await beforeFour(time);
  restore = slow(server, time, 'superseded');
  page = await device.open();
  await time.pass(10_000);
  restore();
  assert.deepEqual(page.view().note, { kind: 'new-day', words: 1 });
});

test('正在做的就是在别处做过的词：马上换掉、说一声；都做过了就说都做完了', async () => {
  const { time, server, device } = setup([1, 2]);
  const phone = fakeDevice(load, { time, server });
  let page = await device.open();
  const { wordId } = page.view().word;
  await play(await phone.open({ words: [wordId] }), time);
  await away(page, time, 11 * MINUTE);
  assert.notEqual(page.view().word.wordId, wordId);
  assert.deepEqual(page.view().note, { kind: 'elsewhere', words: 1 });
  await play(await phone.open(), time);
  await away(page, time, 11 * MINUTE);
  assert.deepEqual(page.view(), { phase: 'empty', nextReviewAt: '2026-12-28 20:00:00', note: { kind: 'elsewhere', words: 1 } });
  // 从首页点「Continue your review」进来的也一样
  server.words[3] = { remaining: REVIEW };
  page = await device.open();
  assert.equal(page.view().phase, 'question');
  assert.equal(page.view().note, null);
  page.round.leave();
  await play(await phone.open(), time);
  page = await device.open();
  assert.deepEqual(page.view().note, { kind: 'elsewhere', words: 1 });
  assert.equal(page.view().phase, 'empty');
});

test('页面放在后台过夜：巩固期昨天答错的词按新会话重新来，说一声；过了清早 4 点就算换了天', async () => {
  const { time, server, device } = setup([1], { word: () => ({ phase: 'consolidation', remaining: KNOWN }) });
  const page = await device.open();
  await play(page, time, { limit: 2, right: () => false }); // 选错两次，看完结果停在下一题
  const old = Object.values(server.sessions)[0].sessionId;
  const here = page.view();
  time.isHidden = true;
  page.handlers.onHide();
  await time.pass(1000);
  time.isHidden = false;
  page.handlers.onShow();
  await settle();
  assert.equal(page.view(), here, '刚切走一下：不查');
  // 停在 3:58，4:03 回来：没到 10 分钟，但换了天
  const date = new Date(time.real);
  await time.pass(new Date(date.getFullYear(), date.getMonth(), date.getDate() + 1, 3, 58).getTime() - time.real);
  await away(page, time, 5 * MINUTE);
  assert.deepEqual(page.view().note, { kind: 'new-day', words: 1 });
  await play(page, time);
  const sessions = Object.values(server.sessions).filter(s => s.sessionId !== old);
  assert.equal(sessions.length, 1);
  assert.equal(server.state(1).level, 0, '新会话全对，算通过');
});

test('过夜以后，4 道错 1 道的词已经算通过：剩下的新题、重考接着做完，不重新来', async () => {
  const { time, server, device } = setup([1], { word: () => ({ phase: 'consolidation', remaining: KNOWN }) });
  let page = await device.open();
  const right = question => question.type !== 'fill_word';
  const asked = [];
  while (server.records.filter(r => /^(definition|collocation|fill_word)/.test(r.questionId)).length < 4) asked.push(...await play(page, time, { limit: 1, right }));
  page.round.leave();
  await settle();
  const planned = server.state(1).due;
  assert.ok(planned > time.real + 2 * DAY, '服务器按通过排的');
  await time.nextMorning();
  page = await device.open();
  assert.equal(page.view().phase, 'question');
  assert.equal(page.view().note, null);
  const rest = await play(page, time);
  assert.ok(rest.includes('fill_word-1-0*'), `${asked} ${rest}`);
  assert.equal(Object.keys(server.sessions).length, 1);
  assert.equal(server.state(1).due, planned);
});

for (const [name, broken] of [
  ['没连上，等的时候答了一题', async () => { throw new Error('Failed to fetch'); }],
  ['服务器出错', async () => { throw Object.assign(new Error('x'), { status: 500 }); }],
  ['回得慢，等的时候答了一题', null]
]) {
  test(`过夜以后要重新来的词当场就去掉，不等网：${name}`, async () => {
    const { time, server, device } = setup([1, 2], {
      word: id => (id === 1 ? { phase: 'consolidation', remaining: KNOWN } : { remaining: REVIEW })
    });
    const page = await device.open();
    const right = question => wordAt(question.id) !== 1;
    await play(page, time, { limit: 3, right });
    for (let i = 0; i < 10 && (page.view().word.wordId !== 1 || page.view().stage === 'result'); i += 1) await act(page, time, { right });
    const old = Object.values(server.sessions).find(item => item.wordId === 1).sessionId;
    const { superseded } = server.api;
    server.api.superseded = broken ?? (async (...args) => { await time.delay(4000); return superseded(...args); });
    time.isHidden = true;
    page.handlers.onHide();
    await time.nextMorning();
    const before = server.records.length;
    time.isHidden = false;
    page.handlers.onShow();
    await settle();
    assert.deepEqual(page.view().note, { kind: 'new-day', words: 1 });
    assert.equal(page.view().word.wordId, 2);
    await act(page, time, { spend: 2000 });
    server.api.superseded = superseded;
    await time.pass(5 * MINUTE);
    await play(page, time);
    void page.round.nextRound();
    await settle();
    await play(page, time);
    const today = server.records.slice(before).filter(record => record.wordId === 1);
    assert.ok(today.length > 0 && today.every(record => record.sessionId !== old), '今天的作答都在新会话里');
  });
}

/** 一直停在前台过夜：昨天前两题都答错，停在第三题。timers 为 false 时到点的定时器不跑（电脑睡着过、浏览器压着没跑） */
const overnight = async ({ timers }) => {
  const env = setup([1], { word: () => ({ phase: 'consolidation', remaining: KNOWN }) });
  const { time, server, device } = env;
  if (!timers) time.delay = () => new Promise(() => undefined);
  const page = await device.open();
  await play(page, time, { limit: 4, right: () => false }); // 两题各选错两次
  assert.equal(server.records.length, 4);
  await time.nextMorning();
  return { ...env, page, old: Object.values(server.sessions)[0].sessionId };
};
const restarted = async ({ time, server, device, page, old }) => {
  await play(page, time);
  assert.equal(page.view().phase, 'summary');
  const today = server.records.slice(4);
  assert.ok(today.length >= 4 && today.every(r => r.sessionId !== old), '今天的作答都在新会话里');
  assert.equal(Object.keys(server.sessions).length, 2);
  assert.equal(server.state(1).level, 0, '新会话全对，算通过');
  assert.equal(new Date(server.state(1).due).getDate(), 29, '隔三天再来，不是明天');
  assert.ok(device);
};

test('页面一直停在前台过夜：到点就把昨天答错的词去掉、说一声，不等点按', async () => {
  const env = await overnight({ timers: true });
  assert.deepEqual(env.page.view().note, { kind: 'new-day', words: 1 });
  await restarted(env);
});

test('页面一直停在前台过夜、到点的定时器没跑：交答案时先换掉，不记进昨天的会话', async () => {
  const env = await overnight({ timers: false });
  const { page, server } = env;
  const { question } = page.view();
  assert.equal(page.view().note, null, '(前提) 还停在昨天那道题');
  assert.equal(page.round.answer({ answer: question.correctAnswer, correct: true }), 'ignored');
  await settle();
  assert.equal(server.records.length, 4);
  assert.deepEqual(page.view().note, { kind: 'new-day', words: 1 });
  await restarted(env);
});

test('页面一直停在前台过夜、停在看结果或材料：往下走时换掉；别的词照旧接着做', async () => {
  for (const stop of ['result', 'other']) {
    const { time, server, device } = setup([1, 2], { word: id => (id === 1 ? { phase: 'consolidation', remaining: KNOWN } : { remaining: REVIEW }) });
    time.delay = () => new Promise(() => undefined);
    const page = await device.open();
    const right = question => wordAt(question.id) !== 1;
    while (!Object.values(server.records).some(r => r.wordId === 1 && r.attemptCount === 2)) await act(page, time, { right });
    assert.equal(page.view().stage, 'result');
    if (stop === 'other') await act(page, time);
    await time.nextMorning();
    const before = server.records.length;
    if (stop === 'other') {
      const { question } = page.view();
      assert.equal(wordAt(question.id), 2);
      assert.equal(page.round.answer({ answer: question.correctAnswer, correct: true }), 'right', '别的词的作答照收');
    }
    page.round.next(page.view().key);
    assert.deepEqual(page.view().note, { kind: 'new-day', words: 1 });
    const asked = await play(page, time);
    assert.ok(asked.every(id => wordAt(id) === 2), `${asked}`);
    assert.ok(server.records.slice(before).every(r => r.wordId === 2));
    assert.equal(page.view().dueLeft, 1);
  }
});

test('检查请求到得比作答还晚：刚在这里答的不当成别处做的', async () => {
  const { time, server, device } = setup([1, 2]);
  const page = await device.open();
  const { superseded } = server.api;
  server.api.superseded = async (...args) => { await time.delay(4000); return superseded(...args); };
  await away(page, time, 11 * MINUTE);
  const { wordId } = page.view().word;
  await act(page, time, { spend: 1000 });
  await time.pass(6000);
  await act(page, time);
  assert.equal(page.view().note, null);
  await play(page, time);
  assert.ok(wordsOf(page.view()).indexOf(wordId) >= 0 && page.view().words.length === 2);
});

test('材料页被换成另一个词的：key 跟着变，连点的第二下不会跳过它', async () => {
  const { time, server, device } = setup([1, 2], { word: () => ({ remaining: REVIEW, wrong: 'collocation' }) });
  const phone = fakeDevice(load, { time, server });
  const page = await device.open();
  const first = page.view();
  assert.equal(first.phase, 'material');
  await play(await phone.open({ words: [first.word.wordId] }), time);
  await away(page, time, 11 * MINUTE);
  assert.equal(page.view().phase, 'material');
  assert.notEqual(page.view().word.wordId, first.word.wordId);
  page.round.next(first.key);
  assert.equal(page.view().phase, 'material');
});

test('停在「没有要复习的」的旧标签页切回来：不抢别的标签页正在做的一轮', async () => {
  const { time, server, device } = setup([1]);
  const old = await device.open();
  await play(old, time);
  void old.round.nextRound();
  await settle();
  assert.equal(old.view().phase, 'empty');
  time.isHidden = true;
  old.handlers.onHide();
  time.isHidden = false;
  server.words[2] = { remaining: REVIEW };
  const busy = await device.open();
  await act(busy, time);
  await time.pass(11 * MINUTE);
  old.handlers.onShow();
  await settle();
  assert.equal(old.view().phase, 'empty');
  assert.notEqual(busy.view().phase, 'elsewhere');
});

test('带着「看刚才的小结」进来、其实没有小结：做完这轮点接着复习，不又回到同一个小结', async () => {
  const { time, device } = setup([1, 2, 3, 4, 5]);
  const page = await device.open({ showSummary: true });
  await play(page, time);
  assert.equal(page.view().phase, 'summary');
  void page.round.nextRound();
  await settle();
  assert.notEqual(page.view().phase, 'summary');
});

test('回来时网还没连上：过一会儿再查；查不出来也不影响接着做', async () => {
  const { time, server, device } = setup([1, 2]);
  const phone = fakeDevice(load, { time, server });
  const page = await device.open();
  const { wordId } = page.view().word;
  await play(await phone.open({ words: [wordId] }), time);
  const superseded = server.api.superseded;
  server.api.superseded = async () => { throw new Error('Failed to fetch'); };
  await away(page, time, 11 * MINUTE);
  assert.equal(page.view().word.wordId, wordId);
  server.api.superseded = superseded;
  await time.pass(MINUTE);
  assert.notEqual(page.view().word.wordId, wordId);
});

test('停在「没有要复习的」，隔天回来重新取一次', async () => {
  const { time, device } = setup([1]);
  const page = await device.open();
  await play(page, time);
  page.round.leave();
  const again = await device.open();
  assert.equal(again.view().phase, 'empty');
  await away(again, time, 2 * DAY);
  assert.equal(again.view().phase, 'question');
});

test('停在小结时别的标签页打开复习：小结不盖掉', async () => {
  const { time, device } = setup([1, 2]);
  const one = await device.open({ words: [1] });
  await play(one, time);
  const summary = one.view();
  assert.equal(summary.phase, 'summary');
  const two = await device.open();
  assert.equal(two.view().phase, 'question');
  assert.equal(one.view(), summary);
  void one.round.nextRound();
  await settle();
  assert.equal(two.view().phase, 'elsewhere', '小结上点「接着复习」再接过来');
  assert.equal(one.view().phase, 'question');
});

test('已经看到结果的听音题不换：cannotAsk 说一声换了没有', async () => {
  const { time, device } = setup([1, 3]);
  const page = await device.open();
  while (page.view().question?.type !== 'listen') await act(page, time);
  await act(page, time);
  assert.equal(page.view().stage, 'result');
  assert.equal(page.round.cannotAsk(), false);
  page.round.next(page.view().key);
  while (page.view().question?.type !== 'listen') await act(page, time);
  assert.equal(page.round.cannotAsk(), true);
});

test('从辨析页回来还看得到刚才的小结；平常再进来是新的一轮', async () => {
  const { time, server, device } = setup([1, 2]);
  server.api.contrast = async wordId => ({ wordId, pairId: 7, attempted: false });
  let page = await device.open();
  await play(page, time, { right: q => q.id !== 'definition-1-0' });
  const { words, contrasts } = page.view();
  assert.deepEqual(contrasts, [{ wordId: 1, pairId: 7, attempted: false }], '两个词是一对，只带出一次');
  page.round.leave();
  page = await device.open({ showSummary: true });
  assert.deepEqual(page.view().words, words);
  page.round.leave();
  page = await device.open();
  assert.equal(page.view().phase, 'empty');
  page.round.leave();
  page = await device.open({ showSummary: true });
  assert.equal(page.view().phase, 'empty', '没有小结可看就照常开始');
});

test('两个标签页：后打开的接手，先打开的停手；拿回来接着做，不丢进度', async () => {
  const { time, server, device } = setup([1, 2]);
  const one = await device.open();
  await play(one, time, { limit: 2 });
  const two = await device.open();
  assert.equal(one.view().phase, 'elsewhere');
  assert.equal(one.round.answer({ answer: 'x' }), 'ignored');
  await play(two, time, { limit: 3 });
  const { question } = two.view();
  void one.round.takeOver();
  await settle();
  assert.equal(two.view().phase, 'elsewhere');
  assert.equal(one.view().question.id, question.id);
  await play(one, time);
  assert.equal(one.view().phase, 'summary');
  two.round.leave();
  await settle();
  assert.equal(new Set(server.records.map(r => `${r.sessionId}${r.questionId}`)).size, server.records.length);
  assert.ok(Object.values(server.ends).every(end => end.completed), '停了手的标签页不改写做完的会话');
});

test('别的标签页接手的通知还没到：旧的那个自己也看得出来，不写进度', async () => {
  const { time, device } = setup([1, 2]);
  const one = await device.open();
  await act(one, time);
  one.unwatch();
  const two = await device.open();
  await play(two, time, { limit: 2 });
  const before = device.storage.all();
  one.round.leave();
  assert.deepEqual(device.storage.all(), before);
  assert.equal(two.view().phase, 'question');
});

test('论文题几天前就答完、今天只补了重考的：不算今天复习过，又到期照样排进来', async () => {
  const { time, device } = setup([1]);
  let page = await device.open();
  while (page.view().question.type !== 'listen') await act(page, time, { right: (q, view) => view.stage === 'again' || q.type !== 'definition' });
  page.round.leave();
  await time.nextMorning(3);
  page = await device.open();
  assert.deepEqual(await play(page, time), ['listen-1', 'definition-1-0*']);
  assert.equal(page.view().dueLeft, 1);
  void page.round.nextRound();
  await settle();
  assert.equal(page.view().phase, 'material');
});

test('访客注册后接着做：没做完的、没交上的都跟到新账号', async () => {
  const { time, server, device } = setup([1, 2]);
  let page = await device.open();
  await play(page, time, { limit: 2 });
  server.online = false;
  await play(page, time, { limit: 1 });
  page.round.leave();
  await settle();
  server.online = true;
  Object.values(server.sessions).forEach(s => { s.userId = 'user_9'; }); // 服务器把访客的会话并进了新账号
  const { LocalStore, renameStored, unfinishedOf } = load('src/lib/reviewRound/storage');
  const store = new LocalStore(() => device.storage);
  renameStored(store, 'guest_a', 'user_9');
  assert.equal(unfinishedOf(store, 'guest_a', time.now()), null);
  assert.ok(unfinishedOf(store, 'user_9', time.now()));
  device.userId = device.current = 'user_9';
  page = await device.open();
  await play(page, time);
  assert.equal(page.view().phase, 'summary');
  assert.equal(page.view().saving, 'saved');
  assert.equal(Object.keys(server.sessions).length, 2);
});

test('本机存储坏了、满了、整个不能用：都能照常做完', async () => {
  for (const spoil of [
    storage => Object.keys(storage.all()).filter(key => key.startsWith('reviewRound:')).forEach(key => storage.setItem(key, '{坏')),
    storage => Object.keys(storage.all()).forEach(key => storage.setItem(key, '')),
    storage => { storage.full = true; },
    storage => { storage.getItem = storage.setItem = storage.key = () => { throw new Error('SecurityError'); }; },
  ]) {
    const { time, device } = setup([1, 2]);
    let page = await device.open();
    await play(page, time, { limit: 1 });
    page.kill();
    spoil(device.storage);
    page = await device.open();
    await play(page, time);
    assert.equal(page.view().phase, 'summary', String(spoil));
  }
});

test('存不进浏览器又没交上：离开前要问', async () => {
  const { time, server, device } = setup([1]);
  device.storage.full = true;
  const page = await device.open();
  server.online = false;
  await act(page, time);
  assert.equal(page.round.hasUnsaved(), true);
  server.online = true;
  await time.pass(60_000);
  assert.equal(page.round.hasUnsaved(), false);
});

test('超过 30 天没碰的一轮不再接着做', async () => {
  const { time, server, device } = setup([1, 2]);
  let page = await device.open();
  await play(page, time, { limit: 1 });
  page.kill();
  await time.pass(31 * DAY);
  page = await device.open();
  assert.equal(page.view().phase, 'question');
  assert.equal(server.log.filter(line => line.startsWith('round')).length, 2);
});

test('随机走很多遍（断网、退出、隔天、答错、不方便听）：不卡住，后端认的第一次就是真正的第一次', async () => {
  for (let seed = 1; seed <= 20; seed += 1) {
    const random = seeded(seed);
    const { time, server, device } = setup([1, 2, 3, 4, 5, 6], {
      random, word: id => (id % 3 ? { remaining: REVIEW, wrong: id === 4 ? 'definition' : null } : { phase: 'consolidation', remaining: KNOWN }),
    });
    const truth = {};
    const right = (question, view) => {
      const ok = random() < 0.7;
      const session = JSON.parse(device.storage.getItem(Object.keys(device.storage.all()).find(key => key.startsWith('reviewRound:') && device.storage.getItem(key).includes(`"at":`) && device.storage.getItem(key).includes(question.id))))
        .words.find(word => word.wordId === question.wordId).sessionId;
      if (view.stage === 'answer' && !view.repeat) truth[`${session}/${question.id}`] ??= ok;
      return ok;
    };
    let page = await device.open();
    let summaries = 0;
    for (let i = 0; i < 400 && summaries < 4; i += 1) {
      const luck = random();
      server.online = random() < 0.85;
      if (luck < 0.04) { page.kill(); page = await device.open(); }
      else if (luck < 0.08) { page.round.leave(); await time.nextMorning(); page = await device.open(); }
      else if (luck < 0.1) page.round.cannotListen();
      const { phase } = page.view();
      if (phase === 'summary') { summaries += 1; void page.round.nextRound(); await settle(); }
      else if (phase === 'failed') { server.online = true; void page.round.start(); await settle(); }
      else if (phase === 'empty') { await time.nextMorning(); void page.round.start(); await settle(); }
      else if (phase === 'loading') await time.pass(10_000);
      else await act(page, time, { right });
    }
    assert.ok(summaries >= 3, `seed ${seed} 卡住了：${page.view().phase}`);
    server.online = true;
    page.round.leave();
    await time.pass(5 * 60_000);
    const got = firstAnswers(server);
    Object.keys(got).forEach(key => assert.equal(got[key], truth[key], `seed ${seed} ${key}`));
    assert.deepEqual(Object.keys(truth).filter(key => !(key in got)), [], `seed ${seed} 丢了作答`);
  }
});

test('行为事件：算在当时那个词的会话上，会话建好以后才发，断网的下次再发', async () => {
  const { time, server, device } = setup([1, 2]);
  const page = await device.open();
  const first = page.view().word.wordId;
  page.round.track('audio_play', 'option-0', { questionId: page.view().question.id });
  page.handlers.onHide();
  await settle();
  assert.equal(server.events.length, 0, '还没交过作答，会话还没建');
  await play(page, time, { limit: 1 });
  const second = page.view().word.wordId;
  assert.notEqual(second, first);
  page.round.track('button_click', 'cannot-listen-button');
  await play(page, time, { limit: 1 });
  server.online = false;
  page.handlers.onHide();
  await settle();
  assert.equal(server.events.length, 0);
  server.online = true;
  await play(page, time);
  assert.equal(page.view().phase, 'summary');
  await settle();
  const wordOf = event => server.sessions[event.sessionId].wordId;
  assert.deepEqual(server.events.map(event => [event.type, event.target, wordOf(event)]).sort(),
    [['audio_play', 'option-0', first], ['button_click', 'cannot-listen-button', second]].sort());
  assert.ok(server.events.every(event => event.pageUrl === '/review' && !Number.isNaN(Date.parse(event.timestamp))));
  page.round.track('button_click', 'home');
  page.round.leave();
  await settle();
  assert.equal(server.events.length, 2, '小结里没有哪个词，不记');
});
