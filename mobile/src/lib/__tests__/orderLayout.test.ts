// 连词成句的词块排在哪：放得下、不重叠、横线对得上、窄屏和大字号缩到一行放得下
import { flow, orderPlan, rowsHeight, splitTile, tileSizes, tileWidth } from '../exercise/orderLayout';

const PHONES = [
  { name: 'iPhone SE 1', width: 320, short: true, narrow: true, roomy: false },
  { name: '360 宽', width: 360, short: true, narrow: false, roomy: false },
  { name: 'iPhone 15', width: 393, short: false, narrow: false, roomy: false },
  { name: 'Pro Max', width: 430, short: false, narrow: false, roomy: true },
];
// 教材里没有的句子，自己编的：最长的词块、六块、拼音比字宽
const SENTENCES = [
  { tiles: ['爷爷', '七十岁了，', '身体', '还', '很好。'], pinyin: ['yéye', 'qīshí suì le', 'shēntǐ', 'hái', 'hěn hǎo'] },
  { tiles: ['他们', '去旅游的时候', '住在', '这家', '小', '酒店。'], pinyin: ['tāmen', 'qù lǚyóu de shíhou', 'zhù zài', 'zhè jiā', 'xiǎo', 'jiǔdiàn'] },
  { tiles: ['我', '想', '去', '中国。'], pinyin: ['wǒ', 'xiǎng', 'qù', 'Zhōngguó'] },
];
const SCALES = [1, 1.15, 1.5];

const plan = (sentence: (typeof SENTENCES)[number], phone: (typeof PHONES)[number], scale: number, placed: number[]) => {
  const pad = phone.short ? 16 : 20;
  const bankRoom = phone.width - 40;
  const lineRoom = bankRoom - pad * 2;
  const sizes = tileSizes(sentence.tiles, sentence.pinyin, lineRoom, phone, scale);
  return { sizes, lineRoom, bankRoom, ...orderPlan({ right: sentence.tiles, rightPinyin: sentence.pinyin, tiles: sentence.tiles, pinyin: sentence.pinyin, placed, lineRoom, bankRoom, sizes }) };
};

describe.each(PHONES)('$name', phone => {
  test.each(SCALES)('系统字号 %s 倍：词块不出界、不重叠，排好的都落在横线上', scale => {
    for (const sentence of SENTENCES) {
      const orders = [sentence.tiles.map((_, i) => i), sentence.tiles.map((_, i) => i).reverse()];
      for (const placed of orders) {
        const { widths, line, bank, rows, sizes, lineRoom, bankRoom } = plan(sentence, phone, scale, placed);
        const boxes = [
          line.map((spot, i) => ({ ...spot, width: widths[placed[i]], room: lineRoom })),
          bank.map((spot, i) => ({ ...spot, width: widths[i], room: bankRoom })),
        ];
        boxes.forEach(list => list.forEach((box, i) => {
          expect(box.left).toBeGreaterThanOrEqual(0);
          expect(box.left + box.width).toBeLessThanOrEqual(box.room + 0.01);
          list.slice(i + 1).filter(other => other.top === box.top).forEach(other => expect(other.left).toBeGreaterThanOrEqual(box.left + box.width + 8));
        }));
        // 横线按行画：第几行就在第几条线上面，最后一行不超过留好的高度
        line.forEach(({ top }) => expect(top % (sizes.height + sizes.rowGap)).toBe(0));
        expect(Math.max(...line.map(({ top }) => top)) + sizes.height).toBeLessThanOrEqual(rowsHeight(rows, sizes.height, sizes.rowGap));
      }
    }
  });
});

test('一开始就按整句留好几行：放词块时下面的不往下跳', () => {
  const phone = PHONES[0];
  const [sentence] = SENTENCES;
  const all = plan(sentence, phone, 1, [0, 1, 2, 3, 4]);
  expect(all.rows).toBeGreaterThan(1);
  expect(plan(sentence, phone, 1, []).rows).toBe(all.rows);
  expect(plan(sentence, phone, 1, [0]).rows).toBe(all.rows);
});

test('从中间拿走：原处的空位照那一块那么宽，后面的不动', () => {
  const phone = PHONES[2];
  const [, , sentence] = SENTENCES;
  const { sizes, line, lineRoom, bankRoom, widths } = plan(sentence, phone, 1, [0, 1, 2]);
  const gapped = orderPlan({ right: sentence.tiles, rightPinyin: sentence.pinyin, tiles: sentence.tiles, pinyin: sentence.pinyin, placed: [0, { gap: 1 }, 2], lineRoom, bankRoom, sizes });
  expect(gapped.line).toEqual(line);
  expect(widths[1]).toBeGreaterThan(30);
});

test('最宽的一块比一行还宽：字、拼音、词块一起缩，标点右边空着的半格不算', () => {
  const tiles = ['去旅游的时候，'];
  const small = tileSizes(tiles, undefined, 130, PHONES[0], 1.5);
  expect(tileWidth(tiles[0], '', small)).toBeLessThanOrEqual(131);
  expect(small.height).toBeLessThan(46 * 1.5);
  expect(splitTile('两个，')).toEqual(['两个', '，']);
  expect(splitTile('很')).toEqual(['很', '']);
  expect(tileWidth('好，', '', tileSizes(['好，'], undefined, 300, PHONES[2], 1))).toBeLessThan(tileWidth('好的', '', tileSizes(['好的'], undefined, 300, PHONES[2], 1)));
});

test('折行：放得下就在一行，一行居中', () => {
  expect(flow([50, 50, 50], 110, 10, 40)).toEqual({ spots: [{ left: 0, top: 0 }, { left: 60, top: 0 }, { left: 0, top: 40 }], rows: 2 });
  expect(flow([50, 50], 130, 10, 40, true).spots).toEqual([{ left: 10, top: 0 }, { left: 70, top: 0 }]);
  expect(flow([], 100, 10, 40)).toEqual({ spots: [], rows: 0 });
  expect(rowsHeight(0, 50, 10)).toBe(0);
  expect(rowsHeight(3, 50, 10)).toBe(170);
});
