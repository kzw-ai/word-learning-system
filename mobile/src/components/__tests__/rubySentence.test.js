// 注音句子：量好宽度以后一行放得下的小句并成一块、整句收窄；考的词另外画、不圈，留着拼音的位置（同网页 RubyText）。
// 宽度照字数算（一个汉字 20），真机上的样子要看截图
/* global jest, test, expect */
const mockWidth = node => (Array.isArray(node) ? node.reduce((sum, item) => sum + mockWidth(item), 0)
  : typeof node === 'string' ? Array.from(node).filter(char => /[\u3400-\u9fff，。？”“]/.test(char)).length * 20
    : node?.props ? mockWidth(node.props.children) : 0);
jest.mock('react-native', () => {
  const React = require('react');
  return {
    StyleSheet: { create: styles => styles },
    View: ({ ref, children, ...props }) => {
      React.useImperativeHandle(ref, () => ({ getBoundingClientRect: () => ({ width: mockWidth(children) }) }));
      return React.createElement('View', props, children);
    },
  };
});
jest.mock('@/theme', () => ({ GUTTER: 20, ios: {}, radius: {}, useScreenClass: () => ({ width: 390 }), useTextScale: () => 1 }));
jest.mock('@/components/PhraseTiles', () => ({ TARGET: { borderWidth: 1 } }));
jest.mock('@/components/Text', () => ({ __esModule: true, default: 'Text' }));

const React = require('react');
const { createRoot } = require('test-renderer');
const RubySentence = require('../RubySentence').default;

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const textOf = node => (typeof node === 'string' ? node : typeof node?.text === 'string' ? node.text : (node.children ?? []).map(textOf).join(''));
const hanzi = node => textOf(node).replace(/[^\u3400-\u9fff，。？”“_]/g, '');
const draw = async props => {
  const root = createRoot();
  await React.act(async () => { root.render(React.createElement(RubySentence, { size: 20, pinyinSize: 10, sentence: '', ...props })); });
  const box = root.container.children[0];
  return { box, blocks: box.children.map(hanzi), texts: box.queryAll(node => node.type === 'Text') };
};
const word = (zh, pinyin, more) => ({ zh, pinyin, ...more });

test('一行放得下的小句整块不拆，放不下的按词折', async () => {
  const words = [word('今天', 'jīntiān'), word('很', 'hěn'), word('冷，', 'lěng'), word('你', 'nǐ'), word('多', 'duō'), word('穿', 'chuān'), word('点儿。', 'diǎnr')];
  const wide = await draw({ words, room: 150 });
  expect(wide.blocks).toEqual(['今天很冷，', '你多穿点儿。']);
  expect(wide.box.props.style[1].maxWidth).toBeLessThanOrEqual(150);
  expect((await draw({ words, room: 118 })).blocks).toEqual(['今天很冷，', '你', '多', '穿', '点儿。']);
});

test('只有一小句：照常一个词一块；三、四级的例句圈出正在学的词', async () => {
  const { blocks, box } = await draw({ words: [word('我', 'wǒ'), word('明天', 'míngtiān', { target: true }), word('去。', 'qù')], room: 300 });
  expect(blocks).toEqual(['我', '明天', '去。']);
  expect(box.queryAll(node => [node.props.style].flat().some(style => style?.paddingHorizontal === 7)).length).toBe(1);
});

test('考的词由外面画，不圈；没写出来的拼音留着位置、看不见；引号往回收', async () => {
  const target = jest.fn((zh, font) => React.createElement('Slot', { zh, font }));
  const { box, texts } = await draw({ words: [word('他', 'tā'), word('没', '', { target: true, reserved: 'méi' }), word('车？”', 'chē')], target, targetEms: 0.4, room: 300, gap: 10, sentence: '他 blank 车' });
  expect(target).toHaveBeenCalledWith('没', 20);
  expect(box.queryAll(node => node.type === 'Slot').length).toBe(1);
  expect(box.queryAll(node => [node.props.style].flat().some(style => style?.paddingHorizontal === 7)).length).toBe(0);
  const styleOf = text => Object.assign({}, ...texts.find(node => textOf(node) === text).props.style.flat().filter(Boolean));
  expect(styleOf('méi').opacity).toBe(0);
  expect(styleOf('tā').opacity).toBeUndefined();
  expect(styleOf('”').marginLeft).toBe(-9);
  expect([box.props.accessibilityLabel, box.props.style[1].rowGap]).toEqual(['他 blank 车', 10]);
});
