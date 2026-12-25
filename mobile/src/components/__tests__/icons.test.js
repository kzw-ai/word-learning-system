// 安卓的图标是字体里的一个字：编号和 expo-symbols 自己的表对一遍，用到的一个不缺
/* global jest, test, expect */
import fs from 'fs';
import path from 'path';
import { ICONS, SHAPES } from '../Icon';
import { GLYPHS, ICON_FONT } from '../SystemIcon.android';

jest.mock('expo-symbols', () => ({ SymbolView: () => null }));
jest.mock('react-native-svg', () => ({ __esModule: true, default: 'Svg', Circle: 'Circle', Path: 'Path' }));

const table = JSON.parse(fs.readFileSync(path.join(path.dirname(require.resolve('expo-symbols/package.json')), 'src/android/symbols.json'), 'utf8'));

test('用到的图标都有编号，编号和字体的表一致', () => {
  const used = Object.entries(ICONS).filter(([name]) => !SHAPES[name]).map(([, { android }]) => android);
  expect(used.filter(name => GLYPHS[name] === undefined)).toEqual([]);
  expect(Object.entries(GLYPHS).filter(([name, code]) => table[name] !== code)).toEqual([]);
});

test('图标字体和界面字体一起加载', () => {
  expect(Object.keys(ICON_FONT)).toEqual(['MaterialSymbols_400Regular']);
});
