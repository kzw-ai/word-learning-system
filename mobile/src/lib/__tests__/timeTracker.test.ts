/* eslint-disable import/first -- jest.mock 必须在 import 之前 */
import { AppState, type AppStateStatus } from 'react-native';
import { TimeTracker } from '../timeTracker';

jest.mock('../authClient', () => ({
  authenticatedFetch: jest.fn(),
}));
// 待传队列（本机存储）另有测试：这里只看上报本身
// 记进本机的、服务器答复过的在这里记着，按需让「记进本机」失败
const mockOutcomes = new Map<string, string>();
let mockPersisted: string[] = [];
let mockAddFails = 0;
// 记进本机队列的整条（检查不带 sentAt）
let mockOutboxItems: any[] = [];
const mockUntrusted = new Set<string>();
jest.mock('../answerOutbox', () => ({
  addToOutbox: async (item: { attemptId: string }) => {
    if (mockAddFails > 0) {
      mockAddFails -= 1;
      return false;
    }
    if (!mockPersisted.includes(item.attemptId)) mockPersisted.push(item.attemptId);
    mockOutboxItems.push(JSON.parse(JSON.stringify(item)));
    return true;
  },
  removeFromOutbox: async (_owner: string, attemptId: string) => {
    mockPersisted = mockPersisted.filter(id => id !== attemptId);
  },
  isAppRejection: (status: number, body: any, endpoint: 'start' | 'record') =>
    body?.success === false
    && ((status === 403 && body.code === 'PERMISSION_DENIED')
      || (endpoint === 'record' && ((status === 404 && body.code === 'SESSION_NOT_FOUND')
        || (status === 400 && typeof body.error === 'string' && body.code === undefined)))),
  canTrustForbidden: (owner: string) => !mockUntrusted.has(owner),
  noteRecordOutcome: (owner: string, attemptId: string, outcome: string) => {
    mockOutcomes.set(`${owner}\n${attemptId}`, outcome);
  },
  recordOutcome: (owner: string, attemptId: string) => mockOutcomes.get(`${owner}\n${attemptId}`),
}));
let mockActiveUserId: string | null = null;
let mockAuthEpoch = 0;
let mockAuthTransitioning = false;
jest.mock('../authHeaders', () => ({
  getAuthHeaders: jest.fn().mockResolvedValue({}),
  getActiveAuthUserId: () => mockActiveUserId,
  getAuthEpoch: () => mockAuthEpoch,
  isAuthTransitioning: () => mockAuthTransitioning,
}));

import { authenticatedFetch } from '../authClient';

const mockAuthFetch = authenticatedFetch as jest.MockedFunction<typeof authenticatedFetch>;

describe('TimeTracker', () => {
  let appStateListener: ((state: AppStateStatus) => void) | null = null;
  let originalFetch: typeof globalThis.fetch;

  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-12-12T00:00:00.000Z'));
    mockActiveUserId = null;
    mockAuthEpoch = 0;
    mockAuthTransitioning = false;
    mockOutcomes.clear();
    mockUntrusted.clear();
    mockPersisted = [];
    mockOutboxItems = [];
    mockAddFails = 0;
    appStateListener = null;
    jest.spyOn(AppState, 'addEventListener').mockImplementation((_type, handler) => {
      appStateListener = handler;
      return { remove: jest.fn() } as any;
    });
    Object.defineProperty(AppState, 'currentState', { value: 'active', configurable: true });
    originalFetch = globalThis.fetch;
    globalThis.fetch = jest.fn().mockResolvedValue({
      json: async () => ({ success: true }),
    }) as any;
    mockAuthFetch.mockReset();
    mockAuthFetch.mockResolvedValue({
      ok: true,
      json: async () => ({ success: true }),
    } as any);
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
    globalThis.fetch = originalFetch;
  });

  it('accrues full active duration across >90s foreground session with activity events', async () => {
    const tracker = new TimeTracker({
      userId: 'guest_test1234567890',
      wordId: 1,
      moduleType: 'exercise',
      sessionType: 'learning',
    });

    // Simulate 3 minutes of active foreground work (activity every 45s)
    jest.advanceTimersByTime(45_000);
    tracker.trackEvent('exercise_submit', 'exercise', { q: 1 });
    jest.advanceTimersByTime(45_000);
    tracker.trackEvent('exercise_submit', 'exercise', { q: 2 });
    jest.advanceTimersByTime(45_000);
    tracker.trackEvent('exercise_submit', 'exercise', { q: 3 });
    jest.advanceTimersByTime(45_000);

    await tracker.endSession(true);
    tracker.dispose();

    const endCall = mockAuthFetch.mock.calls.find(([path]) => path === '/api/learning/session/end');
    expect(endCall).toBeDefined();
    const payload = JSON.parse(String(endCall?.[1]?.body));
    expect(payload.activeTimeSeconds).toBe(180);
    expect(payload.durationSeconds).toBe(180);
  });

  it('waits for session/start before posting session/end', async () => {
    let resolveStart!: (value: any) => void;
    const startPromise = new Promise(resolve => {
      resolveStart = resolve;
    });
    const order: string[] = [];

    mockAuthFetch.mockImplementation((path: string) => {
      order.push(path);
      if (path === '/api/learning/session/start') return startPromise as any;
      return Promise.resolve({ ok: true, json: async () => ({ success: true }) } as any);
    });

    const tracker = new TimeTracker({
      userId: 'guest_test1234567890',
      wordId: 2,
      moduleType: 'word',
      sessionType: 'learning',
    });

    const endPromise = tracker.endSession(true);
    expect(order).toEqual(['/api/learning/session/start']);

    resolveStart({ ok: true, json: async () => ({ success: true }) });
    await endPromise;
    tracker.dispose();

    // 结束和剩下的事件都等会话建好再发，彼此不等（同网页）
    expect(order[0]).toBe('/api/learning/session/start');
    expect([...order.slice(1)].sort()).toEqual(['/api/learning/events/batch', '/api/learning/session/end']);
  });

  it('keeps a second chance when ending fails, and does not re-end once confirmed', async () => {
    let endCalls = 0;
    mockAuthFetch.mockImplementation((path: string) => {
      if (path === '/api/learning/session/end') {
        endCalls += 1;
        if (endCalls === 1) return Promise.reject(new Error('offline'));
      }
      return Promise.resolve({ ok: true, json: async () => ({ success: true }) } as any);
    });
    const tracker = new TimeTracker({
      userId: 'guest_test1234567890',
      wordId: 4,
      moduleType: 'exercise',
      sessionType: 'exercise',
    });
    expect(await tracker.endSession(true)).toBe(false);
    // 卸载时再调一次：重发
    expect(await tracker.endSession(false)).toBe(true);
    expect(endCalls).toBe(2);
    // 已确认：不再发，也不改写成别的结果
    expect(await tracker.endSession(false)).toBe(true);
    expect(endCalls).toBe(2);
    tracker.dispose();
  });

  it('reports a permanent rejection separately from a save, so the page stops retrying it but does not count it as saved', async () => {
    mockAuthFetch.mockImplementation((path: string) => {
      if (path === '/api/learning/exercise/record') {
        return Promise.resolve({ ok: false, status: 404, json: async () => ({ success: false, code: 'SESSION_NOT_FOUND' }) } as any);
      }
      return Promise.resolve({ ok: true, json: async () => ({ success: true }) } as any);
    });
    const tracker = new TimeTracker({ userId: 'guest_test1234567890', wordId: 6, moduleType: 'exercise', sessionType: 'exercise' });
    const answer = {
      questionId: 'q1', questionType: 'definition', questionContent: 'x', userAnswer: 'a', correctAnswer: 'a',
      isCorrect: true, startTime: new Date(), endTime: new Date(), attemptId: 'att-1',
    };
    await expect(tracker.trackExercise(answer)).resolves.toBe('rejected');
    tracker.dispose();
  });

  it('sends sentAt (the device time of this send) next to the unchanged endTime', async () => {
    const bodies: any[] = [];
    mockAuthFetch.mockImplementation((path: string, init?: any) => {
      if (path === '/api/learning/exercise/record') bodies.push(JSON.parse(String(init?.body)));
      return Promise.resolve({ ok: true, json: async () => ({ success: true }) } as any);
    });
    const tracker = new TimeTracker({ userId: 'guest_test1234567890', wordId: 8, moduleType: 'exercise', sessionType: 'exercise' });
    const endTime = new Date(Date.now() - 60_000);
    const before = Date.now();
    await expect(tracker.trackExercise({
      questionId: 'q1', questionType: 'definition', questionContent: 'x', userAnswer: 'a', correctAnswer: 'a',
      isCorrect: true, startTime: endTime, endTime, attemptId: 'att-sent',
    })).resolves.toBe('saved');
    expect(bodies).toHaveLength(1);
    expect(bodies[0].endTime).toBe(endTime.toISOString());
    // 记进本机队列的那份（下次打开补传用）不带 sentAt：补传时取那次发送的时间
    expect(mockOutboxItems.length).toBeGreaterThan(0);
    expect(mockOutboxItems.every(item => !('sentAt' in item.record) && item.record.endTime === endTime.toISOString()))
      .toBe(true);
    expect(Date.parse(bodies[0].sentAt)).toBeGreaterThanOrEqual(before);
    expect(Date.parse(bodies[0].sentAt)).toBeLessThanOrEqual(Date.now());
    tracker.dispose();
  });

  it('新题另外带的选项、选了哪项：随作答一起发，也进补传队列', async () => {
    const bodies: any[] = [];
    mockAuthFetch.mockImplementation((path: string, init?: any) => {
      if (path === '/api/learning/exercise/record') bodies.push(JSON.parse(String(init?.body)));
      return Promise.resolve({ ok: true, json: async () => ({ success: true }) } as any);
    });
    const tracker = new TimeTracker({ userId: 'guest_test1234567890', wordId: 8, moduleType: 'exercise', sessionType: 'exercise' });
    const extra = { selectedAnswer: '讠', options: ['讠', '氵'] };
    const answer = { questionId: 'part-1', questionType: 'part', questionContent: 'x', userAnswer: '讠', correctAnswer: '氵', isCorrect: false, startTime: new Date(), endTime: new Date() };
    await tracker.trackExercise({ ...answer, attemptId: 'att-extra', extra });
    await tracker.trackExercise({ ...answer, attemptId: 'att-plain' });
    expect(bodies[0]).toMatchObject(extra);
    expect('extra' in bodies[0] || 'options' in bodies[1]).toBe(false);
    expect(mockOutboxItems.find(item => item.attemptId === 'att-extra').record).toMatchObject(extra);
    tracker.dispose();
  });

  it('takes sentAt after a slow session start, not before it', async () => {
    const bodies: any[] = [];
    let finishStart: (() => void) | null = null;
    mockAuthFetch.mockImplementation((path: string, init?: any) => {
      if (path === '/api/learning/session/start') {
        // 建会话很慢：等测试放行才答复
        return new Promise(resolve => {
          finishStart = () => resolve({ ok: true, json: async () => ({ success: true }) } as any);
        }) as any;
      }
      if (path === '/api/learning/exercise/record') bodies.push(JSON.parse(String(init?.body)));
      return Promise.resolve({ ok: true, json: async () => ({ success: true }) } as any);
    });
    const tracker = new TimeTracker({ userId: 'guest_test1234567890', wordId: 9, moduleType: 'exercise', sessionType: 'exercise' });
    const endTime = new Date(Date.now() - 1_000);
    const pending = tracker.trackExercise({
      questionId: 'q1', questionType: 'definition', questionContent: 'x', userAnswer: 'a', correctAnswer: 'a',
      isCorrect: true, startTime: endTime, endTime, attemptId: 'att-slow-start',
    });
    for (let i = 0; i < 20 && !finishStart; i += 1) await Promise.resolve();
    expect(finishStart).not.toBeNull();
    // 建会话花了 7 秒：sentAt 是这之后真正发出作答的时间（服务器按「答完到发出」7 秒多算答完的时间）
    jest.setSystemTime(Date.now() + 7_000);
    const resumedAt = Date.now();
    finishStart!();
    await expect(pending).resolves.toBe('saved');
    expect(bodies).toHaveLength(1);
    expect(Date.parse(bodies[0].sentAt)).toBe(resumedAt);
    tracker.dispose();
  });

  it('starts the session again before ending it when the first start failed', async () => {
    let starts = 0;
    mockAuthFetch.mockImplementation((path: string) => {
      if (path === '/api/learning/session/start') {
        starts += 1;
        if (starts === 1) return Promise.reject(new Error('offline'));
      }
      return Promise.resolve({ ok: true, json: async () => ({ success: true }) } as any);
    });
    const tracker = new TimeTracker({ userId: 'guest_test1234567890', wordId: 7, moduleType: 'exercise', sessionType: 'exercise' });
    await Promise.resolve();
    await expect(tracker.endSession(true)).resolves.toBe(true);
    expect(starts).toBe(2);
    tracker.dispose();
  });

  it('does not wait for the last batch of events to end the session', async () => {
    mockAuthFetch.mockImplementation((path: string) => {
      if (path === '/api/learning/events/batch') return new Promise(() => {}) as any; // 挂住
      return Promise.resolve({ ok: true, json: async () => ({ success: true }) } as any);
    });
    const tracker = new TimeTracker({
      userId: 'guest_test1234567890',
      wordId: 5,
      moduleType: 'word',
      sessionType: 'learning',
    });
    tracker.trackEvent('button_click', 'x');
    await expect(tracker.endSession(true)).resolves.toBe(true);
    tracker.dispose();
  });

  it('emits only one app_blur across iOS inactive -> background transition', async () => {
    const tracker = new TimeTracker({
      userId: 'guest_test1234567890',
      wordId: 3,
      moduleType: 'word',
      sessionType: 'learning',
    });

    await Promise.resolve();
    appStateListener?.('inactive');
    appStateListener?.('background');
    appStateListener?.('inactive');
    appStateListener?.('active');
    await tracker.endSession(true);
    tracker.dispose();

    const batchCalls = mockAuthFetch.mock.calls.filter(([path]) => path === '/api/learning/events/batch');
    const allEvents = batchCalls.flatMap(([, init]) => JSON.parse(String(init?.body)).events);
    const blurs = allEvents.filter((e: any) => e.type === 'app_blur');
    const focuses = allEvents.filter((e: any) => e.type === 'app_focus');
    expect(blurs).toHaveLength(1);
    expect(focuses).toHaveLength(1);
  });

  it('retries session/start on trackExercise and returns false when record save fails', async () => {
    let startAttempts = 0;
    mockAuthFetch.mockImplementation((path: string) => {
      if (path === '/api/learning/session/start') {
        startAttempts += 1;
        if (startAttempts === 1) return Promise.reject(new Error('offline'));
        return Promise.resolve({ ok: true, json: async () => ({ success: true }) } as any);
      }
      if (path === '/api/learning/exercise/record') {
        return Promise.resolve({ ok: false, status: 500, json: async () => ({ success: false }) } as any);
      }
      return Promise.resolve({ ok: true, json: async () => ({ success: true }) } as any);
    });

    const tracker = new TimeTracker({
      userId: 'guest_test1234567890',
      wordId: 4,
      moduleType: 'exercise',
      sessionType: 'exercise',
    });

    const saved = await tracker.trackExercise({
      questionId: 'q1',
      questionType: 'choice',
      userAnswer: '得',
      correctAnswer: '得',
      isCorrect: true,
      startTime: new Date(),
      endTime: new Date(),
    });
    tracker.dispose();

    expect(startAttempts).toBe(2);
    expect(saved).toBe('retryable');
  });

  it('deduplicates concurrent session/start retries via single-flight promise', async () => {
    let startAttempts = 0;
    let resolveRetry!: (v: any) => void;
    const retryPromise = new Promise(resolve => {
      resolveRetry = resolve;
    });

    mockAuthFetch.mockImplementation((path: string) => {
      if (path === '/api/learning/session/start') {
        startAttempts += 1;
        if (startAttempts === 1) return Promise.reject(new Error('offline'));
        return retryPromise as any;
      }
      return Promise.resolve({ ok: true, json: async () => ({ success: true }) } as any);
    });

    const tracker = new TimeTracker({
      userId: 'guest_test1234567890',
      wordId: 5,
      moduleType: 'exercise',
      sessionType: 'exercise',
    });

    // Trigger two concurrent exercise submissions after initial session/start failed
    const rec = {
      questionId: 'q1',
      questionType: 'choice',
      userAnswer: '得',
      correctAnswer: '得',
      isCorrect: true,
      startTime: new Date(),
      endTime: new Date(),
    };
    const p1 = tracker.trackExercise(rec);
    const p2 = tracker.trackExercise({ ...rec, questionId: 'q2' });

    await Promise.resolve();
    await Promise.resolve();
    resolveRetry({ ok: true, json: async () => ({ success: true }) });
    const [ok1, ok2] = await Promise.all([p1, p2]);
    tracker.dispose();

    // 1 initial failure + 1 shared retry = 2 total start calls (not 3!)
    expect(startAttempts).toBe(2);
    expect(ok1).toBe('saved');
    expect(ok2).toBe('saved');
  });

  it('aborts exercise/end/batch requests if active identity switches while session/start is pending', async () => {
    let resolveStart!: (v: any) => void;
    const startPromise = new Promise(resolve => {
      resolveStart = resolve;
    });
    const calledPaths: string[] = [];

    mockActiveUserId = 'account_A';
    mockAuthFetch.mockImplementation((path: string) => {
      calledPaths.push(path);
      if (path === '/api/learning/session/start') return startPromise as any;
      return Promise.resolve({ ok: true, json: async () => ({ success: true }) } as any);
    });

    const tracker = new TimeTracker({
      userId: 'account_A',
      wordId: 10,
      moduleType: 'exercise',
      sessionType: 'exercise',
    });

    const recordPromise = tracker.trackExercise({
      questionId: 'q1',
      questionType: 'choice',
      userAnswer: '得',
      correctAnswer: '得',
      isCorrect: true,
      startTime: new Date(),
      endTime: new Date(),
    });

    // Identity switches to guest G (e.g. 401 fallback) before session/start resolves
    mockActiveUserId = 'guest_G12345678901234';
    const endPromise = tracker.endSession(true);
    tracker.dispose();

    resolveStart({ ok: true, json: async () => ({ success: true }) });
    const saved = await recordPromise;
    await endPromise;

    expect(saved).toBe('retryable');
    expect(calledPaths).toEqual(['/api/learning/session/start']);
  });

  it('aborts record/end/batch mid-clearAuth before activeAuthUserId finishes updating to guest', async () => {
    let resolveStart!: (v: any) => void;
    const startPromise = new Promise(resolve => {
      resolveStart = resolve;
    });
    const calledPaths: string[] = [];

    mockActiveUserId = 'account_A';
    mockAuthEpoch = 5;
    mockAuthFetch.mockImplementation((path: string) => {
      calledPaths.push(path);
      if (path === '/api/learning/session/start') return startPromise as any;
      return Promise.resolve({ ok: true, json: async () => ({ success: true }) } as any);
    });

    const tracker = new TimeTracker({
      userId: 'account_A',
      wordId: 11,
      moduleType: 'exercise',
      sessionType: 'exercise',
    });

    const recordPromise = tracker.trackExercise({
      questionId: 'q2',
      questionType: 'choice',
      userAnswer: '得',
      correctAnswer: '得',
      isCorrect: true,
      startTime: new Date(),
      endTime: new Date(),
    });

    // Simulate clearAuth() halfway through: bumpAuthEpoch() already ran synchronously,
    // token is already deleted, but activeAuthUserId is STILL 'account_A' while SecureStore/ensureGuestId await.
    mockAuthEpoch += 1;
    expect(mockActiveUserId).toBe('account_A');

    resolveStart({ ok: true, json: async () => ({ success: true }) });
    const saved = await recordPromise;
    await tracker.endSession(true);
    tracker.dispose();

    expect(saved).toBe('retryable');
    expect(calledPaths).toEqual(['/api/learning/session/start']);
  });

  it('disables a new tracker created mid-clearAuth transition and never revives it after transition ends', async () => {
    const calledPaths: string[] = [];
    mockAuthFetch.mockImplementation((path: string) => {
      calledPaths.push(path);
      return Promise.resolve({ ok: true, json: async () => ({ success: true }) } as any);
    });

    // Simulate clearAuth() halfway through: beginAuthTransition() has bumped authEpoch and marked transitioning,
    // token is deleted, but activeAuthUserId is STILL 'account_A'.
    mockActiveUserId = 'account_A';
    mockAuthEpoch = 6;
    mockAuthTransitioning = true;

    const tracker = new TimeTracker({
      userId: 'account_A',
      wordId: 12,
      moduleType: 'exercise',
      sessionType: 'exercise',
    });

    const savedDuringTransition = await tracker.trackExercise({
      questionId: 'q3',
      questionType: 'choice',
      userAnswer: '得',
      correctAnswer: '得',
      isCorrect: true,
      startTime: new Date(),
      endTime: new Date(),
    });
    expect(savedDuringTransition).toBe('retryable');
    expect(calledPaths).toEqual([]);

    // Transition finishes (even if hypothetically userId stayed or switched to guest), tracker stays disabled forever
    mockAuthTransitioning = false;
    mockAuthEpoch += 1;
    mockActiveUserId = 'guest_G12345678901234';

    const savedAfterTransition = await tracker.trackExercise({
      questionId: 'q4',
      questionType: 'choice',
      userAnswer: '得',
      correctAnswer: '得',
      isCorrect: true,
      startTime: new Date(),
      endTime: new Date(),
    });
    await tracker.endSession(true);
    tracker.dispose();

    expect(savedAfterTransition).toBe('retryable');
    expect(calledPaths).toEqual([]);
  });

  const answerFor = (attemptId: string, isCorrect = true) => ({
    questionId: 'q1', questionType: 'definition', questionContent: 'x', userAnswer: 'a', correctAnswer: 'a',
    isCorrect, startTime: new Date(), endTime: new Date(), attemptId,
  });

  it('resends the same end time and durations when ending is retried', async () => {
    const bodies: any[] = [];
    mockAuthFetch.mockImplementation((path: string, init?: any) => {
      if (path === '/api/learning/session/end') {
        bodies.push(JSON.parse(init.body));
        if (bodies.length === 1) return Promise.reject(new Error('timeout'));
      }
      return Promise.resolve({ ok: true, json: async () => ({ success: true }) } as any);
    });
    const tracker = new TimeTracker({ userId: 'guest_test1234567890', wordId: 8, moduleType: 'exercise', sessionType: 'exercise' });
    jest.advanceTimersByTime(30_000);
    tracker.trackEvent('exercise_submit', 'exercise');
    expect(await tracker.endSession(true)).toBe(false);
    // 等网络、停在小结页的时间不算进去
    jest.advanceTimersByTime(120_000);
    expect(await tracker.endSession(true)).toBe(true);
    expect(bodies).toHaveLength(2);
    expect(bodies[1]).toEqual(bodies[0]);
    expect(bodies[0].durationSeconds).toBe(30);
    tracker.dispose();
  });

  it('writes answers to the outbox in answer order: a later one waits for an earlier one that failed to write', async () => {
    mockActiveUserId = 'guest_test1234567890';
    const tracker = new TimeTracker({ userId: 'guest_test1234567890', wordId: 9, moduleType: 'exercise', sessionType: 'exercise' });
    mockAddFails = 1;
    await expect(tracker.persistExercise(answerFor('first', false))).resolves.toBe(false);
    expect(mockPersisted).toEqual([]);
    // 存储恢复：记后一条之前先补记前一条
    await expect(tracker.persistExercise(answerFor('second'))).resolves.toBe(true);
    expect(mockPersisted).toEqual(['first', 'second']);
    tracker.dispose();
  });

  it('does not write a later answer while the earlier one still cannot be written', async () => {
    mockActiveUserId = 'guest_test1234567890';
    const tracker = new TimeTracker({ userId: 'guest_test1234567890', wordId: 10, moduleType: 'exercise', sessionType: 'exercise' });
    mockAddFails = 2;
    await expect(tracker.persistExercise(answerFor('first', false))).resolves.toBe(false);
    await expect(tracker.persistExercise(answerFor('second'))).resolves.toBe(false);
    expect(mockPersisted).toEqual([]);
    // 前一条直接发、服务器存上了：后一条不用再等它
    await expect(tracker.trackExercise(answerFor('first', false))).resolves.toBe('saved');
    await expect(tracker.persistExercise(answerFor('second'))).resolves.toBe(true);
    expect(mockPersisted).toEqual(['second']);
    tracker.dispose();
  });

  it('takes the outcome the background flush already got instead of sending the answer again', async () => {
    mockActiveUserId = 'guest_test1234567890';
    const tracker = new TimeTracker({ userId: 'guest_test1234567890', wordId: 11, moduleType: 'exercise', sessionType: 'exercise' });
    await Promise.resolve();
    mockOutcomes.set('guest_test1234567890\natt-bg', 'saved');
    mockAuthFetch.mockClear();
    await expect(tracker.trackExercise(answerFor('att-bg'))).resolves.toBe('saved');
    expect(mockAuthFetch.mock.calls.filter(([path]) => path === '/api/learning/exercise/record')).toHaveLength(0);
    expect(mockPersisted).toEqual([]);
    tracker.dispose();
  });

  it('still sends the last batch of events when the session had to be started again at the end', async () => {
    let starts = 0;
    const paths: string[] = [];
    mockAuthFetch.mockImplementation((path: string) => {
      paths.push(path);
      if (path === '/api/learning/session/start') {
        starts += 1;
        if (starts === 1) return Promise.reject(new Error('offline'));
      }
      return Promise.resolve({ ok: true, json: async () => ({ success: true }) } as any);
    });
    const tracker = new TimeTracker({ userId: 'guest_test1234567890', wordId: 12, moduleType: 'entrance', sessionType: 'learning' });
    await Promise.resolve();
    await Promise.resolve();
    tracker.trackEvent('vks_test_complete', 'entrance');
    await expect(tracker.endSession(true)).resolves.toBe(true);
    for (let i = 0; i < 5; i += 1) await Promise.resolve();
    expect(starts).toBe(2);
    expect(paths).toContain('/api/learning/events/batch');
    tracker.dispose();
  });

  it('treats answers as rejected (no endless retry) when the server rejects starting the session', async () => {
    mockActiveUserId = 'guest_test1234567890';
    let starts = 0;
    mockAuthFetch.mockImplementation((path: string) => {
      if (path === '/api/learning/session/start') {
        starts += 1;
        return Promise.resolve({ ok: false, status: 403, json: async () => ({ success: false, code: 'PERMISSION_DENIED' }) } as any);
      }
      return Promise.resolve({ ok: true, json: async () => ({ success: true }) } as any);
    });
    const tracker = new TimeTracker({ userId: 'guest_test1234567890', wordId: 13, moduleType: 'exercise', sessionType: 'exercise' });
    await expect(tracker.trackExercise(answerFor('r1'))).resolves.toBe('rejected');
    await expect(tracker.trackExercise(answerFor('r2'))).resolves.toBe('rejected');
    // 被拒以后不再重建
    expect(starts).toBe(1);
    expect(mockAuthFetch.mock.calls.filter(([path]) => path === '/api/learning/exercise/record')).toHaveLength(0);
    tracker.dispose();
  });

  it('keeps answers retryable when a gateway or CDN page (not the backend JSON) answers 403', async () => {
    mockActiveUserId = 'guest_test1234567890';
    let blocked = true;
    mockAuthFetch.mockImplementation((path: string) => {
      if (blocked && path === '/api/learning/session/start') {
        return Promise.resolve({ ok: false, status: 403, json: async () => { throw new SyntaxError('Unexpected token <'); } } as any);
      }
      return Promise.resolve({ ok: true, json: async () => ({ success: true }) } as any);
    });
    const tracker = new TimeTracker({ userId: 'guest_test1234567890', wordId: 15, moduleType: 'exercise', sessionType: 'exercise' });
    await expect(tracker.trackExercise(answerFor('h1'))).resolves.toBe('retryable');
    blocked = false;
    await expect(tracker.trackExercise(answerFor('h1'))).resolves.toBe('saved');
    tracker.dispose();
  });

  it('takes a save the background flush got while this request was failing', async () => {
    mockActiveUserId = 'guest_test1234567890';
    const tracker = new TimeTracker({ userId: 'guest_test1234567890', wordId: 14, moduleType: 'exercise', sessionType: 'exercise' });
    await Promise.resolve();
    mockAuthFetch.mockImplementation((path: string) => {
      if (path === '/api/learning/exercise/record') {
        // 这条请求超时的同时，后台补传把同一条存上了
        mockOutcomes.set('guest_test1234567890\natt-race', 'saved');
        return Promise.reject(new Error('timeout'));
      }
      return Promise.resolve({ ok: true, json: async () => ({ success: true }) } as any);
    });
    await expect(tracker.trackExercise(answerFor('att-race'))).resolves.toBe('saved');
    tracker.dispose();
  });

  it('keeps answers (no rejection) when an unverified account gets a 403 on starting the session', async () => {
    mockActiveUserId = 'user_unverified';
    mockUntrusted.add('user_unverified');
    mockAuthFetch.mockImplementation((path: string) =>
      Promise.resolve(path === '/api/learning/session/start'
        ? ({ ok: false, status: 403, json: async () => ({ success: false, code: 'PERMISSION_DENIED' }) } as any)
        : ({ ok: true, json: async () => ({ success: true }) } as any)));
    const tracker = new TimeTracker({ userId: 'user_unverified', wordId: 15, moduleType: 'exercise', sessionType: 'exercise' });
    await expect(tracker.trackExercise(answerFor('k1'))).resolves.toBe('retryable');
    expect(mockOutcomes.has('user_unverified\nk1')).toBe(false);
    tracker.dispose();
  });
});
