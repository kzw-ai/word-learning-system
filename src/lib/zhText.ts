import table from './keepWords.json';

const HANZI_WORD = /^[\u3400-\u9fff]{2,4}$/;

type Segmenter = { segment(text: string): Iterable<{ segment: string }> };
let segmenter: Segmenter | null | undefined;

/** 浏览器自带的分词（旧浏览器没有：照原样显示） */
const getSegmenter = (): Segmenter | null => {
  if (segmenter === undefined) {
    const Ctor = (Intl as unknown as { Segmenter?: new (locale: string, options: { granularity: 'word' }) => Segmenter }).Segmenter;
    try {
      segmenter = Ctor ? new Ctor('zh', { granularity: 'word' }) : null;
    } catch {
      segmenter = null;
    }
  }
  return segmenter;
};

// 浏览器会拆开的一到四级词（一点 / 儿、图书 / 馆、真好 / 看），名单由 scripts/build_keep_words.js 算好。
// over：和它们首尾相接的词（以后 / 来 里没有「后来」），碰上时以浏览器分的为准
const KEEP = new Set(table.keep);
const OVER = new Set(table.over);
const LONGEST = Math.max(0, ...table.keep.map(word => word.length));

/** 浏览器的分词，改正名单上的词；「们」跟着前面的词（同学们），后缀「儿」也是 */
const segments = (seg: Segmenter, text: string): string[] => {
  const cuts = new Set<number>([0]);
  let end = 0;
  Array.from(seg.segment(text)).forEach(({ segment }) => cuts.add(end += segment.length));
  const around = (at: number): string => {
    let from = at;
    let to = at;
    while (!cuts.has(from)) from -= 1;
    while (!cuts.has(to)) to += 1;
    return text.slice(from, to);
  };
  const inside = (from: number, to: number) => Array.from({ length: to - from - 1 }, (_, i) => from + 1 + i).filter(at => cuts.has(at));
  for (let at = 0; at < text.length; at += 1) {
    for (let size = Math.min(LONGEST, text.length - at); size > 1; size -= 1) {
      const split = KEEP.has(text.slice(at, at + size)) ? inside(at, at + size) : [];
      if (split.length > 0 && !OVER.has(around(at)) && !OVER.has(around(at + size))) {
        split.forEach(cut => cuts.delete(cut));
        cuts.add(at).add(at + size);
        at += size - 1;
        break;
      }
    }
    if (cuts.has(at) && /[\u3400-\u9fff]/.test(text[at - 1] ?? '') && (text[at] === '们' || (text[at] === '儿' && cuts.has(at + 1)))) cuts.delete(at);
  }
  const marks = Array.from(cuts).sort((a, b) => a - b);
  return marks.slice(1).map((to, i) => text.slice(marks[i], to));
};

/** 折行时不能拆开的一段（word），和别的文字 */
export interface TextRun {
  text: string;
  word: boolean;
}

/**
 * 中文句子折行时不把词拆开（「售货 / 员」「非 / 常」）：学习者正在学怎么切词，断错了等于教错。
 * 这里只切开，怎么显示见 components/ZhText.tsx。不往文字里插看不见的不换行符（以前这样做）：
 * 系统语音会把夹了它的多音字念错，双击选不中整个词，复制出去带着杂字符
 */
export const splitWords = (text: string): TextRun[] => {
  const seg = getSegmenter();
  if (!seg) return [{ text, word: false }];
  const runs: TextRun[] = [];
  segments(seg, text).forEach(segment => {
    const word = HANZI_WORD.test(segment);
    const last = runs[runs.length - 1];
    if (word || !last || last.word) runs.push({ text: segment, word });
    else last.text += segment;
  });
  return runs;
};
