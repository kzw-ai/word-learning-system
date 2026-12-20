/* eslint-disable import/first -- jest.mock 必须在 import 之前 */
const mockStore = new Map<string, string>();
let mockReadFails = 0;
let mockWriteFails = 0;
jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule: true,
  default: {
    getItem: async (key: string) => {
      if (mockReadFails > 0) {
        mockReadFails -= 1;
        throw new Error('storage unavailable');
      }
      return mockStore.get(key) ?? null;
    },
    setItem: async (key: string, value: string) => {
      if (mockWriteFails > 0) {
        mockWriteFails -= 1;
        throw new Error('storage full');
      }
      mockStore.set(key, value);
    },
    removeItem: async (key: string) => {
      mockStore.delete(key);
    },
    getAllKeys: async () => [...mockStore.keys()],
  },
}));
jest.mock('../authClient', () => ({
  authenticatedFetch: jest.fn(),
}));
let mockActiveUserId: string | null = 'guest_a';
jest.mock('../authHeaders', () => ({
  getActiveAuthUserId: () => mockActiveUserId,
  getAuthEpoch: () => 0,
  isAuthTransitioning: () => false,
}));

import { authenticatedFetch } from '../authClient';
import {
  addToOutbox,
  canTrustForbidden,
  clearOutbox,
  markIdentityVerified,
  drainOutbox,
  flushOutbox,
  flushOutboxLater,
  holdFlushesUntil,
  holdOutbox,
  isAppRejection,
  moveOutbox,
  noteRecordOutcome,
  onOutboxAdded,
  resumeOutboxMoves,
  pruneOtherOutboxes,
  recordOutcome,
  removeFromOutbox,
  resetOutboxForTests,
  type OutboxItem,
} from '../answerOutbox';

const mockFetch = authenticatedFetch as jest.MockedFunction<typeof authenticatedFetch>;
const ok = { ok: true, status: 200, json: async () => ({ success: true }) } as any;

const item = (attemptId: string, owner = 'guest_a', session = `s-${owner}`): OutboxItem => ({
  attemptId,
  owner,
  sessionStart: { sessionId: session },
  record: { sessionId: session, attemptId, questionId: 'q1' },
  savedAt: Date.now(),
});
const stored = (owner = 'guest_a') => JSON.parse(mockStore.get(`answerOutbox:${owner}`) ?? '[]').map((i: OutboxItem) => i.attemptId);
const sentRecords = () =>
  mockFetch.mock.calls
    .filter(([url]) => url === '/api/learning/exercise/record')
    .map(([, init]) => JSON.parse(String(init?.body)).attemptId);

describe('answerOutbox', () => {
  beforeEach(() => {
    mockStore.clear();
    mockReadFails = 0;
    mockWriteFails = 0;
    resetOutboxForTests();
    mockActiveUserId = 'guest_a';
    mockFetch.mockReset();
    mockFetch.mockResolvedValue(ok);
  });

  it('记下、删掉；同一次作答不重复记', async () => {
    await addToOutbox(item('a1'));
    await addToOutbox(item('a1'));
    await addToOutbox(item('a2'));
    expect(stored()).toEqual(['a1', 'a2']);
    await removeFromOutbox('guest_a', 'a1');
    expect(stored()).toEqual(['a2']);
  });

  it('按记下的顺序补传，先重放建会话（同一节只建一次）；传上的删掉', async () => {
    await addToOutbox(item('a1'));
    await addToOutbox(item('a2'));
    await flushOutbox('guest_a');
    expect(mockFetch.mock.calls.map(([url]) => url)).toEqual([
      '/api/learning/session/start', '/api/learning/exercise/record', '/api/learning/exercise/record',
    ]);
    expect(sentRecords()).toEqual(['a1', 'a2']);
    expect(stored()).toEqual([]);
  });

  it('补传带上这次发送那一刻的设备时间（sentAt）：不存进本机队列，重传时取新的', async () => {
    // 服务器用「答完（endTime）到发出（sentAt）隔了多久」推出真正答完的时间：sentAt 必须是这次真正发出的时间
    jest.useFakeTimers({ doNotFake: ['setTimeout', 'setInterval', 'setImmediate', 'nextTick', 'queueMicrotask'] });
    try {
      const t0 = new Date('2026-12-20T08:00:00.000Z');
      jest.setSystemTime(t0);
      const queued = { ...item('a1'), record: { ...item('a1').record, endTime: '2026-12-01T08:00:00.000Z' } };
      await addToOutbox(queued);
      const raw = () => mockStore.get('answerOutbox:guest_a') ?? '';
      expect(raw()).toContain('a1');
      expect(raw()).not.toContain('sentAt');
      let failOnce = true;
      mockFetch.mockImplementation(async (url: string) => {
        if (url === '/api/learning/exercise/record' && failOnce) {
          failOnce = false;
          return { ok: false, status: 503, json: async () => ({ success: false }) } as any;
        }
        return ok;
      });
      await flushOutbox('guest_a');
      expect(raw()).toContain('a1');
      expect(raw()).not.toContain('sentAt');
      jest.setSystemTime(new Date(t0.getTime() + 5 * 60_000));
      await flushOutbox('guest_a');
      const bodies = mockFetch.mock.calls
        .filter(([url]) => url === '/api/learning/exercise/record')
        .map(([, init]) => JSON.parse(String(init?.body)));
      expect(bodies.map(b => [b.attemptId, b.endTime])).toEqual([
        ['a1', '2026-12-01T08:00:00.000Z'], ['a1', '2026-12-01T08:00:00.000Z'],
      ]);
      expect(bodies.map(b => b.sentAt)).toEqual(['2026-12-20T08:00:00.000Z', '2026-12-20T08:05:00.000Z']);
      expect(stored()).toEqual([]);
    } finally {
      jest.useRealTimers();
    }
  });

  it('遇到传不上的就停：后面的不越过它', async () => {
    await addToOutbox(item('a1'));
    await addToOutbox(item('a2'));
    mockFetch.mockImplementation(async url =>
      url === '/api/learning/exercise/record' ? ({ ok: false, status: 503, json: async () => ({}) } as any) : ok);
    await expect(flushOutbox('guest_a')).resolves.toBe('stopped');
    expect(sentRecords()).toEqual(['a1']);
    expect(stored()).toEqual(['a1', 'a2']);
  });

  it('服务器明确拒收的删掉，接着传后面的', async () => {
    await addToOutbox(item('a1'));
    await addToOutbox(item('a2'));
    let first = true;
    mockFetch.mockImplementation(async url => {
      if (url === '/api/learning/exercise/record' && first) {
        first = false;
        return { ok: false, status: 404, json: async () => ({ success: false, code: 'SESSION_NOT_FOUND' }) } as any;
      }
      return ok;
    });
    await flushOutbox('guest_a');
    expect(sentRecords()).toEqual(['a1', 'a2']);
    expect(stored()).toEqual([]);
  });

  it('登录失效（401）不删，留着等这个身份回来', async () => {
    await addToOutbox(item('a1'));
    mockFetch.mockImplementation(async url =>
      url === '/api/learning/exercise/record' ? ({ ok: false, status: 401, json: async () => ({}) } as any) : ok);
    await flushOutbox('guest_a');
    expect(stored()).toEqual(['a1']);
  });

  it('只补传当前身份的', async () => {
    await addToOutbox(item('b1', 'guest_b'));
    await flushOutbox('guest_b');
    expect(mockFetch).not.toHaveBeenCalled();
    expect(stored('guest_b')).toEqual(['b1']);
  });

  it('放了 30 天以上的不再补传（按整节会话算）', async () => {
    await addToOutbox({ ...item('old', 'guest_a', 's-old'), savedAt: Date.now() - 31 * 24 * 3600 * 1000 });
    await addToOutbox(item('new', 'guest_a', 's-new'));
    await flushOutbox('guest_a');
    expect(sentRecords()).toEqual(['new']);
    expect(stored()).toEqual([]);
  });

  it('同一节里早的那条过了 30 天、后面的没过：整节留着，不单扔第一次作答', async () => {
    await addToOutbox({ ...item('first', 'guest_a', 's1'), savedAt: Date.now() - 31 * 24 * 3600 * 1000 });
    await addToOutbox(item('second', 'guest_a', 's1'));
    await flushOutbox('guest_a');
    expect(sentRecords()).toEqual(['first', 'second']);
  });

  it('读不出来时不当成空队列：不覆盖原来记下的，告诉调用方没记上', async () => {
    await addToOutbox(item('a1'));
    mockReadFails = 3;
    await expect(addToOutbox(item('a2'))).resolves.toBe(false);
    expect(stored()).toEqual(['a1']);
    await expect(addToOutbox(item('a2'))).resolves.toBe(true);
    expect(stored()).toEqual(['a1', 'a2']);
  });

  it('记上以后通知（补传组件据此安排补传）；没记上不通知', async () => {
    const seen: string[] = [];
    const off = onOutboxAdded(owner => seen.push(owner));
    await addToOutbox(item('n1'));
    mockReadFails = 3;
    await addToOutbox(item('n2'));
    off();
    await addToOutbox(item('n3'));
    expect(seen).toEqual(['guest_a']);
  });

  it('读写偶发出错一次：重试后照常记上', async () => {
    await addToOutbox(item('a1'));
    mockReadFails = 1;
    await expect(addToOutbox(item('a2'))).resolves.toBe(true);
    mockWriteFails = 1;
    await expect(addToOutbox(item('a3'))).resolves.toBe(true);
    expect(stored()).toEqual(['a1', 'a2', 'a3']);
  });

  it('内容坏了：原文另存一份留着，按空队列接着用；只另存一次', async () => {
    mockStore.set('answerOutbox:guest_a', '{not json');
    await addToOutbox(item('a1'));
    expect(stored()).toEqual(['a1']);
    const backups = () => [...mockStore.keys()].filter(k => k.startsWith('answerOutbox:guest_a:corrupt:'));
    expect(backups()).toHaveLength(1);
    expect(mockStore.get(backups()[0])).toBe('{not json');
    await flushOutbox('guest_a');
    expect(backups()).toHaveLength(1);
  });

  it('解析得了但有缺字段的项：坏的另存、扔掉，好的照常补传', async () => {
    const good = item('a1');
    mockStore.set('answerOutbox:guest_a', JSON.stringify([{ attemptId: 'broken' }, good]));
    await expect(flushOutbox('guest_a')).resolves.toBe('done');
    expect(sentRecords()).toEqual(['a1']);
    expect([...mockStore.keys()].some(k => k.startsWith('answerOutbox:guest_a:corrupt:'))).toBe(true);
  });

  it('坏内容另存不上时不动原文，告诉调用方没记上', async () => {
    mockStore.set('answerOutbox:guest_a', '{not json');
    mockWriteFails = 3;
    await expect(addToOutbox(item('a1'))).resolves.toBe(false);
    expect(mockStore.get('answerOutbox:guest_a')).toBe('{not json');
  });

  it('满了不挤掉最早的：新的不记，告诉调用方没记上', async () => {
    const many = Array.from({ length: 500 }, (_, i) => item(`m${i}`));
    mockStore.set('answerOutbox:guest_a', JSON.stringify(many));
    await expect(addToOutbox(item('late'))).resolves.toBe(false);
    const ids = stored();
    expect(ids).toHaveLength(500);
    expect(ids[0]).toBe('m0');
    expect(ids).not.toContain('late');
  });

  it('补传卡在网络上时，新作答照样能记进本机', async () => {
    // 单独的身份：这一轮补传故意一直不结束，不能挡住后面测试的补传
    mockActiveUserId = 'guest_hang';
    await addToOutbox(item('h1', 'guest_hang'));
    mockFetch.mockImplementation(() => new Promise(() => {}) as any); // 一直不回
    void flushOutbox('guest_hang');
    await new Promise(resolve => setTimeout(resolve, 0));
    await expect(addToOutbox(item('h2', 'guest_hang'))).resolves.toBe(true);
    expect(stored('guest_hang')).toEqual(['h1', 'h2']);
  });

  it('补传期间新记下的不被快照盖掉，这一轮传完快照后接着传', async () => {
    await addToOutbox(item('a1'));
    let release!: () => void;
    const held = new Promise<void>(resolve => {
      release = resolve;
    });
    mockFetch.mockImplementation(async url => {
      if (url === '/api/learning/exercise/record') await held;
      return ok;
    });
    const flushing = flushOutbox('guest_a');
    await new Promise(resolve => setTimeout(resolve, 0));
    await addToOutbox(item('a2'));
    release();
    await expect(flushing).resolves.toBe('done');
    expect(sentRecords()).toEqual(['a1', 'a2']);
    expect(stored()).toEqual([]);
  });

  it('别的身份留下的队列：只清放太久的，当前身份的不动', async () => {
    const old = Date.now() - 31 * 24 * 3600 * 1000;
    await addToOutbox({ ...item('b-old', 'guest_b', 's-b-old'), savedAt: old });
    await addToOutbox(item('b-new', 'guest_b'));
    await addToOutbox({ ...item('c-old', 'guest_c'), savedAt: old });
    await addToOutbox({ ...item('a-old'), savedAt: old });
    await pruneOtherOutboxes('guest_a');
    expect(stored('guest_b')).toEqual(['b-new']);
    expect(mockStore.has('answerOutbox:guest_c')).toBe(false);
    expect(stored()).toEqual(['a-old']);
  });

  it('补传存上的记下答复：练习页那边同一条再发时照它算', async () => {
    await addToOutbox(item('a1'));
    await flushOutbox('guest_a');
    expect(recordOutcome('guest_a', 'a1')).toBe('saved');
    expect(recordOutcome('guest_a', 'zz')).toBeUndefined();
  });

  it('补传读不出本机存储时如实告诉调用方', async () => {
    await addToOutbox(item('a1'));
    mockReadFails = 1;
    await expect(flushOutbox('guest_a')).resolves.toBe('unreadable');
    expect(stored()).toEqual(['a1']);
  });

  it('注册前补传：正在补传的等它完，期间新记下的也传完才算传完', async () => {
    await addToOutbox(item('a1'));
    let release!: () => void;
    const held = new Promise<void>(resolve => {
      release = resolve;
    });
    let firstRecord = true;
    mockFetch.mockImplementation(async url => {
      if (url === '/api/learning/exercise/record' && firstRecord) {
        firstRecord = false;
        await held;
      }
      return ok;
    });
    void flushOutbox('guest_a');
    await new Promise(resolve => setTimeout(resolve, 0));
    await addToOutbox(item('a2'));
    const draining = drainOutbox('guest_a');
    release();
    await expect(draining).resolves.toBe('done');
    expect(sentRecords()).toEqual(['a1', 'a2']);
    expect(stored()).toEqual([]);
  });

  it('注册前补传断在半路：告诉调用方没传完', async () => {
    await addToOutbox(item('a1'));
    mockFetch.mockResolvedValue({ ok: false, status: 503, json: async () => ({}) } as any);
    await expect(drainOutbox('guest_a')).resolves.toBe('stopped');
    expect(stored()).toEqual(['a1']);
  });

  it('访客注册后剩下的作答改记到新账号名下，请求体里的身份一并改掉', async () => {
    await addToOutbox({ ...item('a1'), sessionStart: { sessionId: 's1', userId: 'guest_a' }, record: { sessionId: 's1', userId: 'guest_a', attemptId: 'a1', questionId: 'q1' } });
    await addToOutbox(item('a2'));
    await expect(moveOutbox('guest_a', 'user_9')).resolves.toBe(true);
    expect(mockStore.has('answerOutbox:guest_a')).toBe(false);
    const moved = JSON.parse(mockStore.get('answerOutbox:user_9')!) as OutboxItem[];
    expect(moved.map(i => i.attemptId)).toEqual(['a1', 'a2']);
    expect(moved.every(i => i.owner === 'user_9' && i.sessionStart.userId === 'user_9' && i.record.userId === 'user_9')).toBe(true);
    // 用新账号登录后照常补传
    mockActiveUserId = 'user_9';
    await expect(flushOutbox('user_9')).resolves.toBe('done');
    expect(sentRecords()).toEqual(['a1', 'a2']);
  });

  it('请求体内部对不上的（作答编号、会话号不一致）也当坏项隔离', async () => {
    const bad = { ...item('a1'), record: { sessionId: 'other', attemptId: 'a1', questionId: 'q1' } };
    mockStore.set('answerOutbox:guest_a', JSON.stringify([bad, item('a2')]));
    await flushOutbox('guest_a');
    expect(sentRecords()).toEqual(['a2']);
  });

  it('已存上的不被后到的拒收改掉', () => {
    noteRecordOutcome('guest_a', 'x1', 'saved');
    noteRecordOutcome('guest_a', 'x1', 'rejected');
    expect(recordOutcome('guest_a', 'x1')).toBe('saved');
  });

  it('建会话被明确拒收：这一节的作答按拒收处理、不再发，别的会话照常传', async () => {
    await addToOutbox(item('a1', 'guest_a', 's-bad'));
    await addToOutbox(item('a2', 'guest_a', 's-bad'));
    await addToOutbox(item('a3', 'guest_a', 's-good'));
    mockFetch.mockImplementation(async (url, init) => {
      if (url === '/api/learning/session/start' && JSON.parse(String(init?.body)).sessionId === 's-bad') {
        return { ok: false, status: 403, json: async () => ({ success: false, code: 'PERMISSION_DENIED' }) } as any;
      }
      return ok;
    });
    await expect(flushOutbox('guest_a')).resolves.toBe('done');
    expect(sentRecords()).toEqual(['a3']);
    expect(recordOutcome('guest_a', 'a1')).toBe('rejected');
    expect(recordOutcome('guest_a', 'a2')).toBe('rejected');
    expect(stored()).toEqual([]);
  });

  it('建会话回 200 但没建成（success 不是 true）：停下，不发作答', async () => {
    await addToOutbox(item('a1'));
    mockFetch.mockImplementation(async url =>
      url === '/api/learning/session/start' ? ({ ok: true, status: 200, json: async () => ({ success: false }) } as any) : ok);
    await expect(flushOutbox('guest_a')).resolves.toBe('stopped');
    expect(sentRecords()).toEqual([]);
    expect(stored()).toEqual(['a1']);
  });

  it('注册交接期间普通补传不发，注册流程自己的补传照常', async () => {
    await addToOutbox(item('a1'));
    const release = holdOutbox('guest_a');
    await expect(flushOutbox('guest_a')).resolves.toBe('stopped');
    expect(mockFetch).not.toHaveBeenCalled();
    await expect(drainOutbox('guest_a')).resolves.toBe('done');
    expect(sentRecords()).toEqual(['a1']);
    release();
  });

  it('交接开始时正在跑的普通补传停在下一条之前', async () => {
    await addToOutbox(item('a1'));
    await addToOutbox(item('a2'));
    let release!: () => void;
    const held = new Promise<void>(resolve => {
      release = resolve;
    });
    let first = true;
    mockFetch.mockImplementation(async url => {
      if (url === '/api/learning/exercise/record' && first) {
        first = false;
        await held;
      }
      return ok;
    });
    const running = flushOutbox('guest_a');
    await new Promise(resolve => setTimeout(resolve, 0));
    const endHold = holdOutbox('guest_a');
    release();
    await expect(running).resolves.toBe('stopped');
    expect(sentRecords()).toEqual(['a1']);
    expect(stored()).toEqual(['a2']);
    endHold();
  });

  it('注册前补传有总时限：到点就返回没传完（不等在途的请求），补传之后不再发新的', async () => {
    await addToOutbox(item('a1'));
    await addToOutbox(item('a2'));
    mockFetch.mockImplementation(async url => {
      if (url === '/api/learning/exercise/record') await new Promise(resolve => setTimeout(resolve, 60));
      return ok;
    });
    const startedAt = Date.now();
    await expect(drainOutbox('guest_a', 15)).resolves.toBe('stopped');
    expect(Date.now() - startedAt).toBeLessThan(50);
    // 在途的那条照常传完，过了时限的下一条不发
    await expect(flushOutbox('guest_a')).resolves.toBe('stopped');
    expect(sentRecords()).toEqual(['a1']);
    expect(stored()).toEqual(['a2']);
  });

  it('交接开始后才回来的拒收不删（不一定是真拒收），留着', async () => {
    await addToOutbox(item('a1'));
    let release!: () => void;
    const held = new Promise<void>(resolve => {
      release = resolve;
    });
    mockFetch.mockImplementation(async url => {
      if (url === '/api/learning/exercise/record') {
        await held;
        return { ok: false, status: 403, json: async () => ({ success: false, code: 'PERMISSION_DENIED' }) } as any;
      }
      return ok;
    });
    const running = flushOutbox('guest_a');
    await new Promise(resolve => setTimeout(resolve, 0));
    const endHold = holdOutbox('guest_a');
    release();
    await expect(running).resolves.toBe('stopped');
    expect(stored()).toEqual(['a1']);
    expect(recordOutcome('guest_a', 'a1')).toBeUndefined();
    endHold();
  });

  it('挪给新账号失败（存储出错）留着待办，下次启动接着挪', async () => {
    await addToOutbox(item('a1'));
    // 记下待办成功，读旧队列失败
    mockReadFails = 1;
    await expect(moveOutbox('guest_a', 'user_9')).resolves.toBe(false);
    expect(mockStore.get('answerOutboxMove:guest_a')).toBe('user_9');
    expect(stored()).toEqual(['a1']);
    await resumeOutboxMoves();
    expect(mockStore.has('answerOutboxMove:guest_a')).toBe(false);
    expect(stored('user_9')).toEqual(['a1']);
    expect(stored()).toEqual([]);
  });

  it('上一轮补传已经建好的会话，下一轮不再重建（慢网下注册前补传不会每次都卡在建会话上）', async () => {
    await addToOutbox(item('a1'));
    mockFetch.mockImplementation(async url =>
      url === '/api/learning/exercise/record' ? ({ ok: false, status: 503, json: async () => ({}) } as any) : ok);
    await expect(flushOutbox('guest_a')).resolves.toBe('stopped');
    mockFetch.mockReset();
    mockFetch.mockResolvedValue(ok);
    await expect(flushOutbox('guest_a')).resolves.toBe('done');
    expect(mockFetch.mock.calls.map(([url]) => url)).toEqual(['/api/learning/exercise/record']);
  });

  it('存储能读不能写：作答都传上了但本机删不掉，注册前补传仍算传完（不挡注册）', async () => {
    await addToOutbox(item('a1'));
    await addToOutbox(item('a2'));
    mockWriteFails = 100;
    await expect(drainOutbox('guest_a')).resolves.toBe('done');
    expect(sentRecords()).toEqual(['a1', 'a2']);
    // 本机还留着（删不掉），但都有了服务器答复
    expect(stored()).toEqual(['a1', 'a2']);
    mockWriteFails = 0;
  });

  it('建会话过了注册时限才回来：会话照样记住；之后接着补传，不用再建，作答传完', async () => {
    await addToOutbox(item('a1'));
    mockFetch.mockImplementation(async url => {
      if (url === '/api/learning/session/start') await new Promise(resolve => setTimeout(resolve, 40));
      return ok;
    });
    await expect(drainOutbox('guest_a', 15)).resolves.toBe('stopped');
    // 注册页：不注册，交接结束后等这轮停下再接着传
    await expect(flushOutboxLater('guest_a')).resolves.toBe('done');
    const urls = mockFetch.mock.calls.map(([url]) => url);
    expect(urls.filter(url => url === '/api/learning/session/start')).toHaveLength(1);
    expect(sentRecords()).toEqual(['a1']);
    expect(stored()).toEqual([]);
  });

  it('启动时校验登录身份期间，后台补传先等着', async () => {
    await addToOutbox(item('a1'));
    let finish!: () => void;
    holdFlushesUntil(
      new Promise<void>(resolve => {
        finish = resolve;
      }),
      'guest_a'
    );
    const running = flushOutbox('guest_a');
    await new Promise(resolve => setTimeout(resolve, 10));
    expect(mockFetch).not.toHaveBeenCalled();
    finish();
    await expect(running).resolves.toBe('done');
    expect(sentRecords()).toEqual(['a1']);
  });

  it('只剩过期的、存储又写不进去：清不掉也不当读不出，注册前补传算传完', async () => {
    await addToOutbox({ ...item('old', 'guest_a', 's-old'), savedAt: Date.now() - 31 * 24 * 3600 * 1000 });
    mockWriteFails = 100;
    await expect(drainOutbox('guest_a')).resolves.toBe('done');
    expect(sentRecords()).toEqual([]);
    mockWriteFails = 0;
  });

  it('没确认过身份的账号收到 403：不当真拒收，留着；确认过以后才当真', async () => {
    mockActiveUserId = 'user_x';
    await addToOutbox(item('u1', 'user_x'));
    mockFetch.mockImplementation(async url =>
      url === '/api/learning/session/start'
        ? ({ ok: false, status: 403, json: async () => ({ success: false, code: 'PERMISSION_DENIED' }) } as any)
        : ok);
    expect(canTrustForbidden('user_x')).toBe(false);
    await expect(flushOutbox('user_x')).resolves.toBe('stopped');
    expect(stored('user_x')).toEqual(['u1']);
    markIdentityVerified('user_x');
    await expect(flushOutbox('user_x')).resolves.toBe('done');
    expect(stored('user_x')).toEqual([]);
    expect(recordOutcome('user_x', 'u1')).toBe('rejected');
  });

  it('网关、CDN 防护页回的 403、404（不是后端的 JSON）：不当拒收，留着，服务恢复后照常传', async () => {
    mockActiveUserId = 'guest_cdn';
    await addToOutbox(item('c1', 'guest_cdn'));
    let blocked = true;
    const htmlPage = (status: number) =>
      ({ ok: false, status, json: async () => { throw new SyntaxError('Unexpected token <'); } }) as any;
    mockFetch.mockImplementation(async url => {
      if (!blocked) return ok;
      return url === '/api/learning/session/start' ? htmlPage(403) : htmlPage(404);
    });
    await expect(flushOutbox('guest_cdn')).resolves.toBe('stopped');
    expect(stored('guest_cdn')).toEqual(['c1']);
    expect(recordOutcome('guest_cdn', 'c1')).toBeUndefined();
    blocked = false;
    await expect(flushOutbox('guest_cdn')).resolves.toBe('done');
    expect(stored('guest_cdn')).toEqual([]);
    expect(recordOutcome('guest_cdn', 'c1')).toBe('saved');
  });

  it('网关回的 JSON 403（success:false，但不是后端的错误码）：不当拒收，留着', async () => {
    mockActiveUserId = 'guest_gw';
    await addToOutbox(item('g1', 'guest_gw'));
    mockFetch.mockImplementation(async url =>
      url === '/api/learning/session/start'
        ? ({ ok: false, status: 403, json: async () => ({ success: false, error: 'Access denied' }) } as any)
        : ok);
    await expect(flushOutbox('guest_gw')).resolves.toBe('stopped');
    expect(stored('guest_gw')).toEqual(['g1']);
    expect(isAppRejection(403, { success: false, code: 'PERMISSION_DENIED' }, 'start')).toBe(true);
    expect(isAppRejection(403, { success: false, code: 'PERMISSION_DENIED' }, 'record')).toBe(true);
    expect(isAppRejection(404, { success: false, code: 'SESSION_NOT_FOUND' }, 'record')).toBe(true);
    expect(isAppRejection(404, { success: false, code: 'SESSION_NOT_FOUND' }, 'start')).toBe(false);
    expect(isAppRejection(404, { success: false, error: 'Not Found' }, 'record')).toBe(false);
    expect(isAppRejection(400, { success: false, error: 'sessionId is required' }, 'record')).toBe(true);
    expect(isAppRejection(400, { success: false, error: 'Bad request' }, 'start')).toBe(false);
    expect(isAppRejection(400, { success: false }, 'record')).toBe(false);
    expect(isAppRejection(400, { success: false, code: 'BAD_REQUEST', error: 'Invalid request' }, 'record')).toBe(false);
    // 网关的 405、413、422 之类，哪怕是同样结构的 JSON，也不算
    expect(isAppRejection(413, { success: false, error: 'Request too large' }, 'record')).toBe(false);
    expect(isAppRejection(405, { success: false, error: 'Method not allowed' }, 'record')).toBe(false);
  });

  it('访客的 403 照常当真（访客只认访客 ID）', () => {
    expect(canTrustForbidden('guest_a')).toBe(true);
  });

  it('启动校验只挡那个账号：别的身份照常补传', async () => {
    holdFlushesUntil(new Promise(() => {}), 'user_stuck');
    await addToOutbox(item('a1'));
    await expect(flushOutbox('guest_a')).resolves.toBe('done');
    expect(sentRecords()).toEqual(['a1']);
  });

  it('删号后清掉这个账号的待传作答、坏内容备份、挪给它的待办；别的身份不动', async () => {
    await addToOutbox(item('u1', 'user_del'));
    await addToOutbox(item('b1', 'guest_b'));
    mockStore.set('answerOutbox:user_del:corrupt:1', 'x');
    mockStore.set('answerOutboxMove:guest_old', 'user_del');
    mockStore.set('answerOutboxMove:guest_other', 'user_keep');
    await clearOutbox('user_del');
    expect(mockStore.has('answerOutbox:user_del')).toBe(false);
    expect(mockStore.has('answerOutbox:user_del:corrupt:1')).toBe(false);
    expect(mockStore.has('answerOutboxMove:guest_old')).toBe(false);
    expect(mockStore.get('answerOutboxMove:guest_other')).toBe('user_keep');
    expect(stored('guest_b')).toEqual(['b1']);
  });
});
