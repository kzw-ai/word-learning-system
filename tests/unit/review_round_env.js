// 混合复习单元测试用的假环境：时钟、浏览器存储、后端。后端照 app_phase.py 的 review_state 写了最要紧的几条规则：
// 每节每题只认先到的一次；学习期每种题型练满一次减一次、到期才算；巩固期一节对七成五才算通过，没通过排到明天；
// 判不了分的题（server.changed）当在、没答错；别处先复习完、通过了的旧轮次不算；访客并号以后才到的作答按答的时间分。
// 真后端对照：review_round_backend.test.js、tests/test_api.py
const HOUR = 3600_000;
const DAY = 24 * HOUR;
const INTERVALS = [1, 2, 2, 3, 3, 3];
const NEED = { definition: 1, collocation: 2, fill_word: 1 };

exports.HOUR = HOUR;
exports.DAY = DAY;

/** 固定种子的随机数，失败了能照样重现 */
exports.seeded = seed => () => {
  seed = (seed * 1664525 + 1013904223) % 4294967296;
  return seed / 4294967296;
};

/** 等在途的几层 promise 都走完 */
const settle = async () => {
  for (let i = 0; i < 25; i += 1) await new Promise(resolve => setImmediate(resolve));
};
exports.settle = settle;

/** 假时钟。从本机时间 2026-12-25 上午 10 点起；back 是设备时钟往回调了多少 */
exports.fakeTime = () => {
  const time = { real: new Date(2026, 11, 25, 10).getTime(), skew: 0, hidden: 0, isHidden: false, timers: [] };
  time.now = () => time.real + time.skew;
  time.later = (run, ms) => {
    const timer = { at: time.real + ms, run };
    time.timers.push(timer);
    return () => { time.timers = time.timers.filter(other => other !== timer); };
  };
  time.delay = ms => new Promise(resolve => time.later(resolve, ms));
  const move = to => {
    if (time.isHidden) time.hidden += Math.max(0, to - time.real);
    time.real = Math.max(time.real, to);
  };
  /** 往前走，到点的定时器依次跑。一下过去很久（一小时以上）当成设备睡着了：醒来时才一起跑 */
  time.pass = async ms => {
    await settle();
    const end = time.real + ms;
    if (ms > HOUR) move(end);
    for (;;) {
      const [next] = time.timers.filter(timer => timer.at <= end).sort((a, b) => a.at - b.at);
      if (!next) break;
      time.timers = time.timers.filter(timer => timer !== next);
      move(next.at);
      next.run();
      await settle();
    }
    move(end);
    await settle();
  };
  /** 睡到第二天上午 10 点 */
  time.nextMorning = (days = 1) => {
    const date = new Date(time.real);
    return time.pass(new Date(date.getFullYear(), date.getMonth(), date.getDate() + days, 10).getTime() - time.real);
  };
  return time;
};

/** 假 localStorage。full：写不进去，给函数就是哪些键写不进去；写操作通知同一浏览器里别的页面 */
exports.fakeStorage = () => {
  const data = new Map();
  const storage = {
    full: false,
    watchers: [],
    get length() { return data.size; },
    key: i => Array.from(data.keys())[i] ?? null,
    getItem: key => data.get(key) ?? null,
    setItem: (key, value) => {
      if (typeof storage.full === 'function' ? storage.full(key) : storage.full) throw new Error('QuotaExceededError');
      data.set(key, String(value));
      storage.watchers.slice().forEach(watch => watch(key));
    },
    removeItem: key => {
      if (data.delete(key)) storage.watchers.slice().forEach(watch => watch(key));
    },
    all: () => Object.fromEntries(data),
  };
  return storage;
};

/** 同后端 review_due_at：当地那天清早 4 点；零点到 4 点答的早 4 小时 */
const dueAt = (base, days) => {
  const date = new Date(base);
  if (date.getHours() < 4) return base + days * DAY - 4 * HOUR;
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + days, 4).getTime();
};

/** 一、二级的两种新题的内容：补部件缺「氵」，连词成句两种顺序都对 */
exports.PART = {
  char: '没', strokes: [0, 1, 2], box: [0, 0, 300, 900], answer: '氵', about: { role: 'meaning', meaning: 'water' }, note: '氵 means “water”.',
  options: ['讠', '氵', '亻', '口'].map(part => ({ part, char: '没', strokes: [0], box: [0, 0, 300, 900] })),
};
exports.ORDER = {
  tiles: ['我', '明天', '去', '学校。'], accept: [['明天', '我', '去', '学校。']], sentence: '我明天去学校。',
  pinyin: '我/wǒ 明天/míngtiān 去/qù 学校/xuéxiào 。', translation: 'I’m going to school tomorrow.', audio: 'a.mp3',
};

/**
 * words：{ 12: { phase, remaining: {definition, collocation, fill_word}, wrong, noMeaning, pending, beginner } }，一开始都到期。
 * beginner：一、二级的词，字形题先补部件，新题出哪种（'part'、'order'，还有别的词那几种）
 */
exports.fakeServer = (time, words) => {
  const server = {
    words, sessions: {}, records: [], ends: {}, events: [], log: [], online: true, enabled: true, override: null, changed: null, merges: [], extrasAsked: [], quietAsked: [],
  };
  const questionsOf = id => {
    const list = type => Array.from({ length: NEED[type] }, (_, i) => ({
      id: `${type}-${id}-${i}`, type, question: `${type} ${id}`,
      options: type === 'fill_word' ? [] : [`词${id}`, 'x', 'y', 'z'], correctAnswer: `词${id}`,
      ...(words[id].beginner ? { reading: '词/cí', ...(type === 'fill_word' ? { part: exports.PART } : {}) } : {}),
    }));
    const { remaining } = server.state(id);
    const learning = Object.values(remaining).some(n => n > 0);
    return Object.keys(NEED).filter(type => !learning || remaining[type] > 0).flatMap(list);
  };
  /** 一个词现在的状态，从作答推出来 */
  server.state = id => {
    const word = words[id];
    const remaining = { ...word.remaining };
    let due = 0;
    let lastWrong = word.wrong ?? null;
    let reviews = 0;
    let level = 0;
    let passedAt = null;
    let relearned = false;
    const oldRounds = new Set();
    const bySession = {};
    server.records.filter(r => r.wordId === Number(id) && r.questionType in NEED).forEach(r => {
      const answers = bySession[r.sessionId] ??= {};
      answers[r.questionId] ??= r;
    });
    Object.values(bySession).map(Object.values).sort((a, b) => a[0].at - b[0].at).forEach(answers => {
      const first = Math.min(...answers.map(r => r.at));
      const last = Math.max(...answers.map(r => r.at));
      const { sessionId } = answers[0];
      lastWrong = answers.find(r => !r.ok)?.questionType ?? null;
      const have = Object.fromEntries(Object.keys(NEED).map(type => [type, answers.filter(r => r.questionType === type).length]));
      let extra = 0;
      Object.entries(server.sessions[sessionId]?.unjudged ?? {}).forEach(([questionId, type]) => {
        if (!answers.some(r => r.questionId === questionId) && have[type] < NEED[type]) { have[type] += 1; extra += 1; }
      });
      if (Object.values(remaining).some(n => n > 0)) {
        let changed = false;
        Object.keys(NEED).forEach(type => {
          if (remaining[type] > 0 && first >= due && have[type] >= NEED[type]) {
            remaining[type] -= 1;
            changed = true;
          }
        });
        if (changed) {
          reviews += 1;
          due = dueAt(last, INTERVALS[Math.min(reviews, 5)]);
          passedAt = Object.values(remaining).some(n => n > 0) ? null : last;
        }
        return;
      }
      // 到了那天清早、或者满 20 小时，才算下一次
      const spaced = passedAt === null || first >= Math.min(passedAt + 20 * HOUR, dueAt(passedAt, level === 0 && relearned ? 3 : 1));
      const since = Date.parse(server.sessions[sessionId]?.roundStartedAt);
      if (!spaced && since <= passedAt && passedAt <= first + 2 * 60_000) {
        oldRounds.add(sessionId);
        return;
      }
      // 同后端 SESSION_PASS_ACCURACY：4 道错 1 道算通过，留在原档；全对才升
      if ((answers.filter(r => r.ok).length + extra) / (answers.length + extra) < 0.75) {
        level = -1;
        passedAt = null;
        due = dueAt(last, 1);
      } else if (first >= due && Object.keys(NEED).every(type => have[type] >= NEED[type])) {
        // 没通过之后的第一次通过：不管错没错一道，隔 3 天再来
        const relearning = level < 0;
        relearned = relearning;
        if (relearning || answers.every(r => r.ok)) level += 1;
        passedAt = last;
        due = dueAt(last, relearning ? 3 : 7 * (level + 1));
      }
    });
    return { remaining, due, reviews, level, lastWrong, oldRounds };
  };
  const reply = (status, body) => ({ status, body });
  /** 访客注册：服务器把他的会话并进账号，记下什么时候并的 */
  server.merge = (guest, account) => {
    Object.values(server.sessions).filter(s => s.userId === guest).forEach(s => { s.userId = account; });
    server.merges.push({ guest, account, at: time.real });
  };
  const merged = (guest, account) => server.merges.some(m => m.guest === guest && m.account === account);
  /** 这个访客那一刻答的归哪个账号（同后端 merged_owner） */
  const ownerAt = (guest, at) => server.merges.find(m => m.guest === guest && m.at >= at - 30_000)?.account;
  /** 换算成服务器时间 */
  const onServer = (moment, sentAt) => time.real - Math.max(0, Date.parse(sentAt) - Date.parse(moment));
  const forbidden = () => reply(403, { success: false, code: 'PERMISSION_DENIED' });
  const post = (path, body) => {
    if (path.endsWith('/session/start')) {
      const old = server.sessions[body.sessionId];
      if (old && old.userId !== body.userId && !merged(body.userId, old.userId)) return forbidden();
      server.sessions[body.sessionId] ??= { ...body, userId: ownerAt(body.userId, onServer(body.startTime, body.sentAt)) ?? body.userId };
      return reply(200, { success: true });
    }
    let session = server.sessions[body.sessionId];
    if (!session) return reply(404, { success: false, error: 'Session not found', ...(path.endsWith('/end') ? {} : { code: 'SESSION_NOT_FOUND' }) });
    if (path.endsWith('/events/batch')) {
      server.events.push(...body.events.map(event => ({ ...event, sessionId: body.sessionId })));
      return reply(200, { success: true });
    }
    if (session.userId !== body.userId && !merged(body.userId, session.userId)) return forbidden();
    if (path.endsWith('/session/end')) {
      server.ends[body.sessionId] = body;
      return reply(200, { success: true });
    }
    const at = onServer(body.endTime, body.sentAt);
    if (session.userId !== body.userId && ownerAt(body.userId, at) !== session.userId) {
      // 并号以后答的：记进访客自己接着的一节
      const sessionId = `${session.sessionId}:${body.userId.slice(-12)}`;
      session = server.sessions[sessionId] ??= { ...session, sessionId, userId: body.userId };
    }
    if (server.records.some(r => r.attemptId === body.attemptId)) return reply(200, { success: true, duplicate: true });
    if (server.changed?.(body)) {
      if (body.questionType in NEED) (session.unjudged ??= {})[body.questionId] = body.questionType;
      return reply(200, { success: true, recorded: false, ...(body.questionType in NEED ? { code: 'QUESTION_CHANGED' } : { reason: 'QUESTION_CHANGED' }) });
    }
    server.records.push({ ...body, sessionId: session.sessionId, wordId: session.wordId, ok: body.isCorrect, at });
    return reply(200, { success: true, ...(words[session.wordId] && server.state(session.wordId).oldRounds.has(session.sessionId) ? { superseded: true } : {}) });
  };
  const get = answer => async (...args) => {
    await null;
    if (!server.online) throw new Error('Failed to fetch');
    const forced = server.override?.('GET', args);
    if (forced) throw Object.assign(new Error('status'), { status: forced });
    return answer(...args);
  };
  server.api = {
    due: get(() => ({
      asOf: new Date(time.real).toISOString(),
      words: Object.keys(words).map(Number).filter(id => server.state(id).due <= time.real),
      nextReviewAt: '2026-12-28 20:00:00',
    })),
    round: get((userId, ids, extras, quiet) => {
      server.extrasAsked.push(extras);
      server.quietAsked.push(quiet);
      server.log.push(`round ${ids}`);
      return {
        enabled: server.enabled, version: 'v1', startedAt: new Date(time.real).toISOString(),
        data: server.enabled ? ids.filter(id => words[id] && !words[id].pending).map(id => ({
          wordId: id, word: `词${id}`, pinyin: 'cí', audio: `a${id}`, definition: 'word', phase: words[id].phase ?? 'learning',
          recommendedModule: server.state(id).lastWrong ? { definition: 'word', collocation: 'collocation', fill_word: 'sentence' }[server.state(id).lastWrong] : 'exercise',
          missedTypes: [], reviewsRemaining: 2, questions: questionsOf(id),
          extra: extras ? {
            preferred: words[id].beginner ?? (id % 2 ? 'listen' : 'meaning'),
            listen: { id: `listen-${id}`, type: 'listen', audio: `a${id}`, options: [`词${id}`, 'x', 'y', 'z'].map(text => ({ text, audio: `${text}.mp3`, ...(text === 'z' ? {} : { pinyin: `pīn ${text}` }) })), answer: `词${id}` },
            meaning: words[id].noMeaning ? null : { id: `meaning-${id}`, type: 'meaning', stem: `词${id}`, pinyin: null, options: ['word', 'b', 'c', 'd'].map(text => ({ text })), answer: 'word' },
            ...(words[id].beginner === 'part' ? { part: { id: `part-${id}`, type: 'part', stem: `词${id}`, options: exports.PART.options.map(({ part }) => ({ text: part })), answer: '氵', part: exports.PART } } : {}),
            ...(words[id].beginner === 'order' ? { order: { id: `order-${id}`, type: 'order', stem: exports.ORDER.translation, options: exports.ORDER.tiles.map(text => ({ text })), answer: exports.ORDER.tiles.join(' '), order: exports.ORDER } } : {}),
          } : null,
        })) : [],
      };
    }),
    superseded: get((userId, sessions, since) => sessions.filter(({ wordId, sessionId }) =>
      server.records.some(r => r.wordId === wordId && r.questionType in NEED && r.sessionId !== sessionId && r.at >= Date.parse(since))).map(s => s.wordId)),
    nextReviews: get(() => Object.fromEntries(Object.keys(words).map(id =>
      [id, new Date(server.state(id).due).toISOString().slice(0, 19).replace('T', ' ')]))),
    contrast: get(() => null),
    post: async (path, body, keepalive) => {
      await null;
      if (!server.online) throw new Error('Failed to fetch');
      const forced = server.override?.(path, body);
      server.log.push(`${path.split('/').pop()} ${body.questionId ?? body.sessionId}${keepalive ? ' keepalive' : ''}`);
      return forced ?? post(path, body);
    },
  };
  return server;
};

/**
 * 一台设备：打开、关掉复习页。kill() 是直接被系统关掉，什么通知都没有。
 * load 是 load_ts.js 的加载函数
 */
exports.fakeDevice = (load, { time, server, storage = exports.fakeStorage(), userId = 'guest_a', random = Math.random }) => {
  const { ReviewRoundController } = load('src/lib/reviewRound/controller');
  const { AnswerOutbox } = load('src/lib/reviewRound/outbox');
  const { LocalStore } = load('src/lib/reviewRound/storage');
  let ids = 0;
  // quiet：说过现在不方便听，这次打开网页期间练习页和复习共用（src/lib/exercise/quiet.ts）
  const device = { storage, userId, current: userId, round: null, quiet: false };
  const shuffle = items => {
    const out = [...items];
    for (let i = out.length - 1; i > 0; i -= 1) {
      const j = Math.floor(random() * (i + 1));
      [out[i], out[j]] = [out[j], out[i]];
    }
    return out;
  };
  device.open = async (options = {}) => {
    const page = { alive: true };
    // 页面被系统关掉以后，它排着的定时器、收到响应以后的动作都不再跑
    const alive = run => (...args) => (page.alive ? run(...args) : undefined);
    const store = new LocalStore(() => storage);
    page.store = store;
    page.outbox = new AnswerOutbox(device.userId, {
      store,
      post: async (...args) => {
        const result = await server.api.post(...args);
        if (!page.alive) await new Promise(() => undefined);
        return result;
      },
      isCurrent: id => id === device.current,
      now: time.now,
      later: (run, ms) => time.later(alive(run), ms),
    });
    page.round = new ReviewRoundController({ userId: device.userId, ...options }, {
      api: server.api, store, outbox: page.outbox, now: time.now, ticks: () => time.real, foreground: () => time.real - time.hidden,
      shuffle, newId: () => `id${random().toString(36).slice(2, 8)}${ids += 1}`, isVisible: () => !time.isHidden,
      watch: handlers => {
        page.handlers = handlers;
        const watcher = key => { if (!page.writing) handlers.onStorage(key); };
        storage.watchers.push(watcher);
        page.unwatch = () => { storage.watchers = storage.watchers.filter(other => other !== watcher); };
        return page.unwatch;
      },
      deviceType: () => 'web', pageUrl: () => '/review', delay: ms => time.delay(ms).then(() => (page.alive ? undefined : new Promise(() => undefined))),
      isQuiet: () => device.quiet, goQuiet: () => { device.quiet = true; },
    });
    // 自己写的不通知自己（storage 事件只发给别的页面）
    ['set', 'remove'].forEach(name => {
      const original = store[name];
      store[name] = (...args) => {
        page.writing = true;
        try { original.apply(store, args); } finally { page.writing = false; }
      };
    });
    page.view = () => page.round.getView();
    page.kill = () => { page.alive = false; page.unwatch(); };
    void page.round.start();
    await settle();
    return page;
  };
  return device;
};

/**
 * 做这一步：看材料就往下，答题按 right(题) 决定对错，看结果就往下。返回这一步是不是答了一题。
 * spend 是这一步花多久（毫秒）
 */
exports.act = async (page, time, { right = () => true, spend = 3000 } = {}) => {
  const view = page.view();
  await time.pass(spend);
  page.handlers.onActivity();
  if (view.phase === 'question' && view.stage !== 'result') {
    const { question, eliminated } = view;
    const ok = right(question, view);
    if (question.part) {
      const { answer: rightPart, options } = question.part;
      page.round.answer({ answer: ok ? rightPart : options.find(({ part }) => part !== rightPart && !eliminated.includes(part)).part, byPart: true });
      await settle();
      return true;
    }
    const answer = ok ? question.correctAnswer
      : question.order ? [[2, 0, 1, 3], [3, 0, 1, 2]].map(order => order.map(i => question.order.tiles[i]).join(' ')).find(text => !eliminated.includes(text))
      : question.type === 'fill_word' ? '错' : question.options.find(option => option !== question.correctAnswer && !eliminated.includes(option));
    page.round.answer({ answer, correct: question.type === 'fill_word' ? ok : undefined });
    await settle();
    return true;
  }
  page.round.next(view.key);
  await settle();
  return false;
};

/** 一直做到小结（或停在别处）；limit 是最多答几题 */
exports.play = async (page, time, { limit = Infinity, ...options } = {}) => {
  const asked = [];
  for (let answered = 0; ['material', 'question'].includes(page.view().phase);) {
    const view = page.view();
    if (answered >= limit && !(view.phase === 'question' && view.stage === 'result')) break;
    if (view.phase === 'material') asked.push(`material-${view.word.wordId}`);
    else if (view.stage !== 'result') asked.push(`${view.question.id}${view.repeat ? '*' : ''}`);
    if (await exports.act(page, time, options)) answered += 1;
  }
  return asked;
};
