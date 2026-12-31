// 混合复习接真后端走一遍：同样的作答，混着做和一个词一个词做，排出的日程、掌握度一样；换设备、断网补交也对。
// 要先用词库副本起一个后端（会写库，不要连线上的）：
//   WORDS_DB_PATH=<副本.db> python3 -c "import app_phase; app_phase.app.run(port=5031, threaded=True)"
//   REVIEW_ROUND_API=http://127.0.0.1:5031 node --test tests/unit/review_round_backend.test.js
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { loader } = require('./load_ts');
const { act, fakeDevice, fakeStorage, fakeTime, seeded, settle, DAY } = require('./review_round_env');

const BASE = process.env.REVIEW_ROUND_API;
const options = { skip: !BASE && '没有给 REVIEW_ROUND_API' };
process.env.NEXT_PUBLIC_API_BASE_URL = BASE ?? '';
const load = loader();
const GUEST_KEY = 'learningSystem.guestId';
const run = Date.now().toString(36);
const guest = name => `guest_${run}${name}`.padEnd(30, '0');

/** 以这个访客的身份请求：身份请求头是发请求那一刻同步读的 */
const as = userId => {
  const { reviewApi } = load('src/lib/reviewRound/api');
  const { authenticatedFetch } = load('src/lib/authClient');
  const mine = call => (...args) => {
    globalThis.window = { localStorage: { getItem: key => (key === GUEST_KEY ? userId : null) }, dispatchEvent: () => true };
    return call(...args);
  };
  const api = Object.fromEntries(Object.entries(reviewApi).map(([name, call]) => [name, mine(call)]));
  api.get = mine(async path => (await authenticatedFetch(path)).json());
  return api;
};

/** 同一道题同一天，两个人答得一样 */
const rightOn = day => question => {
  const text = `${question.id}/${day}`;
  let hash = 2166136261;
  for (let i = 0; i < text.length; i += 1) hash = Math.imul(hash ^ text.charCodeAt(i), 16777619);
  return ((hash >>> 0) % 1000) / 1000 < 0.85;
};

/** 旧的练习页：一个词一节会话，每题 3 秒，第一次答错的末尾重考。返回考了哪些题 */
const oneByOne = async (api, userId, wordId, time, right, level) => {
  // 和混合复习声明相同的题型，否则五、六级逐词复习只拿到旧搭配，题号和排期对不上。
  const { data } = await api.get(`/api/learning/word/${wordId}/exercises?limit=5&options=4&can=part,order,sentence,typed`);
  const sessionId = `${userId}_${wordId}_${time.now()}_x`;
  const post = async (path, body) => {
    const reply = await api.post(`/api/learning/${path}`, { userId, sessionId, ...body });
    assert.equal(reply.status, 200, JSON.stringify(reply));
  };
  await post('session/start', {
    wordId, sessionType: 'exercise', moduleType: 'exercise', initialLevel: level, startTime: new Date(time.now()).toISOString(), deviceType: 'web'
  });
  const answer = async (question, ok, tries) => {
    const startTime = new Date(time.now()).toISOString();
    time.real += 3000;
    const wrong = question.type === 'fill_word' ? '错' : question.options.find(option => option !== question.correctAnswer);
    await post('exercise/record', {
      questionId: question.id, questionType: question.type, questionContent: question.question, userAnswer: ok ? question.correctAnswer : wrong,
      correctAnswer: question.correctAnswer, isCorrect: ok, startTime, endTime: new Date(time.now()).toISOString(), responseTimeSeconds: 3,
      hesitationCount: 0, confidenceLevel: 5, attemptCount: tries, isFirstAttempt: tries === 1, attemptId: `${sessionId}${question.id}${tries}`.slice(-64),
      tzOffset: new Date(time.now()).getTimezoneOffset(), sentAt: new Date().toISOString(),
    });
  };
  const missed = [];
  for (const question of data.questions) {
    const ok = right(question);
    await answer(question, ok, 1);
    if (!ok) missed.push(question);
  }
  for (const question of missed) await answer(question, true, 2);
  await post('session/end', { endTime: new Date(time.now()).toISOString(), durationSeconds: 20, activeTimeSeconds: 20, completed: true });
  return data.questions.map(question => question.id).sort();
};

/** 做完一轮（等每条作答都交上再往下）。返回每个词考了哪些论文题 */
const playRound = async (page, time, right, limit = Infinity) => {
  const asked = {};
  for (let answered = 0; ['material', 'question'].includes(page.view().phase) && answered < limit;) {
    const view = page.view();
    if (view.phase === 'question' && view.stage === 'answer' && !view.repeat && !/^(listen|meaning)/.test(view.question.id)) {
      (asked[view.word.wordId] ??= []).push(view.question.id);
    }
    if (await act(page, time, { right: (question, now) => now.repeat || now.stage === 'again' || right(question) })) answered += 1;
    await page.outbox.flush();
  }
  return asked;
};
/** 等到这个画面 */
const until = async (page, phases) => {
  for (let i = 0; i < 400 && !phases.includes(page.view().phase); i += 1) await new Promise(resolve => setTimeout(resolve, 10));
  assert.ok(phases.includes(page.view().phase), JSON.stringify(page.view()));
};
const progress = async (api, userId) => {
  const { data } = await api.get(`/api/analytics/user/${userId}/progress`);
  // 总时长、最后学习时间本来就不同（两个人先后做的）
  return Object.fromEntries(data.map(({ totalStudyTime, lastStudied, learningEfficiency, ...row }) => [row.wordId, row]));
};

test('四个星期，每天到期的词：混着做和逐词做，考的题、日程、掌握度完全一样', options, async () => {
  const time = fakeTime();
  // 从 28 天前开始走。服务器按「答完到发出隔了多久」倒推作答时间，发出时间报真的，作答时间就落在那一天
  time.real = new Date(new Date().setHours(10, 0, 0, 0)).getTime() - 28 * DAY;
  const [mixedId, singleId] = [guest('mixed'), guest('single')];
  const [mixedApi, singleApi] = [as(mixedId), as(singleId)];
  const all = await singleApi.get('/words');
  const random = seeded(20261225);
  const words = Array.from({ length: 14 }, () => all[Math.floor(random() * all.length)].id).filter((id, i, list) => list.indexOf(id) === i);
  const dueNow = async (api, userId) => Object.values(await progress(api, userId))
    .filter(row => row.nextReview && Date.parse(`${row.nextReview.replace(' ', 'T')}Z`) <= time.real).map(row => row.wordId).sort((a, b) => a - b);
  mixedApi.due = async () => ({ words: await dueNow(mixedApi, mixedId), nextReviewAt: null });
  const { post } = mixedApi;
  mixedApi.post = (path, body, keepalive) => post(path, body.sentAt ? { ...body, sentAt: new Date().toISOString() } : body, keepalive);

  const device = fakeDevice(load, { time, server: { api: mixedApi }, userId: mixedId, random });
  let rounds = 0;
  let reviews = 0;
  for (let day = 0; day < 28; day += 1) {
    const morning = time.real;
    // 前四天每天学几个新词：第一次练习两边都用旧的练习页
    for (const wordId of words.slice(day * 4, day * 4 + 4)) {
      for (const [api, userId] of [[mixedApi, mixedId], [singleApi, singleId]]) {
        time.real = morning;
        await oneByOne(api, userId, wordId, time, rightOn(day), 'ABCDE'[wordId % 5]);
      }
    }
    time.real = morning + 3600_000;
    const due = await dueNow(mixedApi, mixedId);
    assert.deepEqual(due, await dueNow(singleApi, singleId), `第 ${day} 天到期的词`);
    const asked = {};
    for (let page = null; ;) {
      if (page) void page.round.nextRound();
      else page = await device.open();
      await until(page, ['question', 'material', 'empty']);
      if (page.view().phase === 'empty') {
        page.round.leave();
        break;
      }
      Object.assign(asked, await playRound(page, time, rightOn(day)));
      await until(page, ['summary']);
      rounds += 1;
    }
    time.real = morning + 3600_000;
    for (const wordId of due) {
      const single = await oneByOne(singleApi, singleId, wordId, time, rightOn(day));
      assert.deepEqual([...asked[wordId]].sort(), single, `第 ${day} 天词 ${wordId} 考的题`);
      reviews += 1;
    }
    assert.deepEqual(await progress(mixedApi, mixedId), await progress(singleApi, singleId), `第 ${day} 天的日程`);
    time.real = morning + DAY;
  }
  assert.ok(rounds > 15 && reviews > 50, `${rounds} 轮 ${reviews} 次`);
  console.log(`# ${rounds} 轮混合复习，${reviews} 次词的复习，逐日比对一致`);
});

test('续做、换设备、断网：真后端上也对', options, async () => {
  const time = fakeTime();
  time.real = Date.now() - 20 * DAY;
  const userId = guest('resume');
  const api = as(userId);
  const all = await api.get('/words');
  const words = [11, 222, 333].map(i => all[i].id);
  for (const wordId of words) await oneByOne(api, userId, wordId, time, () => true, 'B');
  time.real = Date.now();
  let online = true;
  const flaky = { ...api, post: (...args) => (online ? api.post(...args) : Promise.reject(new Error('offline'))) };
  const web = fakeDevice(load, { time, server: { api: flaky }, userId });
  const phone = fakeDevice(load, { time, server: { api }, userId, storage: fakeStorage() });

  let page = await web.open();
  await until(page, ['question', 'material']);
  await playRound(page, time, () => false, 3);
  online = false;
  await act(page, time);
  await act(page, time);
  assert.ok(page.outbox.pending() > 0);
  page.kill();
  online = true;

  // 手机上单独复习了其中一个词
  time.real = Date.now();
  const other = await phone.open({ words: [words[2]] });
  await until(other, ['question', 'material']);
  await playRound(other, time, () => true);
  await until(other, ['summary']);

  time.real = Date.now();
  page = await web.open();
  await until(page, ['question', 'material']);
  assert.equal(page.outbox.pending(), 0, '重开先补交');
  const asked = await playRound(page, time, () => true);
  assert.ok(!(words[2] in asked), '手机上做过的那个不再问');
  await until(page, ['summary']);
  for (let i = 0; i < 300 && page.view().details !== 'ready'; i += 1) {
    await new Promise(resolve => setTimeout(resolve, 10));
    await settle();
  }
  const view = page.view();
  assert.equal(view.saving, 'saved');
  assert.deepEqual(view.words.map(word => word.wordId).sort((a, b) => a - b), words.slice(0, 2).sort((a, b) => a - b));
  assert.ok(view.words.every(word => Date.parse(`${word.nextReviewAt.replace(' ', 'T')}Z`) > Date.now()), '都排到了以后');
  const dashboard = await api.get(`/api/analytics/user/${userId}/dashboard`);
  assert.ok(dashboard.success);
});

/** 两个词复习到巩固期、今天到期（作答时间最多往前推 31 天） */
const mastered = async (name, count = 1) => {
  const time = fakeTime();
  const userId = guest(name);
  const api = as(userId);
  const words = (await api.get('/words')).slice(40, 40 + count).map(({ id }) => id);
  for (const days of [30, 28.9, 26.8, 24.7, 21.6, 18.5, 15.4]) {
    for (const wordId of words) {
      time.real = Date.now() - days * DAY;
      await oneByOne(api, userId, wordId, time, () => true, 'E');
    }
    const { data } = await api.get(`/api/review/user/${userId}/round?words=${words.join()}`);
    if (data.every(({ phase }) => phase === 'consolidation')) break;
  }
  time.real = Date.now();
  const planned = async () => (await progress(api, userId))[words[0]].nextReview;
  return { time, userId, api, words, planned };
};
const settled = async page => {
  await page.outbox.flush();
  await until(page, ['summary', 'empty', 'question', 'material']);
};

test('旧的一轮在真后端上：别处复习完以后才答、答错，日程不变，剩下的去掉（假后端的规则和它一致）', options, async () => {
  const { time, userId, api, words, planned } = await mastered('stale', 2);
  const phone = fakeDevice(load, { time, server: { api }, userId });
  const web = fakeDevice(load, { time, server: { api }, userId, storage: fakeStorage() });
  const page = await phone.open();
  await until(page, ['question', 'material']);
  const other = await web.open({ words: [words[0]] });
  await until(other, ['question']);
  await playRound(other, time, () => true);
  await until(other, ['summary']);
  const before = await planned();
  assert.ok(Date.parse(before) > Date.now() + 2 * DAY);
  time.real = Date.now();
  while (page.view().word.wordId !== words[0]) await act(page, time);
  await act(page, time, { right: () => false });
  await settled(page);
  assert.equal(await planned(), before);
  for (let i = 0; i < 100 && page.view().word?.wordId === words[0]; i += 1) await new Promise(resolve => setTimeout(resolve, 10));
  assert.deepEqual(page.view().note, { kind: 'elsewhere', words: 1 });
});

test('题目更新过的在真后端上：四道错一道、对的填字判不了，照四对三排；一道都判不了的今天再来一次', options, async () => {
  const plans = [];
  for (const [name, stale] of [['keepall', () => false], ['lostone', body => body.questionType === 'fill_word'], ['lostall', () => true]]) {
    const { time, userId, api, words, planned } = await mastered(name);
    let first = null;
    const { post } = api;
    const changed = { ...api, post: (path, body) => {
      const old = path.endsWith('/record') && /^(definition|collocation|fill_word)$/.test(body.questionType) && (first ??= body.sessionId) === body.sessionId && stale(body);
      return post(path, old ? { ...body, correctAnswer: '旧' } : body);
    } };
    const page = await fakeDevice(load, { time, server: { api: changed }, userId }).open();
    await until(page, ['question', 'material']);
    await playRound(page, time, question => question.type !== 'definition');
    await until(page, ['summary']);
    for (let i = 0; i < 300 && page.view().details !== 'ready'; i += 1) await new Promise(resolve => setTimeout(resolve, 10));
    plans.push((await planned()).slice(0, 10));
    const { note, dueLeft } = page.view();
    assert.deepEqual([note, dueLeft], name === 'lostall' ? [{ kind: 'updated', words: 1 }, 1] : [null, 0], name);
    if (name !== 'lostall') continue;
    void page.round.nextRound();
    await until(page, ['question', 'material']);
    assert.equal(page.view().word.wordId, words[0]);
    await playRound(page, time, () => true);
    await until(page, ['summary']);
    assert.ok(Date.parse(await planned()) > Date.now() + 5 * DAY);
  }
  assert.equal(plans[1], plans[0]);
});
