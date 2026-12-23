/** 零宽不换行符：插在一个词的字与字之间，折行时这个词不会被拆成两半。看不见、不占宽度，读屏器不念 */
const JOINER = '\u2060';
const HANZI_WORD = /^[\u3400-\u9fff]{2,4}$/;

/** 一整个词粘在一起，不管几个字 */
export const glue = (word: string): string => Array.from(word).join(JOINER);

/**
 * 没有分词素材的文字（辨析讲解）：英文里夹的中文多是一两个词（「影响, 身体」「关于我来说」），八个字以内的一段整个不拆
 * （同网页 Phrases）；更长的至少正在学的这几个词不拆开
 */
export const glueWords = (text: string, words: (string | null | undefined)[]): string =>
  text.replace(/[\u3400-\u9fff…]*[\u3400-\u9fff][\u3400-\u9fff…]*/g, run =>
    run.length <= 8 ? glue(run) : words.reduce<string>((out, word) => (word && word.length > 1 ? out.split(word).join(glue(word)) : out), run),
  );

/**
 * 中文句子折行时不把词拆开（「售货 / 员」「非 / 常」）：学习者正在学怎么切词，断错了等于教错。
 * 网页用浏览器自带的分词；App 的 JS 引擎没有，用例句的拼音素材：「对/duì 我/wǒ」就是一词一段。
 * 只用来显示；朗读、判分、上报用原文
 */
export const keepWords = (text: string, segmentedPinyin?: string | null): string => {
  if (!segmentedPinyin) return text;
  const words = segmentedPinyin
    .split(/\s+/)
    .map(token => token.split('/')[0].replace(/^[^\u3400-\u9fff]+|[^\u3400-\u9fff]+$/g, ''))
    .filter(word => HANZI_WORD.test(word));
  let out = '';
  let at = 0;
  for (const word of words) {
    const found = text.indexOf(word, at);
    // 素材的分词和句子对不上（个别句子改过字）：这个词跳过，后面的照常
    if (found < 0) continue;
    out += text.slice(at, found) + glue(word);
    at = found + word.length;
  }
  return out + text.slice(at);
};
