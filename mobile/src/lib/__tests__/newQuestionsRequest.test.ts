/* eslint-disable import/first -- jest.mock 必须在 import 之前 */
// 取题时告诉后端这个 App 画得出哪几种新题（lib/exercise/drawable.ts）、现在方不方便听
jest.mock('../exercise/drawable', () => ({ DRAWABLE: [] }));
const mockAsked: string[] = [];
jest.mock('../fetchWithTimeout', () => ({
  fetchWithTimeout: async (url: string) => {
    mockAsked.push(url.replace(/^https?:\/\/[^/]+/, ''));
    return { ok: true, status: 200, json: async () => ({ success: true, data: url.includes('/round') ? [] : { questions: [] } }) };
  },
}));
jest.mock('../authHeaders', () => ({
  getAuthHeaders: async () => ({}), getAuthEpoch: () => 0, notifyIfUnauthorized: () => undefined, getActiveAuthUserId: () => 'guest_a', isAuthTransitioning: () => false,
}));
jest.mock('../authClient', () => ({ authenticatedFetch: jest.fn() }));
jest.mock('../storage', () => ({ getLocal: async () => null, setLocal: async () => undefined }));

import { fetchWordExercises } from '../apiClient';
import { DRAWABLE } from '../exercise/drawable';
import { reviewApi } from '../reviewRound/api';

const drawable = DRAWABLE as string[];

const ask = async (quiet = false) => {
  mockAsked.length = 0;
  await fetchWordExercises(7, { limit: 5, options: 4, quiet });
  await reviewApi.round('guest_a', [1, 2], true, quiet);
  return mockAsked;
};

afterEach(() => { drawable.length = 0; });

test('界面还画不出来：不说认得，请求和旧版一样，后端就按旧版给题', async () => {
  expect(await ask()).toEqual(['/api/learning/word/7/exercises?limit=5&options=4', '/api/review/user/guest_a/round?words=1,2&extras=1']);
});

test('画得出来以后：练习说认得三种，混合复习说认得补部件、连词成句（听音本来就有）', async () => {
  drawable.push('listen', 'part', 'order');
  expect(await ask()).toEqual([
    '/api/learning/word/7/exercises?can=listen%2Cpart%2Corder&limit=5&options=4',
    '/api/review/user/guest_a/round?words=1,2&extras=1&can=part,order',
  ]);
});

test('说过现在不方便听：两处都带上，不出听音题', async () => {
  drawable.push('listen', 'part', 'order');
  expect(await ask(true)).toEqual([
    '/api/learning/word/7/exercises?can=listen%2Cpart%2Corder&limit=5&options=4&quiet=1',
    '/api/review/user/guest_a/round?words=1,2&extras=1&can=part,order&quiet=1',
  ]);
});
