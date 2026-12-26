/* eslint-disable import/first -- jest.mock 必须在 import 之前 */
jest.mock('expo-crypto', () => ({ getRandomValues: (values: Uint8Array) => values }));
jest.mock('@react-native-async-storage/async-storage', () => ({}));
jest.mock('../storage', () => ({
  getLocalWithRetry: () => Promise.resolve(null),
  setLocalWithRetry: () => Promise.resolve(true),
}));
jest.mock('../apiClient', () => ({ saveHskLevel: jest.fn() }));
jest.mock('../authHeaders', () => ({ getActiveAuthUserId: () => 'u1', isAuthTransitioning: () => false }));

import type { ChosenLevel } from '../chosenLevel';
import { getLevelState, type LevelState } from '../levelStore';
import { hasLevel, levelToSave, levelToSettle, startLevel, unsavedLevel, type StartInput } from '../startLevel';
import type { DashboardData, Level } from '../types';

const GUEST = 'guest_aaaaaaaaaaaaaaaa';
type Stats = DashboardData['overallProgress'];
const row = (words: number) => ({ words, studied: 0 });
/** 这台设备上选过几级 */
let chosen: ChosenLevel | null = null;
/** 有一、二级的新后端，什么都没学过的人 */
const stats = (more: Partial<Stats> = {}): Stats => ({
  studiedWords: 0, levelChosen: false, hskLevel: 4, levels: { 1: row(300), 2: row(197), 3: row(300), 4: row(600) }, ...more,
} as unknown as Stats);
const state = (more: Partial<LevelState> = {}): LevelState => ({ ...getLevelState('nobody'), ...more });
/** 第一次打开、什么都查清了的访客 */
const input = (more: Partial<StartInput> = {}): StartInput => ({
  userId: GUEST, saved: 4, levelKnown: true, stats: stats(), chosen, seen: false, loaded: true, returning: false, isNewLearner: true, provenNew: true, looked: true, ...more,
});
const chose = (userId: string, level: Level, saved = true) => { chosen = { userId, level, saved }; };
/** 开头要显示、要存的一起看 */
const start = (facts: StartInput, unsaved = false) => {
  const found = startLevel(facts);
  return { level: found.level, undecided: found.undecided, unsure: found.unsure, pending: found.pending, save: levelToSave(facts, found), settle: levelToSettle(facts, found, unsaved) };
};

beforeEach(() => { chosen = null; });

describe('从几级学起', () => {
  it('第一次打开的访客：按一级显示，认出是新来的就存成一级', () => {
    expect(start(input())).toEqual({ level: 1, undecided: true, unsure: true, pending: false, save: 1, settle: 1 });
    // 统计还没取回来：先按一级显示，还不存
    expect(start(input({ stats: null, levelKnown: false, isNewLearner: false, provenNew: false, looked: false }))).toMatchObject({ level: 1, undecided: true, save: null, settle: null });
  });

  it('选过的、看过开头说明的：不再替他定', () => {
    chose(GUEST, 3);
    expect(start(input({ saved: 3 }))).toEqual({ level: 3, undecided: false, unsure: false, pending: false, save: null, settle: null });
    chosen = null;
    expect(start(input({ seen: true }))).toMatchObject({ level: 4, undecided: false, save: null, settle: null });
  });

  it('学过的人不动：升级上来的老用户还是四级', () => {
    const old = input({ returning: true, isNewLearner: false, provenNew: false, stats: stats({ studiedWords: 30 }) });
    expect(start(old)).toEqual({ level: 4, undecided: false, unsure: false, pending: false, save: null, settle: null });
  });

  it('账号：先按一级显示，等他答了、跳过了再存，不能一打开就改', () => {
    const account = input({ userId: 'u1' });
    expect(start(account)).toMatchObject({ level: 1, undecided: true, save: null, settle: 1 });
    // 服务器上选过（网页上选的）：照服务器的
    expect(start(input({ userId: 'u1', stats: stats({ levelChosen: true, hskLevel: 4 }) }))).toMatchObject({ level: 4, undecided: false, save: null, settle: null });
    expect(start(input({ userId: 'u1', saved: 2, stats: stats({ levelChosen: true, hskLevel: 2 }) }))).toMatchObject({ level: 2, undecided: false });
  });

  it('访客时答完才登录、账号没选过：照访客时答的，看过说明的马上存', () => {
    chose(GUEST, 2);
    expect(start(input({ userId: 'u1', seen: true }))).toEqual({ level: 2, undecided: false, unsure: true, pending: true, save: 2, settle: 2 });
    expect(start(input({ userId: 'u1', seen: false }))).toMatchObject({ level: 2, pending: true, save: null, settle: 2 });
    // 账号自己选过、学过词的不改
    expect(start(input({ userId: 'u1', seen: true, saved: 3, stats: stats({ levelChosen: true, hskLevel: 3 }) }))).toMatchObject({ level: 3, pending: false, save: null });
    expect(start(input({ userId: 'u1', seen: true, returning: true, isNewLearner: false, provenNew: false }))).toMatchObject({ level: 4, pending: false, save: null, settle: null });
  });

  it('本机记着的还没读回来：不替他定，点了开始先等一等', () => {
    expect(start(input({ loaded: false }))).toEqual({ level: 4, undecided: false, unsure: true, pending: false, save: null, settle: null });
    expect(start(input({ loaded: false, returning: true })).unsure).toBe(false);
  });

  it('没有一、二级的旧后端：照旧按四级，不存一级', () => {
    const old = { ...stats(), levelChosen: undefined, levels: { 3: row(300), 4: row(600) } } as unknown as Stats;
    expect(start(input({ stats: old }))).toMatchObject({ level: 4, undecided: false, save: null, settle: null });
    // 新后端、一级还没导入
    expect(start(input({ stats: stats({ levels: { 1: row(0), 2: row(0), 3: row(300), 4: row(600) } }) }))).toMatchObject({ level: 4, save: null });
    expect([hasLevel(old, 1), hasLevel(old, 3), hasLevel(null, 1)]).toEqual([false, true, true]);
  });

  it('没存上的等级，点开始时再存一次', () => {
    chose(GUEST, 1, false);
    expect(start(input({ saved: 1 }), true).settle).toBe(1);
  });
});

describe('选过、没存上的等级', () => {
  it('没学过词的人，照本机记着的补存；学过的以服务器上的为准', () => {
    chose(GUEST, 1, false);
    expect(unsavedLevel(chosen, GUEST, stats(), state({ confirmed: null }))).toBe(1);
    expect(unsavedLevel(chosen, GUEST, stats({ studiedWords: 3 }), state({ confirmed: null }))).toBeNull();
    expect(unsavedLevel(chosen, GUEST, stats(), state({ confirmed: 1 }))).toBeNull();
    expect(unsavedLevel(chosen, GUEST, undefined, state())).toBeNull();
    expect(unsavedLevel(chosen, 'u1', stats(), state())).toBeNull();
  });

  it('存过的：访客也对一遍（名下清空过），账号不管（可能在别的设备上改过）', () => {
    chose(GUEST, 1);
    expect(unsavedLevel(chosen, GUEST, stats(), state({ confirmed: 4 }))).toBe(1);
    chose('u1', 1);
    expect(unsavedLevel(chosen, 'u1', stats(), state({ confirmed: 4 }))).toBeNull();
    chose('u1', 1, false);
    expect(unsavedLevel(chosen, 'u1', stats(), state({ confirmed: 4 }))).toBe(1);
  });

  it('后端没有那一级的词：不补存，不会一直存不上', () => {
    chose(GUEST, 1, false);
    expect(unsavedLevel(chosen, GUEST, stats({ levels: { 3: row(300), 4: row(600) } } as unknown as Partial<Stats>), state())).toBeNull();
  });
});
