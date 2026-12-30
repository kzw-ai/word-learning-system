// 打字作答：打出汉字来没有，比对以前怎么统一写法。单独一个文件：不带手写判分要的那几份字表
const HAS_HANZI = /[\u3400-\u9fff]/;
/** 拉丁字母，带声调的也算（sheng、shēng） */
const HAS_LATIN = /[a-z\u00c0-\u024f]/i;

/** 答案是汉字，打的却只有拼音，或者汉字里还夹着拼音（「sheng生」）：还没打出字来，不算一次作答 */
export const needsHanzi = (typed: string, correctAnswer: string): boolean =>
  Boolean(typed.trim()) && HAS_HANZI.test(correctAnswer) && (!HAS_HANZI.test(typed) || HAS_LATIN.test(typed));

/**
 * 归一化作答后再比对：去首尾空白、全角转半角、英文统一小写。
 * 只吸收输入法差异，不放宽正确性判定。
 */
export const normaliseAnswer = (value: string): string =>
  value
    .trim()
    .replace(/[！-～]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0))
    .replace(/\u3000/g, ' ')
    .toLowerCase();
