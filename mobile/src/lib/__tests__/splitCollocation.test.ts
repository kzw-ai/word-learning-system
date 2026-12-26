import { splitCollocation } from '../../components/CollocationText';

const show = (text: string, target: string) => splitCollocation(text, target).map(part => (part.target ? `[${part.text}]` : part.text)).join(' ');

test('搭配按目标词拆开：分好词的先按词认，藏在别的词里的不算', () => {
  expect(show('用 信用卡', '用')).toBe('[用] 信用卡');
  expect(show('照 照片', '照')).toBe('[照] 照片');
  expect(show('问 问题', '问')).toBe('[问] 问题');
  expect(show('容易（三级） 发生', '发生')).toBe('容易 [发生]');
  expect(show('环境 很 好', '环境')).toBe('[环境] 很好');
});

test('没有分词的直接找；没有目标词的整条一块', () => {
  expect(show('生活方便了', '方便')).toBe('生活 [方便] 了');
  expect(show('一 杯 水', '茶')).toBe('一杯水');
  expect(show('一杯水', '')).toBe('一杯水');
});
