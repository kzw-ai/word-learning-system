// 中文句子按小句断行（网页 components/ZhText.tsx 的 Clause、useClauses、Clauses，和 WordBlocks.tsx 的 RubyText）。
// 网页排出来再量，RN 里各块的宽度先量好（或算出来）再决定怎么分：这里只管怎么分，画的在 RubySentence、ZhFlow
import { glue, keepWords } from './zhText';

/** 一小句后面的标点。顿号不算：「苹果、香蕉」是一口气读的 */
export const CLAUSE_END = /[，。！？；：…][”’》）]?$/;

/** 一段中文按标点切成小句，标点跟着前面 */
export const splitClauses = (text: string): string[] =>
  text.match(/[^，。！？；：…]*[，。！？；：…]*[”’》）]*/g)?.filter(Boolean) ?? [text];

/** 分好词的句子（每个 run 是不拆开的几个词）按小句分段：标点跟在词后面，看每一组最后那个词 */
export const groupClauses = <T extends { zh: string }>(runs: T[][]): T[][][] =>
  runs.reduce<T[][][]>((all, run) => {
    const last = all[all.length - 1];
    if (last && !CLAUSE_END.test(last[last.length - 1].slice(-1)[0].zh)) last.push(run);
    else all.push([run]);
    return all;
  }, []);

/** 几小块连着排有多宽 */
export const blockWidth = (widths: number[], gap: number): number =>
  widths.reduce((sum, width) => sum + width, 0) + gap * Math.max(0, widths.length - 1);

/**
 * 折行时不拆开的一块一块：一小句一行放得下就整句一块、换到下一行时不从中间断开（初学者靠断句理解意思）；
 * 放不下的照常从词中间折，接着上一句往下排，不多占行数。只有一小句的不用管
 */
export const clauseBlocks = <T>(clauses: T[][], widthOf: (piece: T) => number, room: number, gap: number): T[][] =>
  clauses.flatMap(pieces =>
    (clauses.length > 1 && blockWidth(pieces.map(widthOf), gap) <= room ? [pieces] : pieces.map(piece => [piece])));

/**
 * 写在一个 Text 里的中文（小结里的句子、搭配页的例子；没标拼音的）：一行放得下的小句整段粘住，只在标点后面换行；
 * 放不下的照常按词折（见 zhText 的 keepWords）。room、size：有多宽可以用、现在的字号（已经跟着系统字号变过）。只用来显示
 */
export const keepClauses = (text: string, room: number, size: number, segmentedPinyin?: string | null): string => {
  const words = keepWords(text, segmentedPinyin);
  const clauses = splitClauses(words);
  if (clauses.length < 2) return words;
  return clauses.map(clause => {
    const plain = clause.replace(/\u2060/g, '');
    return Array.from(plain).length * size <= room ? glue(plain) : clause;
  }).join('');
};

/** 问号、叹号右边空着大半格，后面的引号往回收：「你见过雪吗？”」。返回标点和要往回收的引号（没有时为空） */
export const closeQuote = (marks: string): [marks: string, quote: string] => {
  const [, end, quote] = /^(.*[？！])([”’])$/.exec(marks) ?? [];
  return quote ? [end, quote] : [marks, ''];
};
