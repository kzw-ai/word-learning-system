// 网页版 src/lib/pinyinLine.ts 的移植，改动两边要一起改
const PUNCTUATION: Record<string, string> = { '，': ',', '、': ',', '。': '.', '！': '!', '？': '?', '；': ';', '：': ':' };

const TONES: Record<string, string> = { a: 'āáǎà', e: 'ēéěè', i: 'īíǐì', o: 'ōóǒò', u: 'ūúǔù', ü: 'ǖǘǚǜ' };

/** 素材里有些字的拼音写成数字声调（zhi1、de5）：换成带调号的，轻声不标 */
export const toneMarks = (raw: string | null | undefined): string =>
  (raw ?? '').replace(/([a-zü:]+)([1-5])/g, (_, letters: string, tone: string) => {
    const syllable = letters.replace(/u:|v/g, 'ü');
    if (tone === '5') return syllable;
    // 调号标在 a、e 上；ou 标在 o 上；其余标在最后一个元音上
    const at = [syllable.search(/[ae]/), syllable.indexOf('ou'), syllable.search(/[iouü][^iouü]*$/)].find(i => i >= 0);
    if (at === undefined) return syllable;
    return syllable.slice(0, at) + TONES[syllable[at]][Number(tone) - 1] + syllable.slice(at + 1);
  });

/**
 * 例句拼音行的显示。素材是「汉字/拼音」一词一段（「对/duì  ， 我/wǒ」「22/èrshí'èr 个/gè」「，其实/qíshí」）：
 * 汉字上一行已经有了，只留斜杠后面的拼音，词之间的空格保留分词。拼音按西文排版：中文标点换成西文标点，
 * 贴住前一个音节；引号、书名号贴住里面的词。只换中文全角标点：半角的「.」「:」可能在数字里（20.5、8:30）。
 * phrase：搭配不是句子，句首不大写
 */
export const pinyinLine = (raw: string | null | undefined, phrase = false): string => {
  const line = (raw ?? '')
    .replace(/[^\s/，、。！？；：“”‘’《》（）]+\//g, '')
    .replace(/\s*([，、。！？；：])\s*/g, (_, mark: string) => `${PUNCTUATION[mark]} `)
    .replace(/\s+([”’》）])/g, '$1')
    .replace(/([“‘《（])\s+/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
  // 每句开头大写，同教材的拼音课文
  return phrase ? line : line.replace(/(^|[.!?][”’]? )([“‘《]?)([a-zà-ǜ])/g, (_, before: string, quote: string, letter: string) => before + quote + letter.toUpperCase());
};
