/* eslint-disable import/first -- jest.mock 必须在 import 之前 */
import { AppState, type AppStateStatus } from 'react-native';
import { TimeTracker } from '../timeTracker';

jest.mock('../authClient', () => ({
  authenticatedFetch: jest.fn(),
}));
jest.mock('../authHeaders', () => ({
  getAuthHeaders: jest.fn().mockResolvedValue({}),
}));

import { authenticatedFetch } from '../authClient';

const mockAuthFetch = authenticatedFetch as jest.MockedFunction<typeof authenticatedFetch>;

describe('TimeTracker', () => {
  let appStateListener: ((state: AppStateStatus) => void) | null = null;
  let originalFetch: typeof globalThis.fetch;

  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-12-12T00:00:00.000Z'));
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
      return Promise.resolve({ json: async () => ({ success: true }) } as any);
    });

    const tracker = new TimeTracker({
      userId: 'guest_test1234567890',
      wordId: 2,
      moduleType: 'word',
      sessionType: 'learning',
    });

    const endPromise = tracker.endSession(true);
    expect(order).toEqual(['/api/learning/session/start']);

    resolveStart({ json: async () => ({ success: true }) });
    await endPromise;
    tracker.dispose();

    expect(order).toEqual(['/api/learning/session/start', '/api/learning/session/end']);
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

    const batchCalls = (globalThis.fetch as jest.Mock).mock.calls.filter(([url]) =>
      String(url).endsWith('/api/learning/events/batch')
    );
    const allEvents = batchCalls.flatMap(([, init]) => JSON.parse(String(init.body)).events);
    const blurs = allEvents.filter((e: any) => e.type === 'app_blur');
    const focuses = allEvents.filter((e: any) => e.type === 'app_focus');
    expect(blurs).toHaveLength(1);
    expect(focuses).toHaveLength(1);
  });
});
