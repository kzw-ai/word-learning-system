import { glue, glueWords, keepWords } from '../zhText';

const J = '\u2060';

describe('折行时不拆开词', () => {
  it('按例句的拼音素材粘住每个词，单字、标点不动，去掉零宽字符还是原文', () => {
    const text = '我对历史很感兴趣。';
    const shown = keepWords(text, '我/wǒ 对/duì 历史/lìshǐ 很/hěn 感兴趣/gǎnxìngqù 。/。');
    expect(shown).toBe(`我对历${J}史很感${J}兴${J}趣。`);
    expect(shown.split(J).join('')).toBe(text);
  });

  it('素材和句子对不上的词跳过，后面的照常；没有素材就是原文', () => {
    expect(keepWords('他喜欢音乐', '他/tā 爱好/àihào 音乐/yīnyuè')).toBe(`他喜欢音${J}乐`);
    expect(keepWords('他喜欢音乐')).toBe('他喜欢音乐');
  });

  it('辨析讲解里夹的中文：八个字以内的一段整个不拆，更长的至少两个词自己不拆开', () => {
    expect(glueWords('it goes with 影响, 身体.', ['考虑', '想'])).toBe(`it goes with 影${J}响, 身${J}体.`);
    expect(glueWords('关于我来说 is wrong', [])).toBe(`关${J}于${J}我${J}来${J}说 is wrong`);
    expect(glueWords('应该选择发生不用发现', ['发生', '发现'])).toBe(`应该选择发${J}生不用发${J}现`);
    expect(glueWords('得 and 地', ['得', null])).toBe('得 and 地');
    expect(glue('师傅')).toBe(`师${J}傅`);
  });
});
