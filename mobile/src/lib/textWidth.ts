/** 一个字母大约多宽，是字号的几倍：照 WordSans 500 字重量的，声调不影响宽度（同网页 WordBlocks 的 letterWidth） */
const letterWidth = (letter: string) => {
  if (/[iljtfr' ()\u00a0;,.]/.test(letter)) return /[tfr()]/.test(letter) ? 0.4 : 0.28;
  if (/[mw]/i.test(letter)) return 0.9;
  if (/[csz]/.test(letter)) return 0.51;
  return /[A-Z]/.test(letter) ? 0.7 : 0.61;
};

/** 英文、拼音排成一行大约多宽，是字号的几倍 */
export const latinWidth = (text: string): number =>
  Array.from(text.normalize('NFD').replace(/[\u0300-\u036f]/g, '')).reduce((sum, letter) => sum + letterWidth(letter), 0);
