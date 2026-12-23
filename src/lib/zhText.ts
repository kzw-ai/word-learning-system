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
  Array.from(seg.segment(text)).forEach(({ segment }) => {
    const word = HANZI_WORD.test(segment);
    const last = runs[runs.length - 1];
    if (word || !last || last.word) runs.push({ text: segment, word });
    else last.text += segment;
  });
  return runs;
};
