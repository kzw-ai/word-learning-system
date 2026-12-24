import { splitHan } from '../Text';

const parts = (text: string) => splitHan(text).map(part => (part.han ? `[${part.text}]` : part.text)).join('');

describe('一行文字里的汉字分出来', () => {
  it('英文里夹的词', () => {
    expect(parts('Continue 顺利')).toBe('Continue [顺利]');
    expect(parts('顺利 in a sentence')).toBe('[顺利] in a sentence');
    expect(parts('Reviews first, then back to 顺利.')).toBe('Reviews first, then back to [顺利].');
  });

  it('没有汉字的原样一段，拼音不算汉字', () => {
    expect(splitHan('nǚ’ér')).toEqual([{ text: 'nǚ’ér', han: false }]);
    expect(splitHan('')).toEqual([{ text: '', han: false }]);
  });

  it('全角标点、字之间的零宽字符跟着汉字走，数字不跟', () => {
    expect(parts('真没想到，找工作\u2060这么顺利。')).toBe('[真没想到，找工作\u2060这么顺利。]');
    expect(parts('他买了3本书')).toBe('[他买了]3[本书]');
  });

  it('引号：中文句子里的跟汉字走，英文句子里引着一个词的不跟', () => {
    expect(parts('他说：“好”')).toBe('[他说：“好”]');
    expect(parts('the word “顺利” means')).toBe('the word “[顺利]” means');
  });
});
