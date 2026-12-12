/* eslint-disable import/first -- jest.mock 必须在 import 之前 */
import { AppState, type AppStateStatus } from 'react-native';
import { TimeTracker } from '../timeTracker';

jest.mock('../authClient', () => ({
  authenticatedFetch: jest.fn(),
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

    expect(order).toEqual(['/api/learning/session/start', '/api/learning/session/end', '/api/learning/events/batch']);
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
    expect(saved).toBe(false);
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
    expect(ok1).toBe(true);
    expect(ok2).toBe(true);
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

    expect(saved).toBe(false);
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

    expect(saved).toBe(false);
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
    expect(savedDuringTransition).toBe(false);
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

    expect(savedAfterTransition).toBe(false);
    expect(calledPaths).toEqual([]);
  });
});
