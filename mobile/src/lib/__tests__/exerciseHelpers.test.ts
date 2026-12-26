/* eslint-disable import/first -- jest.mock 必须在 import 之前 */
// 练习和复习共用的几个小规则：收短英文、滚到露全、选项多高、词块上的拼音多大、认不认识这种题
jest.mock('@/lib/storage', () => ({ getLocalWithRetry: async () => null, setLocalWithRetry: async () => undefined }));
jest.mock('@react-native-async-storage/async-storage', () => ({ __esModule: true, default: { getItem: async () => null, setItem: async () => undefined } }));
jest.mock('react-native-reanimated', () => ({ __esModule: true, default: { View: 'View' }, ZoomIn: {} }));
jest.mock('@/components/AudioPlayer', () => ({ __esModule: true, default: () => null }));
jest.mock('@/context/LearningSessionContext', () => ({ useNoteUserActivity: () => () => undefined }));

import { optionHeight } from '@/components/exercise/OptionGrid';
import { scrollToShow } from '@/components/exercise/useShowWhole';
import { pinyinSize } from '@/components/PhraseTiles';
import { isAnswerable } from '../exercise/answerable';
import { shownMeanings } from '../exercise/gloss';
import { latinWidth } from '../textWidth';
import type { PracticeQuestion } from '../types';

test('一条释义放不下：从最后一条起去掉，只剩第一条再去括号', () => {
  const text = 'to think (mistakenly); to assume; to believe';
  expect([0, 1, 2, 3].map(cuts => shownMeanings(text, cuts).shown.join('; '))).toEqual([
    'to think (mistakenly); to assume; to believe', 'to think (mistakenly); to assume', 'to think (mistakenly)', 'to think',
  ]);
  expect([0, 1, 2, 3].map(cuts => shownMeanings(text, cuts).canCut)).toEqual([true, true, true, false]);
  expect([0, 1, 2].map(cuts => shownMeanings(text, cuts).extra)).toEqual([false, false, true]);
});

test('几个词性：先去各词性后面的，每个词性的头一个意思最后才去', () => {
  const face = ['side; surface', 'noodles; flour'];
  expect([0, 1, 2, 3].map(cuts => shownMeanings(face, cuts).shown.join('; '))).toEqual(['side; surface; noodles; flour', 'side; surface; noodles', 'side; noodles', 'side']);
  expect(shownMeanings('', 0)).toEqual({ shown: [''], canCut: false, extra: true });
});

test('滚到露全：放得下不滚，差一点滚到刚好露出来，差得远（大字号）从头看', () => {
  expect(scrollToShow(200, 196, 420)).toBe(0);
  expect(scrollToShow(260, 196, 420)).toBe(44);
  expect(scrollToShow(420, 196, 420)).toBe(0);
});

test('选项多高：三、四级的照旧，补部件的矮一点；用手点的不小于 56', () => {
  const screen = (usable: number) => ({ usable, short: usable <= 700 });
  expect([548, 600, 647, 700, 759, 852].map(usable => optionHeight(screen(usable), false))).toEqual([56, 56, 56, 72, 60, 100]);
  expect([548, 647, 700, 759, 820].map(usable => optionHeight(screen(usable), true))).toEqual([56, 56, 65, 60, 80]);
});

test('词块上的拼音：平常 17，一行排不下才缩', () => {
  expect(pinyinSize(['kàn', ''], [80, 116], 310, 17)).toBe(17);
  const long = ['zhuāngshuāng', 'chuáng'];
  const size = pinyinSize(long, [80, 80], 240, 34);
  expect(size).toBeLessThan(34);
  expect(long.reduce((sum, item) => sum + Math.max(80, latinWidth(item) * size), 6)).toBeLessThanOrEqual(240);
});

test('认不认识这种题：以后服务器加的、少了内容的都不收', () => {
  const question = (type: string, more: object = {}) => ({ id: '1', type, question: '', options: [], correctAnswer: '', ...more }) as unknown as PracticeQuestion;
  expect(['definition', 'collocation', 'choose_word', 'fill_word', 'meaning'].map(type => isAnswerable(question(type)))).toEqual([true, true, true, true, true]);
  expect(['listen', 'part', 'order', 'dialogue'].map(type => isAnswerable(question(type)))).toEqual([false, false, false, false]);
  expect([isAnswerable(question('listen', { audio: 'a.mp3' })), isAnswerable(question('part', { part: {} })), isAnswerable(question('order', { order: {} }))]).toEqual([true, true, true]);
});
