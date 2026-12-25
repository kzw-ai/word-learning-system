// App 特有的：杀掉重开从本机接着做、切前后台、线上没有这个接口时退回逐词、换身份时的几条规矩。
// 从 index.ts 走到请求这一层（只有 fetch、AsyncStorage、AppState 是假的），流程本身的规则在 flow.test.js
/* global jest, test, expect, beforeEach, afterEach */
const mockDisk = { data: new Map(), full: false, broken: false };
jest.mock('@react-native-async-storage/async-storage', () => {
  const wrap = run => async (...args) => {
    if (mockDisk.broken) throw new Error('storage unavailable');
    return run(...args);
  };
  return {
    __esModule: true,
    default: {
      getAllKeys: wrap(() => [...mockDisk.data.keys()]),
      multiGet: wrap(keys => keys.map(key => [key, mockDisk.data.get(key) ?? null])),
      setItem: wrap((key, value) => {
        if (mockDisk.full) throw new Error('disk is full');
        mockDisk.data.set(key, value);
      }),
      removeItem: wrap(key => { mockDisk.data.delete(key); })
    }
  };
});

const mockListeners = new Set();
const mockAppState = {
  currentState: 'active',
  addEventListener: (type, listener) => {
    mockListeners.add(listener);
    return { remove: () => mockListeners.delete(listener) };
  }
};
jest.mock('react-native', () => ({ AppState: mockAppState, Platform: { OS: 'ios' } }));
const go = state => {
  mockAppState.currentState = state;
  [...mockListeners].forEach(listener => listener(state));
};

const mockAuth = { userId: 'guest_a', transitioning: false };
jest.mock('@/lib/authHeaders', () => ({
  getActiveAuthUserId: () => mockAuth.userId,
  isAuthTransitioning: () => mockAuth.transitioning,
  getAuthEpoch: () => 0,
  getAuthHeaders: async () => ({}),
  notifyIfUnauthorized: () => undefined
}));

let mockNet;
jest.mock('@/lib/fetchWithTimeout', () => ({ fetchWithTimeout: (url, init) => mockNet(url, init) }));

let mockIds = 0;
jest.mock('expo-secure-store', () => ({}));
// 它带进来界面样式那一串；这里只要打乱
jest.mock('@/lib/exercise/questions', () => ({ shuffled: items => [...items].reverse() }));
jest.mock('expo-crypto', () => ({ randomUUID: () => `id-${mockIds += 1}` }));

const { fakeServer, HOUR } = require('../__fixtures__/env');

const LEARNING = { remaining: { definition: 1, collocation: 1, fill_word: 1 } };
/** 每个词 4 道论文题、1 道新题 */
const PER_WORD = 5;
const words = n => Object.fromEntries(Array.from({ length: n }, (_, i) => [i + 1, { ...LEARNING, remaining: { ...LEARNING.remaining } }]));

const response = (status, body) => ({ ok: status < 300, status, json: async () => body });
/** 把请求转给假后端；missing 是线上那种还没有 /round 接口的旧后端 */
const serve = (server, { missing = false } = {}) => async (url, init) => {
  const { pathname, searchParams } = new URL(url);
  const list = name => searchParams.get(name).split(',');
  const user = pathname.split('/')[4];
  try {
    if (init?.method === 'POST') {
      const { status, body } = await server.api.post(pathname, JSON.parse(init.body));
      return response(status, body);
    }
    if (pathname.endsWith('/due')) {
      const { words: due, nextReviewAt } = await server.api.due(user);
      return response(200, { success: true, nextReviewAt, data: due.map(id => ({ word_id: id })) });
    }
    if (missing && /\/round/.test(pathname)) return response(404, null);
    if (pathname.endsWith('/round')) {
      return response(200, { success: true, ...await server.api.round(user, list('words').map(Number), searchParams.get('extras') === '1') });
    }
    if (pathname.endsWith('/round/status')) {
      const sessions = list('sessions').map(item => ({ wordId: Number(item.split(':')[0]), sessionId: item.split(':')[1] }));
      const gone = await server.api.superseded(user, sessions, searchParams.get('since'));
      return response(200, { success: true, data: Object.fromEntries(sessions.map(({ wordId }) => [wordId, { superseded: gone.includes(wordId) }])) });
    }
    return response(404, null);
  } catch (error) {
    if (error.status) return response(error.status, null);
    throw error;
  }
};

const rest = (ms = 0) => jest.advanceTimersByTimeAsync(ms);
/** 打开 App 进复习页：每次都是一套新的模块，内存里的都没了，只剩本机存着的 */
const openApp = async (options = {}) => {
  jest.resetModules();
  mockListeners.clear();
  mockAppState.currentState = 'active';
  const app = require('../index');
  const round = app.createReviewRound({ userId: mockAuth.userId, ...options });
  void round.start();
  await rest(100);
  return { ...app, round, view: () => round.getView() };
};
/** 答一题（默认答对）、看完结果，或者看完材料 */
const act = async ({ round, view }, right = true) => {
  const now = view();
  await rest(2000);
  if (now.phase === 'question' && now.stage !== 'result') {
    const { question, eliminated } = now;
    const answer = right ? question.correctAnswer
      : question.options.find(option => option !== question.correctAnswer && !eliminated.includes(option)) ?? '错';
    round.answer({ answer, correct: question.type === 'fill_word' ? right : undefined });
  } else {
    round.next(now.key);
  }
  await rest(50);
};
const answered = view => view.progress.states.filter(state => state === 'right' || state === 'wrong').length;

let server;
beforeEach(() => {
  jest.useFakeTimers({ now: new Date(2026, 11, 25, 10) });
  Object.assign(mockDisk, { data: new Map(), full: false, broken: false });
  Object.assign(mockAuth, { userId: 'guest_a', transitioning: false });
  server = fakeServer({ get real() { return Date.now(); } }, words(4));
  mockNet = serve(server);
});
afterEach(() => jest.useRealTimers());

test('做到一半被系统关掉：重开从同一题接着做，答过的不再问，作答一条不少', async () => {
  let app = await openApp();
  while (server.records.length < 3) await act(app);
  if (app.view().stage === 'result') await act(app);
  const before = app.view();
  expect(answered(before)).toBe(3);

  // 什么通知都没有，直接没了
  app = await openApp();
  const after = app.view();
  expect(after.phase).toBe('question');
  expect(after.question.id).toBe(before.question.id);
  expect(after.progress).toEqual(before.progress);
  expect(server.log.filter(line => line.startsWith('round')).length).toBe(1);

  while (app.view().phase !== 'summary') await act(app);
  await rest(5000);
  expect(app.view()).toMatchObject({ saving: 'saved' });
  expect(app.view().words.map(word => word.right)).toEqual([PER_WORD, PER_WORD, PER_WORD, PER_WORD]);
  expect(new Set(server.records.map(record => `${record.sessionId} ${record.questionId}`)).size).toBe(4 * PER_WORD);
  expect(Object.keys(server.sessions).length).toBe(4);
  expect([...mockDisk.data.keys()].filter(key => key.startsWith('reviewRoundAnswer'))).toEqual([]);
});

test('断网时作答、App 又被关掉：打开后不进复习页也会补交，先后不变', async () => {
  let app = await openApp();
  server.online = false;
  await act(app, false);
  await act(app, false); // 第二次也选错，看到结果
  await act(app); // 下一题
  await act(app);
  expect(server.records).toEqual([]);
  expect(app.reviewedInRounds('guest_a').length).toBeGreaterThan(0);

  jest.resetModules();
  mockListeners.clear();
  server.online = true;
  app = require('../index');
  app.deliverReviewAnswers('guest_a');
  await rest(100);
  const asked = server.records.map(record => [record.attemptCount, record.isCorrect]);
  expect(asked.slice(0, 2)).toEqual([[1, false], [2, false]]);
  expect(server.records.length).toBe(3);
  expect(app.unfinishedRound('guest_a').words.length).toBe(4);
});

test('线上还没有 /round（404）、服务器把它关了、它一直出错：都给出要逐词复习的词，不当成出错', async () => {
  mockNet = serve(server, { missing: true });
  expect((await openApp()).view()).toEqual({ phase: 'one-by-one', words: [1, 2, 3, 4], reason: 'unavailable' });
  mockNet = serve(server);
  server.enabled = false;
  expect((await openApp({ words: [3] })).view()).toEqual({ phase: 'one-by-one', words: [3], reason: 'off' });
  server.enabled = true;
  server.override = (method, args) => (method === 'GET' && args.length === 3 && Array.isArray(args[1]) ? 502 : null);
  expect((await openApp()).view()).toMatchObject({ phase: 'one-by-one', reason: 'unavailable' });
  // 退回以后没有留下没做完的一轮，首页不会写「Continue your review」
  expect(require('../index').unfinishedRound('guest_a')).toBeNull();
});

test('做到一半线上回滚成没有 /round 的版本：接着做，不卡住', async () => {
  const app = await openApp();
  await act(app);
  mockNet = serve(server, { missing: true });
  const again = await openApp();
  expect(again.view().phase).toBe('question');
  while (again.view().phase !== 'summary') await act(again);
  expect(again.view().words.length).toBe(4);
});

test('没网：给重试；连上以后重试就能做', async () => {
  server.online = false;
  const app = await openApp();
  await rest(10_000);
  expect(app.view()).toEqual({ phase: 'failed', reason: 'offline' });
  server.online = true;
  void app.round.start();
  await rest(100);
  expect(app.view().phase).toBe('question');
});

test('切后台：下拉通知中心只存不报，真进了后台才报时长；在后台的时间不算进学习', async () => {
  const app = await openApp();
  await act(app);
  await rest(3000);
  go('inactive');
  await rest(100);
  expect(server.ends).toEqual({});
  const saved = () => [...mockDisk.data].filter(([key]) => /^reviewRound:/.test(key)).map(([, value]) => JSON.parse(value))[0];
  const time = () => saved().words.reduce((sum, word) => sum + word.activeMs, 0);
  const active = time();
  expect(active).toBeGreaterThan(4000);
  go('background');
  await rest(100);
  const [end] = Object.values(server.ends);
  expect(end).toMatchObject({ completed: false, activeTimeSeconds: Math.round(active / 1000) });
  await rest(5 * 60_000);
  go('active');
  await act(app);
  expect(time() - active).toBeLessThan(10_000);
});

test('放到后台超过 10 分钟回来：别的设备上做过的词去掉；下拉一下通知中心回来不查', async () => {
  const app = await openApp();
  const others = app.view().word.wordId;
  const asks = [];
  const net = mockNet;
  mockNet = (url, init) => {
    if (url.includes('/round/status')) asks.push(url);
    return net(url, init);
  };
  go('inactive');
  await rest(2000);
  go('active');
  await rest(100);
  expect(asks.length).toBe(0);

  go('inactive');
  go('background');
  server.sessions.phone = { sessionId: 'phone', wordId: others, userId: 'guest_a' };
  await rest(11 * 60_000);
  await server.api.post('/api/learning/exercise/record', {
    sessionId: 'phone', userId: 'guest_a', attemptId: 'phone-1', questionId: `definition-${others}-0`, questionType: 'definition', isCorrect: true,
    endTime: new Date().toISOString(), sentAt: new Date().toISOString()
  });
  go('active');
  await rest(100);
  expect(asks.length).toBe(1);
  expect(app.view().note).toEqual({ kind: 'elsewhere', words: 1 });
  expect(app.view().word.wordId).not.toBe(others);
});

test('本机存储满了：照常做，离开前要问；又能写了，切到后台前把没存住的补上', async () => {
  const app = await openApp();
  server.online = false;
  mockDisk.full = true;
  await act(app);
  await rest(5000);
  expect(app.round.hasUnsaved()).toBe(true);
  mockDisk.full = false;
  go('inactive');
  await rest(100);
  expect(app.round.hasUnsaved()).toBe(false);
  const again = await openApp();
  await rest(20_000);
  server.online = true;
  again.deliverReviewAnswers('guest_a');
  await rest(100);
  expect(server.records.length).toBe(1);
});

test('退出登录前：先补交，说得出还有几个词没交上；退出、换号期间不拿别人的凭证交，登录回来接着补', async () => {
  mockAuth.userId = 'user_9';
  const app = await openApp();
  await act(app);
  let left = null;
  void app.reviewAnswersLeft('user_9').then(n => { left = n; });
  await rest(100);
  expect(left).toBe(0);

  server.online = false;
  await act(app);
  await act(app);
  await act(app);
  void app.reviewAnswersLeft('user_9').then(n => { left = n; });
  await rest(4100);
  expect(left).toBeGreaterThan(0);

  app.round.leave();
  mockAuth.userId = 'guest_b';
  server.online = true;
  const sent = server.records.length;
  app.deliverReviewAnswers('user_9');
  await rest(120_000);
  expect(server.records.length).toBe(sent);
  expect(app.unfinishedRound('guest_b')).toBeNull();
  expect(app.reviewedInRounds('guest_b')).toEqual([]);

  mockAuth.userId = 'user_9';
  mockAuth.transitioning = true;
  app.deliverReviewAnswers('user_9');
  await rest(100);
  expect(server.records.length).toBe(sent);
  mockAuth.transitioning = false;
  app.deliverReviewAnswers('user_9');
  await rest(100);
  expect(server.records.length).toBeGreaterThan(sent);
  expect(app.unfinishedRound('user_9').words.length).toBe(4);
});

test('访客注册：作答没交完不让注册；交接期间不再按访客交；注册后没做完的一轮跟到新账号', async () => {
  const app = await openApp();
  await act(app);
  await act(app);
  server.online = false;
  await act(app);
  app.round.leave();
  let release = 'waiting';
  void app.holdReviewAnswers('guest_a').then(result => { release = result; });
  await rest(16_000);
  expect(release).toBeNull();

  server.online = true;
  void app.holdReviewAnswers('guest_a').then(result => { release = result; });
  await rest(100);
  expect(typeof release).toBe('function');
  const sent = server.records.length;
  expect(app.reviewedInRounds('guest_a')).toEqual([]);

  // 服务器把记录并进新账号，本机跟着改名
  Object.values(server.sessions).forEach(session => { session.userId = 'user_9'; });
  await app.moveReviewData('guest_a', 'user_9');
  mockAuth.userId = 'user_9';
  release();
  expect(app.unfinishedRound('guest_a')).toBeNull();
  expect(app.unfinishedRound('user_9').words.length).toBe(4);
  const again = await openApp();
  expect(answered(again.view())).toBe(sent);
  await act(again);
  expect(server.records.length).toBe(sent + 1);
});

test('交接期间按访客记下的作答：注册没成就照旧按访客交', async () => {
  const app = await openApp();
  let release;
  void app.holdReviewAnswers('guest_a').then(result => { release = result; });
  await rest(100);
  await act(app);
  expect(server.records.length).toBe(0);
  release();
  app.deliverReviewAnswers('guest_a');
  await rest(100);
  expect(server.records.length).toBe(1);
});

test('删账号：这个人的都清掉，别人的、别的功能存的不动', async () => {
  mockDisk.data.set('answerOutbox:user_9:x', '{}');
  mockAuth.userId = 'user_9';
  const app = await openApp();
  await act(app);
  app.round.leave();
  await rest(100);
  mockDisk.data.set('reviewRoundDay:guest_a', JSON.stringify({ day: '2026-12-25', extras: true, done: [7] }));
  await app.forgetReviewData('user_9');
  await rest(100);
  expect([...mockDisk.data.keys()].sort()).toEqual(['answerOutbox:user_9:x', 'reviewRoundDay:guest_a']);
});

test('做不了混合复习（没有接口、关着）记十分钟，这期间直接逐词开始，不绕 /review；服务器出错的不记', async () => {
  const { roundsOff } = require('../index');
  server.override = (method, args) => (method === 'GET' && args.length === 3 && Array.isArray(args[1]) ? 502 : null);
  await openApp();
  expect(roundsOff()).toBe(false);
  server.override = null;
  for (const off of [() => { mockNet = serve(server, { missing: true }); }, () => { mockNet = serve(server); server.enabled = false; }]) {
    off();
    await openApp();
    expect(require('../index').roundsOff()).toBe(true);
    await rest(11 * 60_000);
    expect(require('../index').roundsOff()).toBe(false);
  }
  server.enabled = true;
  await openApp();
  expect(require('../index').roundsOff()).toBe(false);
});

test('本机读得出来以前不当成没有：读完了才通知，首页据此决定写不写「Continue your review」', async () => {
  const app = await openApp();
  await act(app);
  app.round.leave();
  await rest(100);
  jest.resetModules();
  const fresh = require('../index');
  expect(fresh.unfinishedRound('guest_a')).toBeNull();
  const told = jest.fn();
  fresh.subscribeReviewData(told);
  await rest(0);
  expect(told).toHaveBeenCalled();
  expect(fresh.unfinishedRound('guest_a').words.length).toBe(4);
});

test('过夜：放在后台到第二天早上再打开，没做完的一轮还在', async () => {
  const app = await openApp();
  while (server.records.length < 2) await act(app);
  go('inactive');
  go('background');
  await rest(24 * HOUR);
  const again = await openApp();
  expect(['question', 'material']).toContain(again.view().phase);
  expect(answered(again.view())).toBe(2);
});
