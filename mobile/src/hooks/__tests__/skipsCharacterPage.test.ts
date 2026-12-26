/* eslint-disable import/first -- jest.mock 必须在 import 之前 */
jest.mock('expo-router', () => ({ usePathname: jest.fn(), useRouter: jest.fn() }));
jest.mock('@/context/LearningSessionContext', () => ({ useLearningSession: jest.fn() }));

import { hasNoCharacterPage, isSingleCharacter, skipsCharacterPage } from '../useLearningNavigation';

const plain = {};
const noted = { note: '人 is a person walking.' };
const parts = { parts: [{ part: '亻' }] };

test('三、四级照旧：单字词跳过字页，两个字的不跳', () => {
  expect([isSingleCharacter({ characters: [plain] }), skipsCharacterPage({ characters: [plain] })]).toEqual([true, true]);
  expect(skipsCharacterPage({ characters: [plain, plain] })).toBe(false);
  // 词还没取到、没有拆字素材的不算
  expect([skipsCharacterPage(null), skipsCharacterPage({}), skipsCharacterPage({ characters: [] })]).toEqual([false, false, false]);
});

test('一、二级的单字词有部件或讲解：有字页', () => {
  expect([noted, parts].map(character => skipsCharacterPage({ characters: [character] }))).toEqual([false, false]);
  expect(hasNoCharacterPage({ characters: [{ parts: [], note: '' }] })).toBe(true);
});

test('每个字都学过了：学的时候跳过，复习看讲解时照旧给他看', () => {
  const word = { characters: [{ ...noted, known: true }, { ...parts, known: true }] };
  expect([skipsCharacterPage(word), hasNoCharacterPage(word)]).toEqual([true, false]);
  expect(skipsCharacterPage({ characters: [{ ...noted, known: true }, noted] })).toBe(false);
});
