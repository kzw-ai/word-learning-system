// 混合复习：作答队列（src/lib/reviewRound/outbox.ts）。用法：node --test tests/unit/review_round_outbox.test.js
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { loader } = require('./load_ts');
const { fakeServer, fakeStorage, fakeTime, seeded, settle, DAY } = require('./review_round_env');

const load = loader();
const { AnswerOutbox } = load('src/lib/reviewRound/outbox');
const { LocalStore } = load('src/lib/reviewRound/storage');

const setup = ({ userId = 'guest_a', time = fakeTime(), storage = fakeStorage(), server = fakeServer(time, {}) } = {}) => {
  const env = { time, storage, server, userId, current: userId };
  env.store = new LocalStore(() => storage);
  /** 新开一个页面：同一份本机存储，内存里的都没了 */
  env.reopen = (id = userId) => {
    env.outbox = new AnswerOutbox(id, {
      store: new LocalStore(() => storage), post: server.api.post, isCurrent: who => who === env.current, now: time.now, later: time.later,
    });
    return env.outbox;
  };
  env.reopen();
  let n = 0;
  env.add = (sessionId, questionId, isCorrect = true, tries = 1) => env.outbox.add(
    { sessionId, wordId: Number(sessionId.slice(1)), sessionType: 'exercise', moduleType: 'exercise', startTime: 't', deviceType: 'web' },
    { attemptId: `a${n += 1}`, questionId, questionType: 'definition', isCorrect, attemptCount: tries, endTime: new Date(time.now()).toISOString() });
  env.end = (sessionId, seconds, completed = false) => env.outbox.end(sessionId, { endTime: 't', durationSeconds: seconds, activeTimeSeconds: seconds, completed });
  return env;
};
const got = server => server.records.map(r => `${r.sessionId}/${r.questionId}${r.isCorrect ? '' : '-'}`);
/** 正常交一条要发的 */
const calls = server => server.log.map(line => line.split(' ').slice(0, 2).join(' '));

test('先建好会话再交作答；同一节只建一次；都交上以后才报时长', async () => {
  const env = setup();
  env.add('s1', 'q1');
  env.end('s1', 10);
  env.add('s2', 'q2');
  env.add('s1', 'q3');
  await env.outbox.flush();
  assert.deepEqual(calls(env.server), ['start s1', 'record q1', 'start s2', 'record q2', 'record q3', 'end s1']);
  assert.deepEqual(env.storage.all(), {}, '交完什么都不留');
  assert.equal(env.server.ends.s1.activeTimeSeconds, 10);
});

test('首答没交上，重考不能先到：停在那条，恢复后按顺序补', async () => {
  const env = setup();
  let drop = 1;
  env.server.override = (path, body) => {
    if (body.questionId === 'q1' && drop-- > 0) throw new Error('timeout');
    return null;
  };
  env.add('s1', 'q1', false);
  env.add('s2', 'q2');
  env.add('s1', 'q1', true, 2);
  await settle();
  assert.deepEqual(got(env.server), [], '第一条没交上，后面的都不许先走');
  assert.equal(env.outbox.pending(), 3);
  await env.time.pass(5_000);
  assert.deepEqual(got(env.server), ['s1/q1-', 's2/q2', 's1/q1']);
});

test('随机断网、随机重开页面、响应丢失：到服务器的先后始终就是作答的先后，不多不少', async () => {
  for (let seed = 1; seed <= 60; seed += 1) {
    const random = seeded(seed);
    const env = setup();
    env.server.override = (path, body) => {
      const luck = random();
      if (luck < 0.2) throw new Error('offline');
      if (luck < 0.3) return { status: 502, body: null };
      if (luck < 0.4 && path.endsWith('/record')) {
        // 存上了、响应却丢了
        const { override } = env.server;
        env.server.override = null;
        return env.server.api.post(path, body).then(() => {
          env.server.override = override;
          throw new Error('timeout');
        });
      }
      return null;
    };
    const asked = [];
    for (let i = 0; i < 25; i += 1) {
      const session = `s${1 + Math.floor(random() * 3)}`;
      const question = `q${Math.floor(random() * 8)}`;
      env.add(session, question, random() < 0.5);
      asked.push(`${session}/${question}`);
      if (random() < 0.15) env.reopen();
      await env.time.pass(random() * 20_000);
    }
    env.server.override = null;
    env.reopen();
    assert.equal(await env.outbox.flush(), 'done');
    assert.deepEqual(got(env.server).map(line => line.replace('-', '')), asked, `seed ${seed}`);
  }
});

test('重发沿用同一个 attemptId，每次换新的 sentAt', async () => {
  const env = setup();
  const sent = [];
  env.server.override = (path, body) => {
    if (!path.endsWith('/record')) return null;
    sent.push([body.attemptId, body.sentAt]);
    if (sent.length < 3) throw new Error('timeout');
    return null;
  };
  env.add('s1', 'q1');
  await env.time.pass(60_000);
  assert.equal(new Set(sent.map(([id]) => id)).size, 1);
  assert.equal(new Set(sent.map(([, at]) => at)).size, 3);
});

test('设备时钟往回调过：后答的照样排在后面', async () => {
  const env = setup();
  env.server.online = false;
  env.add('s1', 'q1', false);
  env.time.skew = -3 * DAY;
  env.add('s1', 'q1', true, 2);
  env.reopen();
  env.add('s1', 'q2');
  await settle();
  env.server.online = true;
  await env.outbox.flush();
  assert.deepEqual(got(env.server), ['s1/q1-', 's1/q1', 's1/q2']);
});

test('后端明确拒收的（400）：不堵后面的；同一道题后面的作答也不交，重考不会变成第一次', async () => {
  const env = setup();
  env.server.override = (path, body) => (body.questionId === 'bad' && body.attemptCount === 1
    ? { status: 400, body: { success: false, error: 'startTime must be an ISO date-time string' } } : null);
  env.add('s1', 'bad', false);
  env.add('s1', 'q2');
  await settle();
  env.reopen(); // 重开以后还记得
  env.add('s1', 'bad', true, 2);
  await settle();
  assert.deepEqual(got(env.server), ['s1/q2']);
  assert.equal(env.outbox.pending(), 0);
  env.end('s1', 5, true);
  await env.outbox.flush();
  assert.deepEqual(env.storage.all(), {}, '这一节结束以后记号也清掉');
});

test('答了 200 却说没记上（题改过）：不再发、不堵后面的；同一道题的重考也不交，不会变成第一次', async () => {
  const env = setup();
  let changed = true;
  env.server.override = (path, body) => (changed && body.questionId === 'old'
    ? { status: 200, body: { success: true, recorded: false, code: 'QUESTION_CHANGED' } } : null);
  env.add('s1', 'old', false);
  env.add('s1', 'q2');
  await settle();
  changed = false;
  env.add('s1', 'old', true, 2);
  await settle();
  assert.deepEqual(got(env.server), ['s1/q2']);
  assert.equal(env.outbox.pending(), 0);
  env.end('s1', 5, true);
  await env.outbox.flush();
  assert.deepEqual(Object.keys(env.storage.all()), ['reviewRoundDay:guest_a'], '只留下今天要重做的记号');
});

test('网关、防护页的 403、404、413 和 5xx 不当成拒收：留着再发', async () => {
  for (const reply of [{ status: 403, body: null }, { status: 404, body: { message: 'nginx' } }, { status: 413, body: null }, { status: 500, body: { success: false, error: 'x' } },
    { status: 429, body: { success: false, error: 'slow down' } }, { status: 200, body: null }, { status: 400, body: { success: false, error: 'x', code: 'WAF' } }]) {
    const env = setup();
    env.server.override = path => (path.endsWith('/record') ? reply : null);
    env.add('s1', 'q1');
    await settle();
    assert.equal(env.outbox.pending(), 1, JSON.stringify(reply));
    env.server.override = null;
    await env.outbox.flush();
    assert.deepEqual(got(env.server), ['s1/q1'], JSON.stringify(reply));
  }
});

test('以为建好了、服务器却没有这节会话：重建一次再交；还没有就不再堵着', async () => {
  const env = setup();
  env.add('s1', 'q1');
  await settle();
  delete env.server.sessions.s1;
  env.add('s1', 'q2');
  await settle();
  assert.deepEqual(got(env.server), ['s1/q1', 's1/q2']);
  env.server.override = (path, body) => (path.endsWith('/record') && body.sessionId === 's3'
    ? { status: 404, body: { success: false, code: 'SESSION_NOT_FOUND' } } : null);
  env.add('s3', 'q3');
  env.add('s1', 'q4');
  await settle();
  assert.deepEqual(got(env.server), ['s1/q1', 's1/q2', 's1/q4']);
  assert.equal(env.outbox.pending(), 0);
});

test('403：访客的真不归他，删掉；登录的人可能只是登录失效，先放着、不挡别的节', async () => {
  const forbidden = { status: 403, body: { success: false, code: 'PERMISSION_DENIED' } };
  for (const [userId, left] of [['guest_a', 0], ['user_9', 1]]) {
    const env = setup({ userId });
    env.server.override = (path, body) => (body.sessionId === 's1' ? forbidden : null);
    env.add('s1', 'q1');
    env.add('s2', 'q2');
    env.end('s1', 5);
    await settle();
    assert.deepEqual(got(env.server), ['s2/q2'], userId);
    assert.equal(env.server.log.includes('end s1'), left === 0, '作答还没交上，不先报时长');
    assert.equal(env.outbox.pending(), left, userId);
  }
});

test('访客正在注册时收到的 403 不当真：服务器已经并完号了，留着，不挡后来的', async () => {
  const env = setup();
  env.server.override = () => {
    env.current = null; // 交接开始了
    return { status: 403, body: { success: false, code: 'PERMISSION_DENIED' } };
  };
  env.outbox.end('s1', { endTime: 't', durationSeconds: 5, activeTimeSeconds: 5, completed: false });
  env.server.sessions.s1 = { sessionId: 's1', userId: 'guest_a', wordId: 1 };
  assert.equal(await env.outbox.flush(), 'stopped', '只有时长没报上的也留着');
  env.current = 'guest_a';
  env.add('s1', 'q1');
  await settle();
  assert.equal(env.outbox.pending(), 1);
  env.server.override = null;
  env.current = 'guest_a';
  assert.equal(await env.outbox.flush(), 'done');
  assert.deepEqual(got(env.server), ['s1/q1']);
  assert.equal(env.server.ends.s1.activeTimeSeconds, 5);
});

test('别的标签页换了号：一条都不发', async () => {
  const env = setup({ userId: 'user_9' });
  env.current = 'user_10';
  env.add('s1', 'q1');
  assert.equal(await env.outbox.flush(), 'stopped');
  env.end('s1', 3);
  env.outbox.flushOnExit();
  assert.deepEqual(env.server.log, []);
  env.current = 'user_9';
  await env.outbox.flush();
  assert.deepEqual(got(env.server), ['s1/q1']);
});

test('时长：报的是最后一次的累计值；没有这节会话的不再发；关页面时用 keepalive', async () => {
  const env = setup();
  env.add('s1', 'q1');
  await settle();
  env.end('s1', 10);
  env.end('s1', 25);
  env.outbox.flushOnExit();
  await settle();
  assert.equal(env.server.ends.s1.activeTimeSeconds, 25);
  assert.ok(env.server.log.includes('end s1 keepalive'));
  env.end('s9', 5); // 服务器没有这节
  assert.equal(await env.outbox.flush(), 'done');
  assert.deepEqual(env.storage.all(), {});
  // 还有作答没交上的那节，关页面时不抢先报
  env.server.online = false;
  env.add('s2', 'q2');
  env.end('s2', 7);
  await settle();
  env.server.online = true;
  env.server.log.length = 0;
  env.outbox.flushOnExit();
  await settle();
  assert.deepEqual(env.server.log, []);
});

test('快交完时又记下新的：同一趟接着交，不等下一次', async () => {
  const env = setup();
  let once = true;
  env.server.override = path => {
    if (path.endsWith('/end') && once) {
      once = false;
      env.add('s1', 'q2');
      env.end('s1', 20);
    }
    return null;
  };
  env.add('s1', 'q1');
  env.end('s1', 10);
  assert.equal(await env.outbox.flush(), 'done');
  assert.deepEqual(got(env.server), ['s1/q1', 's1/q2']);
  assert.equal(env.server.ends.s1.activeTimeSeconds, 20);
});

test('浏览器存不进去：这一页里照样按顺序交，知道关掉会丢', async () => {
  const env = setup();
  env.server.online = false;
  env.add('s1', 'q1', false);
  assert.ok(env.outbox.isSafe());
  env.storage.full = true;
  env.add('s1', 'q1', true, 2);
  assert.ok(!env.outbox.isSafe());
  env.server.online = true;
  await env.outbox.flush();
  assert.deepEqual(got(env.server), ['s1/q1-', 's1/q1']);
  assert.ok(env.outbox.isSafe());
  assert.deepEqual(env.storage.all(), {});
});

test('坏了的一条不挡后面的；30 天以上的整节清掉，不单扔早的', async () => {
  const env = setup();
  env.storage.setItem('reviewRoundAnswer:guest_a:00000001:x', '{坏');
  env.storage.setItem('reviewRoundAnswer:guest_a:00000002:y', '{"attemptId":"y"}');
  env.server.online = false;
  env.add('s1', 'q1', false);
  await env.time.pass(20 * DAY);
  env.add('s1', 'q1', true, 2);
  env.add('s2', 'q2');
  await env.time.pass(15 * DAY);
  env.server.online = true;
  await env.outbox.flush();
  assert.deepEqual(got(env.server), ['s1/q1-', 's1/q1', 's2/q2'], '第一条放了 35 天，同一节里有 15 天前的，一起留着');
  env.server.online = false;
  env.add('s3', 'q3');
  await env.time.pass(31 * DAY);
  env.server.online = true;
  await env.outbox.flush();
  assert.equal(env.server.records.length, 3);
  assert.deepEqual(env.storage.all(), {});
});

test('两个标签页同时补：先后不变，不重复', async () => {
  const env = setup();
  env.server.online = false;
  ['q1', 'q2', 'q3', 'q4'].forEach(q => env.add('s1', q));
  await settle();
  env.server.online = true;
  const one = env.outbox;
  const two = env.reopen();
  await Promise.all([one.flush(), two.flush()]);
  assert.deepEqual(got(env.server), ['s1/q1', 's1/q2', 's1/q3', 's1/q4']);
});
