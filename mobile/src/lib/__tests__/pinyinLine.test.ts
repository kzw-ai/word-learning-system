import { pinyinLine, toneMarks } from '../pinyinLine';

describe('pinyinLine', () => {
  it('只留拼音，标点换成西文、贴住前一个音节', () => {
    expect(pinyinLine('对/duì  ， 我/wǒ 得/děi 努力/nǔlì 。')).toBe('Duì, wǒ děi nǔlì.');
    expect(pinyinLine("他/tā 有/yǒu 22/èrshí'èr 个/gè 。")).toBe("Tā yǒu èrshí'èr gè.");
  });

  it('标点和后面的词写在一起时，标点不能跟着汉字一起丢', () => {
    expect(pinyinLine('好/hǎo ，其实/qíshí 不/bù 难/nán')).toBe('Hǎo, qíshí bù nán');
  });

  it('引号、书名号贴住里面的词', () => {
    expect(pinyinLine('他/tā 说/shuō ： “ 好/hǎo ” 。')).toBe('Tā shuō: “hǎo”.');
    expect(pinyinLine('看/kàn 《 家/jiā 》')).toBe('Kàn 《jiā》');
  });

  it('每一句开头大写', () => {
    expect(pinyinLine('你/nǐ 好/hǎo ！ 再见/zàijiàn 。')).toBe('Nǐ hǎo! Zàijiàn.');
  });

  it('搭配不是句子，开头不大写', () => {
    expect(pinyinLine('事情/shìqing 发生/fāshēng', true)).toBe('shìqing fāshēng');
    expect(pinyinLine('因为/yīnwèi X ，所以/suǒyǐ X', true)).toBe('yīnwèi X, suǒyǐ X');
  });

  it('半角标点是数字的一部分，不动', () => {
    expect(pinyinLine('8:30 见/jiàn')).toBe('8:30 jiàn');
  });
});

describe('toneMarks', () => {
  it('数字声调换成调号，标在该标的元音上', () => {
    expect(['zhi1', 'hao3', 'dou1', 'liu2', 'gui4', 'nu:3', 'lv4', 'xue2'].map(toneMarks)).toEqual([
      'zhī',
      'hǎo',
      'dōu',
      'liú',
      'guì',
      'nǚ',
      'lǜ',
      'xué',
    ]);
  });

  it('轻声不标，本来就带调号的不动', () => {
    expect(toneMarks('de5')).toBe('de');
    expect(toneMarks('qíngkuàng')).toBe('qíngkuàng');
    expect(toneMarks(undefined)).toBe('');
  });
});
