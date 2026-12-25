/** 原文里的括号注释：绝大多数是「（三级）」这类等级，个别是「（量词）」「（没有 二级）」，都不显示（同 App） */
const NOTE = /（[^）]*）/g;
/** 原文用空格分词（「改变 不（一级） 了」），去掉注释后中文之间的空格也去掉 */
const CJK_SPACE = /([㐀-鿿])\s+(?=[㐀-鿿])/g;

/** 搭配原文变成显示和朗读用的文字：「改变 不（一级） 了」→「改变不了」 */
export const cleanCollocation = (text: string) => text.replace(NOTE, '').replace(CJK_SPACE, '$1').trim();

/**
 * 一条搭配按目标词拆开：「容易（三级） 发生」→「容易」「发生」，目标词以外挨着的并成一块。
 * 原文按空格分好了词，先按它认目标词：「用 信用卡」里只有前面那个「用」是；没有分词的（「生活方便了」）直接找。
 * 不含目标词的整条一块
 */
export const splitCollocation = (text: string, target: string): { text: string; target: boolean }[] => {
  const words = text.replace(NOTE, '').split(/\s+/).filter(Boolean);
  if (target && words.includes(target)) {
    const parts: { text: string; target: boolean }[] = [];
    words.forEach(word => {
      const last = parts[parts.length - 1];
      if (word === target || !last || last.target) parts.push({ text: word, target: word === target });
      else last.text = cleanCollocation(`${last.text} ${word}`);
    });
    return parts;
  }
  const clean = cleanCollocation(text);
  if (!target || !clean.includes(target)) return [{ text: clean, target: false }];
  return clean.split(target).flatMap((part, i) => [
    ...(i > 0 ? [{ text: target, target: true }] : []),
    ...(part.trim() ? [{ text: part.trim(), target: false }] : []),
  ]);
};
