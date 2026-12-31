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
const keysOf = (storage, userId) => Object.keys(storage.all()).filter(key => key.startsWith('reviewRound') && key.includes(userId));

/** 访客交上一题、断网又答一题，离开复习页 */
const withOneWaiting = async () => {
  const env = browser([1, 2]);
  const page = env.tab();
  const round = await page.review();
  await step(round);
  env.server.online = false;
  await step(round);
  round.leave();
  await settle();
  return Object.assign(env, { page });
};
const settledAs = async (env, promise, ms) => {
  let result = 'waiting';
  void promise.then(value => { result = value; });
  await env.pass(ms);
  return result;
};

test('注册之前先把访客没交的作答交完，服务器一起并进新账号；没做完的一轮改名跟过去', async () => {
  const env = await withOneWaiting();
  const { server, storage, page } = env;
  server.online = true;
  assert.equal(await settledAs(env, page.sendBeforeSignUp(GUEST), 100), true);
  assert.equal(server.records.length, 2);
  server.merge(GUEST, 'user_9');
  page.moveReviewData(GUEST, 'user_9');
  env.signIn('user_9');
  page.deliverReviewAnswers('user_9');
  await env.pass(1000);
  assert.equal(receivedBy(server, 'user_9').length, 2);
  assert.deepEqual(keysOf(storage, GUEST), []);
  assert.equal(page.unfinishedRound('user_9').words.length, 2);
});

test('没连上、交不完：等到时限就说不能注册；登录着注册的不等', async () => {
  const env = await withOneWaiting();
  const { page, server } = env;
  assert.equal(await settledAs(env, page.sendBeforeSignUp(GUEST), 100), false, '断网马上知道');
  const { post } = server.api;
  server.api.post = () => new Promise(() => undefined); // 一直没有回应
  let result = 'waiting';
  void env.tab().sendBeforeSignUp(GUEST).then(value => { result = value; });
  await env.pass(14_000);
  assert.equal(result, 'waiting');
  await env.pass(2000);
  assert.equal(result, false);
  server.api.post = post;
  env.signIn('user_9');
  assert.equal(await settledAs(env, env.tab().sendBeforeSignUp(GUEST), 100), true);
});

test('注册成功、响应却丢了，还是访客：已经归账号的会话收到 403，作答留着不当成拒收，也不挡下一次注册', async () => {
  const env = await withOneWaiting();
  const { server, storage, page } = env;
  server.online = true;
  Object.values(server.sessions).forEach(session => { session.userId = 'user_9'; });
  // 断网那题的会话也已经在账号名下
  const [key] = Object.keys(storage.all()).filter(name => name.startsWith('reviewRoundAnswer:'));
  const { start } = JSON.parse(storage.getItem(key));
  server.sessions[start.sessionId] ??= { ...start, userId: 'user_9' };
  await env.pass(5 * 60_000);
  assert.equal(server.records.length, 1);
  assert.ok(storage.getItem(key) && !storage.getItem(key).includes('refused'), '没标成拒收');
  assert.equal(await settledAs(env, page.sendBeforeSignUp(GUEST), 100), true);
  // 改到账号名下就交得上
  page.moveReviewData(GUEST, 'user_9');
  env.signIn('user_9');
  page.deliverReviewAnswers('user_9');
  await env.pass(1000);
  assert.equal(receivedBy(server, 'user_9').length, 2);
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

test('退出前正在读的时候别的标签页又写进来一条：问到它才许删，没问到就留着', async () => {
  const late = 'reviewRoundAnswer:user_9:00000009:late';
  const item = JSON.stringify({ attemptId: 'late', savedAt: START, start: { sessionId: 's', wordId: 99 }, record: { questionId: 'q' } });
  let asked = 0;
  let kept = 0;
  // 第几次读到那条没交上的作答时写进来，每个时机都试
  for (let moment = 1; moment <= 12; moment += 1) {
    const env = await twoTabs();
    const { storage, settings, round } = env;
    env.confirm = true;
    env.server.online = false;
    await answerNow(round);
    const { getItem } = storage;
    let reads = 0;
    storage.getItem = key => {
      if (key.startsWith('reviewRoundAnswer:') && (reads += 1) === moment) storage.setItem(late, item);
      return getItem(key);
    };
    const lost = await settledAs(env, settings.confirmReviewSent('user_9', 'sign-out'), 5000);
    storage.getItem = getItem;
    if (!storage.getItem(late)) storage.setItem(late, item);
    settings.forgetReviewData('user_9', lost);
    const told = env.asked[0].startsWith('Your answers for 2 words');
    assert.equal(storage.getItem(late) === null, told, `第 ${moment} 次`);
    if (told) asked += 1;
    else kept += 1;
    mock.timers.reset();
  }
  assert.ok(asked > 0 && kept > 0, `${asked} ${kept}`);
});
