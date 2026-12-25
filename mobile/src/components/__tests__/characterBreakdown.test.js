// 词页的逐字拆解：一行两块时拼音放不下就一行一块，拼音不从中间断开（gōn / g）
/* global jest, test, expect */
import { pinyinFitsInPairs } from '../WordBlocks';

jest.mock('@react-native-async-storage/async-storage', () => ({ __esModule: true, default: { getItem: async () => null } }));
jest.mock('@/components/AudioPlayer', () => ({ __esModule: true, default: () => null }));
jest.mock('@/components/StrokeOrderAnimation', () => ({ __esModule: true, default: () => null }));
jest.mock('react-native-svg', () => ({ __esModule: true, default: 'Svg', Line: 'Line', Path: 'Path', Circle: 'Circle' }));

test.each([
  [360, ['gāo', 'sù', 'gōng', 'lù'], false],
  [360, ['nǔ', 'lì'], true],
  [375, ['shī', 'wàng'], false],
  [375, ['gāo', 'xìng'], true],
  [390, ['yáng', 'guāng'], false],
  [390, ['shī', 'wàng'], true],
  [390, ['qíng', 'kuàng'], false],
  [390, ['jīng', 'cháng'], true],
  [402, ['chuāng', 'hu'], false],
  [412, ['chuāng', 'hu'], true],
  [440, ['chuāng', 'hu'], true],
])('%d 宽，%j：两块一行 %s', (width, pinyins, fits) => {
  expect(pinyinFitsInPairs(pinyins, width, 1)).toBe(fits);
});

test('数字标的声调按带调号的算', () => {
  expect(pinyinFitsInPairs(['mian4', 'bao1'], 390, 1)).toBe(pinyinFitsInPairs(['miàn', 'bāo'], 390, 1));
});
