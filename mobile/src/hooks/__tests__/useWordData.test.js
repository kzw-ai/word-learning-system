// 取过的词跟着身份走：哪些字学过了（characters[].known）是这个人的，换了人不能把上一个人的给下一个人看
/* global jest, test, expect, beforeEach */
const mockWho = { id: 'guest_a' };
jest.mock('@/lib/authHeaders', () => ({ getActiveAuthUserId: () => mockWho.id }));
jest.mock('@/context/LearningContext', () => ({ useLearningContext: () => ({ userId: mockWho.id }) }));
const mockAsked = [];
jest.mock('@/lib/apiClient', () => ({
  fetchWord: id => new Promise((resolve, reject) => { mockAsked.push({ id, as: mockWho.id, resolve, reject }); }),
}));

const React = require('react');
const { createRoot } = require('test-renderer');

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
let hook;
beforeEach(() => {
  mockWho.id = 'guest_a';
  mockAsked.length = 0;
  jest.isolateModules(() => {
    // isolateModules 会另给一份 React，和画的这份对不上
    jest.doMock('react', () => React);
    hook = require('../useWordData');
  });
});

const wordOf = (id, known) => ({ id, characters: [{ character: '你', known }] });
const mount = async wordId => {
  const seen = {};
  const renders = [];
  let force;
  const Page = ({ id }) => {
    const [, set] = React.useState(0);
    force = () => set(n => n + 1);
    Object.assign(seen, hook.useWordData({ initialWordId: id }));
    renders.push(seen.word?.characters[0].known);
    return null;
  };
  const root = createRoot();
  await React.act(async () => { root.render(React.createElement(Page, { id: wordId })); });
  return { seen, renders, again: () => React.act(async () => force()), unmount: () => React.act(async () => root.unmount()) };
};
const answer = (at, word) => React.act(async () => { mockAsked[at].resolve(word); });

test('同一个人：换一步先用手里这份，后台照样重取', async () => {
  const first = await mount(1);
  expect([first.seen.word, first.seen.loading]).toEqual([null, true]);
  await answer(0, wordOf(1, false));
  expect([first.seen.word.characters[0].known, first.seen.loading]).toEqual([false, false]);
  await first.unmount();
  const next = await mount(1);
  expect([next.renders[0], next.seen.loading, mockAsked.length]).toEqual([false, false, 2]);
});

test('换了人、还是同一个词：旧的一帧都不给，重新取', async () => {
  const page = await mount(1);
  await answer(0, wordOf(1, true));
  expect(page.seen.word.characters[0].known).toBe(true);
  page.renders.length = 0;
  mockWho.id = 'u1';
  await page.again();
  expect([page.renders.includes(true), page.seen.word, page.seen.loading]).toEqual([false, null, true]);
  expect(mockAsked[1]).toMatchObject({ id: 1, as: 'u1' });
  await answer(1, wordOf(1, false));
  expect(page.seen.word.characters[0].known).toBe(false);
});

test('先取着的词：等的时候换了人，取回来的不留', async () => {
  const early = hook.prefetchWord(2);
  mockWho.id = 'u1';
  await answer(0, wordOf(2, true));
  await early;
  const page = await mount(2);
  expect([page.renders[0], page.seen.loading]).toEqual([undefined, true]);
});
