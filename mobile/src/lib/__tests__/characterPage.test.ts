import { characterNote, characterTitle } from '../characterPage';
import type { WordCharacter } from '../types';

jest.mock('@/context/LearningSessionContext', () => ({}));
jest.mock('expo-router', () => ({}));

const of = (hanzi: string, more: Partial<WordCharacter> = {}, known = '') => ({
  hanzi, characters: Array.from(hanzi, character => ({ character, pinyin: '', definition: '', audio: '', ...more, known: known.includes(character) })),
});
const NOTED = { note: '…' };
const plain = (text: string) => text.replace(/\u00a0/g, ' ');

test('大标题：单字词、叠字词写单数，没有字表的词只写 Characters', () => {
  expect(characterTitle(of('请', NOTED))).toBe('The character 请');
  expect(characterTitle(of('妈妈', NOTED))).toBe('The character in 妈妈');
  expect(characterTitle(of('你好', NOTED))).toBe('Characters in 你好');
  // 三、四级的叠字词两块都放，照旧
  expect(characterTitle(of('刚刚'))).toBe('Characters in 刚刚');
  expect(characterTitle({ hanzi: 'Word', characters: [] })).toBe('Characters');
  expect(characterTitle(null)).toBe('Characters');
});

test('标题下面：三、四级照旧；一、二级只在有学过的字时说', () => {
  expect(characterNote(of('顺利'))).toBe('Watch how each one is written.');
  expect(characterNote(of('你好', NOTED))).toBe('');
  expect(plain(characterNote(of('你好', NOTED, '你')))).toBe('You already know 你. Tap it to look again.');
  expect(plain(characterNote(of('出租车', NOTED, '出车')))).toBe('You already know 出 and 车. Tap one to look again.');
  expect(plain(characterNote(of('公共汽车', NOTED, '公汽车')))).toBe('You already know 公, 汽 and 车. Tap one to look again.');
  // 第二句连着，放不下时整句换行
  expect(characterNote(of('你好', NOTED, '你'))).toContain('. Tap\u00a0it\u00a0to\u00a0look\u00a0again.');
  expect(characterNote(null)).toBe('');
});
