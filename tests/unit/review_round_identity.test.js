// 混合复习换身份（注册、退出登录）时，几个标签页共用一份存储，作答不丢（src/lib/reviewRound/index.ts 到请求这一层，
// 只有 fetch、localStorage、时钟是假的）。用法：node --test tests/unit/review_round_identity.test.js
const assert = require('node:assert/strict');
const { mock, test, afterEach } = require('node:test');
const { loader } = require('./load_ts');
const { fakeServer, fakeStorage, settle } = require('./review_round_env');

const GUEST = `guest_${'a'.repeat(20)}`;
const START = new Date(2026, 11, 25, 10).getTime();
const GOOD = () => ({ phase: 'consolidation', remaining: { definition: 0, collocation: 0, fill_word: 0 } });

/** 一个浏览器：几个标签页共用存储，身份看存储里的登录凭证。confirm 是弹框里点什么 */
const browser = ids => {
  mock.timers.enable({ apis: ['setTimeout', 'Date'], now: START });
  const storage = fakeStorage();
  const listeners = [];
  const server = fakeServer({ get real() { return Date.now(); } }, Object.fromEntries(ids.map(id => [id, GOOD()])));
  const env = { storage, server, asked: [], confirm: false };
  const identity = () => storage.getItem('user_id') ?? storage.getItem('learningSystem.guestId');
  storage.setItem('learningSystem.guestId', GUEST);
  // 标签页之间：一个改了，别的收到 storage 事件
  storage.watchers.push(key => setImmediate(() => listeners.forEach(({ type, run }) => {
    if (type === 'storage') run({ key, newValue: storage.getItem(key), storageArea: storage });
  })));
  globalThis.window = {
    localStorage: storage, location: { pathname: '/', search: '', hostname: 'localhost', protocol: 'http:' }, dispatchEvent: () => true,
    addEventListener: (type, run) => listeners.push({ type, run }), removeEventListener: () => undefined,
    confirm: text => { env.asked.push(text); return env.confirm; },
  };
  const response = (status, body) => ({ ok: status < 300, status, json: async () => body });
  globalThis.fetch = async (url, init) => {
    const { pathname, searchParams } = new URL(url, 'http://localhost');
    const user = identity();
    if (init?.method === 'POST') {
      const body = JSON.parse(init.body);
      const reply = await server.api.post(pathname, { ...body, userId: user });
      return response(reply.status, reply.body);
    }
    if (pathname.endsWith('/due')) {
      const { words, nextReviewAt } = await server.api.due(user);
      return response(200, { success: true, nextReviewAt, data: words.map(id => ({ word_id: id })) });
    }
    if (pathname.endsWith('/round')) {
      const asked = searchParams.get('words').split(',').map(Number);
      return response(200, { success: true, ...await server.api.round(user, asked, searchParams.get('extras') === '1') });
    }
    if (pathname.endsWith('/round/status')) {
      return response(200, { success: true, data: {} });
    }
    return response(404, null);
  };
  /** 新开一个标签页：自己的一份模块 */
  env.tab = () => {
    const page = loader()('src/lib/reviewRound/index');
    /** 进复习页 */
    const review = async () => {
      const round = page.createReviewRound({ userId: identity() });
      void round.start();
      await settle();
      return round;
    };
    return { ...page, review };
  };
  env.signIn = account => {
    storage.setItem('user_id', account);
    storage.setItem('session_token', `token-${account}`);
  };
  env.signOut = () => {
    storage.removeItem('user_id');
    storage.removeItem('session_token');
  };
  env.pass = async ms => {
    await settle();
    mock.timers.tick(ms);
    await settle();
  };
  return env;
};
/** 答对这一题、看完结果；材料就看完 */
const step = async round => {
  const view = round.getView();
  if (view.phase === 'question' && view.stage !== 'result') round.answer({ answer: view.question.correctAnswer, correct: true });
  await settle();
  round.next();
  await settle();
};
const attempts = server => server.records.map(record => record.attemptId);

afterEach(() => {
  mock.timers.reset();
  delete globalThis.window;
});

/** 某个身份名下收到的作答（会话归谁就算谁的） */
const receivedBy = (server, userId) => server.records.filter(record => server.sessions[record.sessionId].userId === userId);
/** 服务器把访客名下的都并进新账号 */
const mergeInto = (server, account) => Object.values(server.sessions).forEach(session => { session.userId = account; });
const keysOf = (storage, userId) => Object.keys(storage.all()).filter(key => key.startsWith('reviewRound') && key.includes(userId));

for (const [name, ids] of [['这个词的会话已经建过', [1]], ['这个词还没建过会话', [1, 2]]]) {
  test(`注册：服务器已经并完、页面还没收到响应，别的标签页、恢复联网都来补交——先不交，改名以后按新账号交（${name}）`, async () => {
    const env = browser(ids);
    const { server, storage } = env;
    const page = env.tab();
    const other = env.tab();
    const round = await page.review();
    await step(round);
    server.online = false;
    await step(round);
    round.leave();
    await settle();
    server.online = true;
    // 注册页：先停下补交，再发注册请求
    const release = await page.holdReviewAnswers(GUEST);
    mergeInto(server, 'user_9');
    other.deliverReviewAnswers(GUEST);
    page.deliverReviewAnswers(GUEST);
    await env.pass(5000);
    assert.equal(server.records.length, 1, '并号期间一条都不按访客交');
    // 收到响应：改名、登录
    page.moveReviewData(GUEST, 'user_9');
    env.signIn('user_9');
    release();
    page.deliverReviewAnswers('user_9');
    await env.pass(1000);
    assert.equal(receivedBy(server, 'user_9').length, 2);
    assert.deepEqual(keysOf(storage, GUEST), []);
    assert.equal(page.unfinishedRound('user_9').words.length, ids.length);
  });
}

test('别的标签页发注册之前就在路上的作答，并完号才被拒收：不当真，改名以后按新账号交', async () => {
  const env = browser([1]);
  const { server } = env;
  const page = env.tab();
  const round = await env.tab().review();
  await step(round);
  let arrive;
  const { post } = server.api;
  server.api.post = async (path, body) => {
    if (body.userId === GUEST && path.endsWith('/record')) await new Promise(resolve => { arrive = resolve; });
    return post(path, body);
  };
  await step(round);
  const release = await page.holdReviewAnswers(GUEST);
  mergeInto(server, 'user_9');
  arrive();
  await settle();
  page.moveReviewData(GUEST, 'user_9');
  env.signIn('user_9');
  release();
  page.deliverReviewAnswers('user_9');
  await env.pass(1000);
  assert.equal(receivedBy(server, 'user_9').length, 2);
});

test('注册请求发出之前：正在路上的那一条先等它有结果，不让它落在并号以后', async () => {
  const env = browser([1]);
  const { server } = env;
  const page = env.tab();
  const round = await page.review();
  let arrive;
  server.override = path => (path.endsWith?.('/session/start') ? new Promise(resolve => { arrive = resolve; }).then(() => server.passOn(path)) : null);
  const { post } = server.api;
  let body;
  server.passOn = async path => { server.override = null; return post(path, body); };
  server.api.post = (path, sent) => { body = sent; return post(path, sent); };
  void step(round);
  await settle();
  let held = null;
  const holding = page.holdReviewAnswers(GUEST).then(release => { held = release; });
  await settle();
  assert.equal(held, null, '建会话的请求还在路上');
  arrive();
  await holding;
  assert.equal(Object.keys(server.sessions).length, 1);
  assert.equal(server.records.length, 0, '停在下一条之前');
  mergeInto(server, 'user_9');
  page.moveReviewData(GUEST, 'user_9');
  env.signIn('user_9');
  held();
  page.deliverReviewAnswers('user_9');
  await env.pass(1000);
  assert.equal(receivedBy(server, 'user_9').length, 1);
});

test('没注册成：放开以后照旧按访客交，别的标签页记下的也交；注册到一半页面没了，过一分钟自己放开', async () => {
  const env = browser([1]);
  const { server } = env;
  const page = env.tab();
  const other = env.tab();
  const round = await other.review();
  const release = await page.holdReviewAnswers(GUEST);
  await step(round);
  await env.pass(10_000);
  assert.equal(server.records.length, 0);
  release();
  await settle();
  assert.equal(server.records.length, 1);
  await page.holdReviewAnswers(GUEST); // 之后页面被关掉，没人放开
  await step(round);
  assert.equal(server.records.length, 1);
  await env.pass(61_000);
  env.tab().deliverReviewAnswers(GUEST);
  await settle();
  assert.equal(server.records.length, 2);
});

/** 甲标签页正做着复习，已经答了一题交上了；乙标签页（设置页）准备退出 */
const twoTabs = async () => {
  const env = browser([1, 2]);
  env.signIn('user_9');
  const review = env.tab();
  const settings = env.tab();
  const round = await review.review();
  await step(round);
  assert.equal(env.server.records.length, 1);
  return Object.assign(env, { review, settings, round });
};
const answerNow = async round => {
  const view = round.getView();
  const outcome = view.phase === 'question' ? round.answer({ answer: view.question.correctAnswer, correct: true }) : view.phase;
  await settle();
  return outcome;
};

test('退出登录：从问完到清掉本机记录，别的标签页不再收新作答，停在「在别的标签页打开了」', async () => {
  const { server, storage, settings, round, asked, signOut } = await twoTabs();
  const lost = await settings.confirmReviewSent('user_9', 'sign-out');
  assert.deepEqual([lost, asked], [[], []], '都交上了：不问');
  assert.equal(await answerNow(round), 'ignored');
  assert.equal(round.getView().phase, 'elsewhere');
  signOut();
  settings.forgetReviewData('user_9', lost);
  assert.deepEqual(keysOf(storage, 'user_9'), []);
  assert.equal(server.records.length, 1);
});

test('退出没成、或者不退了：点「在这里继续」从同一题接着做', async () => {
  const { server, settings, round } = await twoTabs();
  const { question } = round.getView();
  await settings.confirmReviewSent('user_9', 'sign-out');
  await answerNow(round);
  void round.takeOver();
  await settle();
  assert.equal(round.getView().question.id, question.id);
  assert.equal(await answerNow(round), 'right');
  assert.equal(server.records.length, 2);
});

test('等退出的响应时，那边点了「在这里继续」又答了一题：没问过他，不清掉，下次登录这个账号再交', async () => {
  const env = await twoTabs();
  const { server, storage, settings, round } = env;
  server.online = false;
  round.takeOver();
  await env.pass(9000);
  // 这一题没交上，退出时问过、同意丢
  assert.equal(await answerNow(round), 'right');
  env.confirm = true;
  let lost;
  void settings.confirmReviewSent('user_9', 'sign-out').then(keys => { lost = keys; });
  await env.pass(4000);
  assert.equal(lost.length, 1);
  assert.match(env.asked[0], /^Your answers for 1 word haven’t been sent yet\. Sign out anyway\?/);
  void round.takeOver();
  await env.pass(9000);
  round.next();
  assert.equal(await answerNow(round), 'right');
  round.leave();
  await settle();
  env.signOut();
  settings.forgetReviewData('user_9', lost);
  const left = keysOf(storage, 'user_9');
  assert.ok(left.length === 1 && left[0].startsWith('reviewRoundAnswer:'), `只留没问过的那条：${left}`);
  server.online = true;
  await env.pass(60_000);
  assert.equal(server.records.length, 1, '退出以后不拿别人的凭证交');
  env.signIn('user_9');
  env.tab().deliverReviewAnswers('user_9');
  await env.pass(1000);
  assert.equal(receivedBy(server, 'user_9').length, 2);
});

test('不同意丢：不退。删账号：全清，不管交没交上', async () => {
  const env = await twoTabs();
  const { server, storage, settings, round } = env;
  server.online = false;
  await answerNow(round);
  let lost;
  void settings.confirmReviewSent('user_9', 'sign-out').then(keys => { lost = keys; });
  await env.pass(4000);
  assert.equal(lost, false);
  settings.forgetReviewData('user_9');
  assert.deepEqual(keysOf(storage, 'user_9'), []);
});
