// 访客编号不进网址和会话编号；没注册的人删掉自己的学习数据；许可页的内容和来源一致
const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { loader } = require('./load_ts');
const { fakeStorage, settle } = require('./review_round_env');

const ROOT = path.resolve(__dirname, '../..');
const GUEST = `guest_${'a1b2c3d4e5'.repeat(2)}`;
const OTHER = `guest_${'z9y8x7w6v5'.repeat(2)}`;

/** 假浏览器：本机存储、cookie 和 fetch。reply(请求) 给出响应，抛错就是断网 */
const browser = (t, { reply, stored = {} } = {}) => {
  const storage = fakeStorage();
  const session = fakeStorage();
  Object.entries(stored).forEach(([key, value]) => storage.setItem(key, value));
  const sent = [];
  const env = { storage, session, sent, cookies: [], reply: reply ?? (() => [200, { success: true }]) };
  const globals = {
    window: Object.assign(new EventTarget(), {
      localStorage: storage, sessionStorage: session, crypto: globalThis.crypto, location: { protocol: 'https:', pathname: '/' }
    }),
    localStorage: storage,
    sessionStorage: session,
    document: Object.defineProperties(new EventTarget(), {
      cookie: { get: () => '', set(value) { env.cookies.push(value); } },
      hidden: { value: false, writable: true },
      visibilityState: { get() { return this.hidden ? 'hidden' : 'visible'; } },
    }),
    fetch: async (url, init = {}) => {
      const request = { url, method: init.method ?? 'GET', keepalive: init.keepalive, cache: init.cache, headers: init.headers, body: init.body ? JSON.parse(init.body) : null };
      sent.push(request);
      const [status, body] = await env.reply(request);
      return new Response(JSON.stringify(body), { status });
    },
  };
  const before = Object.fromEntries(Object.keys(globals).map(name => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
  Object.entries(globals).forEach(([name, value]) => Object.defineProperty(globalThis, name, { value, configurable: true, writable: true }));
  t.after(() => Object.entries(before).forEach(([name, descriptor]) => {
    if (descriptor) Object.defineProperty(globalThis, name, descriptor);
    else delete globalThis[name];
  }));
  env.load = loader();
  return env;
};

test('访客编号不写进网址：换成 me，另用请求头说明是替谁发的；账号的照旧', () => {
  const { hideGuestId } = loader()('src/lib/selfPath');
  assert.deepEqual(hideGuestId(`/api/review/user/${GUEST}/round?words=1,2`), { path: '/api/review/user/me/round?words=1,2', headers: { 'X-User-Id': GUEST } });
  assert.deepEqual(hideGuestId(`/api/adaptive/recommendation/${GUEST}`), { path: '/api/adaptive/recommendation/me', headers: { 'X-User-Id': GUEST } });
  assert.deepEqual(hideGuestId(`/api/adaptive/recommendation/${GUEST}?context=next`).path, '/api/adaptive/recommendation/me?context=next');
  for (const same of ['/api/users/user_0123456789ab/learning-state', '/api/stats', '/word/12', '/api/users/guest_short/x']) {
    assert.deepEqual(hideGuestId(same), { path: same, headers: {} }, same);
  }
});

test('两种请求（fetchJson、authenticatedFetch）和混合复习的接口，网址里都没有访客编号', async t => {
  const env = browser(t, {
    stored: { 'learningSystem.guestId': GUEST },
    reply: ({ url }) => [200, { success: true, enabled: true, data: url.includes('status') ? { 3: { superseded: true } } : [], startedAt: 't' }],
  });
  const { fetchJson } = env.load('src/lib/apiClient');
  const { authenticatedFetch } = env.load('src/lib/authClient');
  const { reviewApi } = env.load('src/lib/reviewRound/api');
  await fetchJson(`/api/users/${GUEST}/learning-state`);
  await authenticatedFetch(`/api/analytics/user/${GUEST}/dashboard?tzOffset=0`);
  await reviewApi.due(GUEST);
  await reviewApi.round(GUEST, [1, 2], true, false);
  await reviewApi.nextReviews(GUEST);
  // 更新以前开始的一轮，会话编号里拼着访客编号：放在请求体里
  assert.deepEqual(await reviewApi.superseded(GUEST, [{ wordId: 3, sessionId: `${GUEST}_3_17_ab` }], '2026-01-01T00:00:00Z'), [3]);
  assert.equal(env.sent.length, 6);
  env.sent.forEach(({ url, headers }) => {
    assert.ok(!url.includes('guest_') && /\/me\//.test(url), url);
    assert.equal(headers['X-Guest-Id'], GUEST);
    assert.equal(headers['X-User-Id'], GUEST);
  });
  assert.ok(env.sent.every(({ cache }) => cache === 'no-store'), '网址都一样了，不能用浏览器替上一个访客留着的');
  assert.deepEqual(env.sent[5].body, { since: '2026-01-01T00:00:00Z', sessions: { 3: `${GUEST}_3_17_ab` } });
});

test('新建的会话，编号里没有访客编号', t => {
  const env = browser(t, { stored: { 'learningSystem.guestId': GUEST } });
  const { TimeTracker } = env.load('utils/timeTracker');
  const tracker = new TimeTracker({ userId: GUEST, wordId: 7, sessionType: 'learning', moduleType: 'word' });
  t.after(() => tracker.dispose());
  const { sessionId } = env.sent.find(r => r.url.endsWith('/session/start')).body;
  assert.match(sessionId, /^study_7_\d+_\w+$/);
  const source = fs.readFileSync(path.join(ROOT, 'src/lib/reviewRound/controller.ts'), 'utf8');
  assert.match(source, /sessionIdFor: wordId => `review_\$\{wordId\}_/);
});

for (const away of [false, true]) {
  test(`学习隐私：${away ? '切后台再回来' : '正常学完'}，只上报会话、时长和作答`, async t => {
    t.mock.timers.enable({ apis: ['Date', 'setInterval', 'setTimeout'], now: Date.UTC(2026, 11, 31) });
    const env = browser(t, { stored: { 'learningSystem.guestId': GUEST } });
    const { TimeTracker } = env.load('utils/timeTracker');
    const { activeNow } = env.load('src/lib/activeClock');
    t.mock.method(performance, 'now', () => Date.now());
    const tracker = new TimeTracker({ userId: GUEST, wordId: 7, sessionType: 'exercise', moduleType: 'exercise', initialLevel: 'C' });
    t.after(() => tracker.dispose());
    await settle();
    t.mock.timers.tick(100_000);
    document.dispatchEvent(new Event('mousedown'));
    const startTime = new Date();
    const foreground = activeNow();
    t.mock.timers.tick(3_000);
    if (away) {
      document.hidden = true;
      document.dispatchEvent(new Event('visibilitychange'));
      t.mock.timers.tick(120_000);
      document.dispatchEvent(new Event('mousemove'));
      document.hidden = false;
      document.dispatchEvent(new Event('visibilitychange'));
    }
    t.mock.timers.tick(4_000);
    assert.equal(await tracker.trackExercise({
      questionId: 'q1', questionType: 'definition', userAnswer: 'a', correctAnswer: 'a', isCorrect: true,
      startTime, endTime: new Date(), tzOffset: -480,
      responseTimeSeconds: (activeNow() - foreground) / 1000, hesitationCount: 2, confidenceLevel: 3,
    }), true);
    assert.equal(await tracker.endSession(), true);
    await settle();
    assert.equal(env.sent.some(r => r.url.endsWith('/events/batch')), false);
    assert.deepEqual(env.sent.map(r => r.url.split('/api/learning/')[1]), ['session/start', 'exercise/record', 'session/end']);
    const [start, answer, end] = env.sent.map(r => r.body);
    assert.equal(start.initialLevel, 'C');
    assert.equal(answer.sessionId, start.sessionId);
    assert.deepEqual([answer.responseTimeSeconds, answer.hesitationCount, answer.confidenceLevel], [7, 2, 3]);
    assert.equal(end.sessionId, start.sessionId);
    assert.equal(end.completed, true);
    assert.equal(end.durationSeconds, away ? 227 : 107);
    assert.equal(end.activeTimeSeconds, 97);
    assert.ok(!('eventCount' in end));
  });
}

test('每隔 30 秒重试建会话和补写档位，关页时用 keepalive 结束', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setInterval', 'setTimeout'], now: Date.UTC(2026, 11, 31) });
  const failed = new Set(['session/start', 'session/initial-level']);
  const env = browser(t, {
    stored: { 'learningSystem.guestId': GUEST },
    reply: ({ url }) => failed.delete(url.split('/api/learning/')[1]) ? [503, { success: false }] : [200, { success: true }],
  });
  const { TimeTracker } = env.load('utils/timeTracker');
  const tracker = new TimeTracker({ userId: GUEST, wordId: 7, moduleType: 'word', sessionType: 'learning' });
  t.after(() => tracker.dispose());
  await tracker.setInitialLevel('B', 7);
  assert.equal(env.sent.length, 1);
  t.mock.timers.tick(30_000);
  await settle();
  assert.equal(env.sent.length, 3);
  t.mock.timers.tick(30_000);
  await settle();
  assert.equal(env.sent.length, 4);
  window.dispatchEvent(new Event('pagehide'));
  await settle();
  assert.deepEqual(env.sent.map(r => r.url.split('/session/')[1]), ['start', 'start', 'initial-level', 'initial-level', 'end']);
  assert.ok(env.sent.every(r => r.body.sessionId === env.sent[0].body.sessionId));
  assert.equal(env.sent[3].body.initialLevel, 'B');
  assert.equal(env.sent[4].keepalive, true);
  assert.equal(env.sent[4].body.activeTimeSeconds, 60);
  assert.equal(env.sent[4].body.completed, false);
});

test('window.stop() 中断已离开页面的档位补写，补发档位且不重复结束已确认的会话', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setInterval', 'setTimeout'], now: Date.UTC(2026, 11, 31) });
  const env = browser(t, { stored: { 'learningSystem.guestId': GUEST } });
  const { TimeTracker } = env.load('utils/timeTracker');
  const { stopPendingLoad } = env.load('src/lib/stopPendingLoad');
  const tracker = new TimeTracker({ userId: GUEST, wordId: 7, moduleType: 'word', sessionType: 'learning' });
  t.after(() => tracker.dispose());
  let attempts = 0;
  env.reply = ({ url }) => {
    if (url.endsWith('/initial-level')) {
      attempts += 1;
      if (attempts === 1) return [503, { success: false }];
      if (attempts === 2) return new Promise(resolve => { window.stop = () => resolve([503, { success: false }]); });
    }
    return [200, { success: true }];
  };
  await tracker.setInitialLevel('D', 7);
  assert.equal(await tracker.endSession(true), true);
  tracker.dispose();
  assert.equal(attempts, 2);
  stopPendingLoad();
  await settle();
  assert.deepEqual(env.sent.map(r => r.url.split('/session/')[1]), ['start', 'initial-level', 'initial-level', 'end', 'initial-level']);
  assert.deepEqual(env.sent[4].body, env.sent[2].body);
});

const LOCAL = {
  'learningSystem.guestId': GUEST,
  [`learningSession:${GUEST}`]: '{"wordId":3}',
  [`learningStateUnsynced:${GUEST}:tab:1`]: '{}',
  [`reviewRound:${GUEST}:r1`]: '{}',
  [`reviewRoundDay:${GUEST}`]: '{}',
  [`reviewRoundAnswer:${GUEST}:00000001:a1`]: '{}',
  [`reviewRoundEnd:${GUEST}:s1`]: '{}',
  'learningSystem.chosenLevel': JSON.stringify({ userId: GUEST, level: 2, saved: true }),
  'review-first-skipped': '2026-12-30',
  // 设备上的设置和别人的都不动
  'learningSystem.autoPlay': '0',
  [`reviewRoundAnswer:${OTHER}:00000001:a1`]: '{}',
};

test('删掉访客的数据：服务器说删好了，才清本机、换新的访客编号', async t => {
  const env = browser(t, { stored: LOCAL });
  const { deleteGuestData } = env.load('src/lib/guestDeletion');
  const result = await deleteGuestData(GUEST);
  assert.equal(result.status, 'deleted');
  const [{ url, method, headers, body }] = env.sent;
  assert.deepEqual([url, method, body, headers['X-Guest-Id']], ['/api/guest/delete', 'POST', { confirm_user_id: GUEST }, GUEST]);
  const left = env.storage.all();
  assert.equal(left['learningSystem.guestId'], result.identity);
  assert.match(result.identity, /^guest_[A-Za-z0-9]{20}$/);
  assert.notEqual(result.identity, GUEST);
  assert.ok(!JSON.stringify(left).includes(GUEST), `本机没有原来的访客了：${JSON.stringify(left)}`);
  assert.ok(env.cookies.some(cookie => cookie.startsWith(`guest_id=${result.identity};`)), 'cookie 也换了');
  assert.deepEqual(JSON.parse(left['learningSystem.chosenLevel']), { userId: result.identity, level: 2, saved: false }, '等级留着，要替新的访客再存一次');
  assert.equal(left['learningSystem.autoPlay'], '0');
  assert.equal(left[`reviewRoundAnswer:${OTHER}:00000001:a1`], '{}');
  assert.equal(left['review-first-skipped'], undefined);
});

for (const [name, reply, status] of [
  ['断网', () => { throw new TypeError('Failed to fetch'); }, 'offline'],
  ['服务器忙', () => [503, { success: false, code: 'DELETE_FAILED' }], 'failed'],
  ['网关回了别的页面', () => [200, { ok: 1 }], 'failed'],
  ['另一个标签页已经换了访客', () => [409, { success: false, code: 'GUEST_MISMATCH' }], 'changed'],
]) {
  test(`没删成（${name}）：本机什么都不动，再点一次能删`, async t => {
    const env = browser(t, { stored: LOCAL, reply });
    const { deleteGuestData } = env.load('src/lib/guestDeletion');
    assert.deepEqual(await deleteGuestData(GUEST), { status });
    assert.deepEqual(env.storage.all(), LOCAL);
    env.reply = () => [200, { success: true }];
    assert.equal((await deleteGuestData(GUEST)).status, 'deleted');
  });
}

test('页面上的身份已经不是这个浏览器现在的身份：不发请求；等答复时别的标签页登录了：只删访客的，不动那个登录', async t => {
  const login = { session_token: 'tok', user_id: 'user_1', username: 'amy' };
  const env = browser(t, { stored: { ...LOCAL, ...login } });
  const { deleteGuestData } = env.load('src/lib/guestDeletion');
  assert.deepEqual(await deleteGuestData(GUEST), { status: 'changed' });
  assert.equal(env.sent.length, 0);
  Object.keys(login).forEach(key => env.storage.removeItem(key));
  env.reply = () => {
    Object.entries(login).forEach(([key, value]) => env.storage.setItem(key, value));
    return [200, { success: true }];
  };
  assert.deepEqual(await deleteGuestData(GUEST), { status: 'deleted', identity: 'user_1' });
  assert.equal(env.storage.getItem('session_token'), 'tok');
  assert.ok(!JSON.stringify(env.storage.all()).includes(GUEST));
});

test('许可页：内容和来源一致，笔画数据的许可原文一字不差', () => {
  execFileSync(process.execPath, [path.join(ROOT, 'scripts/build_licenses.js'), '--check'], { stdio: 'pipe' });
  const materials = JSON.parse(fs.readFileSync(path.join(ROOT, 'src/lib/licenses/materials.json'), 'utf8'));
  const original = fs.readFileSync(path.join(path.dirname(require.resolve('hanzi-writer-data/package.json')), 'ARPHICPL.TXT'), 'utf8');
  assert.equal(materials.find(({ name }) => name === 'Character stroke data').text, original);
  materials.forEach(({ name, license, about }) => assert.ok(license && about.length > 0, name));
});

test('隐私政策覆盖网站和 App，联系邮箱只有一处', () => {
  const load = loader();
  const { CONTACT_EMAIL } = load('src/lib/contact');
  const { PRIVACY_POLICY } = load('src/lib/privacyPolicy');
  const text = PRIVACY_POLICY.flatMap(({ title, paragraphs }) => [title, ...paragraphs]).join('\n');
  [CONTACT_EMAIL, 'Website:', 'App:', 'Guest ID:', 'Backups:', 'Without an account:', '/delete-account', 'United States', 'Cloudflare'].forEach(part =>
    assert.ok(text.includes(part), part));
  const elsewhere = ['pages', 'components', 'src'].flatMap(dir => fs.readdirSync(path.join(ROOT, dir), { recursive: true })
    .filter(name => /\.tsx?$/.test(name)).map(name => path.join(ROOT, dir, name)))
    .filter(file => fs.readFileSync(file, 'utf8').includes(CONTACT_EMAIL));
  assert.deepEqual(elsewhere.map(file => path.relative(ROOT, file)), [path.join('src', 'lib', 'contact.ts')]);
});

test('联系邮箱还是占位：正式构建报错并说明怎么改；测试构建要明说才放行；开发、启动不查', () => {
  const { isPlaceholder, requireRealContact } = require('../../scripts/check_contact');
  const contact = email => `export const CONTACT_EMAIL = '${email}';`;
  ['privacy@zici.example', 'a@example.com', 'a@b.test', 'someone', ''].forEach(email => {
    assert.ok(isPlaceholder(email), email);
    assert.throws(() => requireRealContact(contact(email), {}), /src\/lib\/contact\.ts/, email);
  });
  ['help@zici.app', 'my.name+zici@gmail.com', 'a@examples.com'].forEach(email => {
    assert.ok(!isPlaceholder(email), email);
    requireRealContact(contact(email), {});
  });
  assert.throws(() => requireRealContact('没有这一行', {}), /contact\.ts/);

  const env = process.env.PLACEHOLDER_CONTACT_OK;
  const config = require('../../next.config.js');
  const { CONTACT_EMAIL } = loader()('src/lib/contact');
  try {
    delete process.env.PLACEHOLDER_CONTACT_OK;
    ['phase-development-server', 'phase-production-server'].forEach(phase => assert.equal(typeof config(phase).rewrites, 'function'));
    if (isPlaceholder(CONTACT_EMAIL)) assert.throws(() => config('phase-production-build'), /占位/);
    process.env.PLACEHOLDER_CONTACT_OK = '1';
    assert.equal(typeof config('phase-production-build').rewrites, 'function');
  } finally {
    if (env === undefined) delete process.env.PLACEHOLDER_CONTACT_OK;
    else process.env.PLACEHOLDER_CONTACT_OK = env;
  }
});

test('说明页源码里的邮箱不是完整的一串（线上的 Cloudflare 会改写），读出来还是原样', () => {
  const load = loader();
  const { createElement } = require('react');
  const { renderToStaticMarkup } = require('react-dom/server');
  const { CONTACT_EMAIL } = load('src/lib/contact');
  const { PRIVACY_POLICY } = load('src/lib/privacyPolicy');
  const html = renderToStaticMarkup(createElement(load('components/app/Article').default, { sections: PRIVACY_POLICY }));
  assert.doesNotMatch(html, /[\w.+-]+@[\w-]+\.\w+/);
  assert.ok(html.replace(/<[^>]*>/g, '').includes(CONTACT_EMAIL));
});
