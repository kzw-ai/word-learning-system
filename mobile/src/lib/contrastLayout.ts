// 源文件：src/lib/contrastLayout.ts（网页版）的移植，改动两边要一起改
import type { MarkedLine } from './contrastText';

/**
 * 辨析页把整段讲解排得好读：说明文字和例子分开，错的和对的上下对照，两个词的搭配左右对照。
 * 素材的写法固定（75 对都查过）；拆不开的照原样当一段话显示，不丢内容。和 contrastText.ts 一样，网页和 App 各有一份
 */

/** 说明里的一个例子：「适合做老师 (be suited to be a teacher)」「使用眼睛看 ✗」。right 为空：原文没标对错 */
export interface Example {
  chinese: string;
  english?: string;
  right?: boolean;
}

const HANZI = '\\u3400-\\u9fff';
const ZH = `[${HANZI}][${HANZI}…，、。？！?]*`;
const GLOSS = '\\((?:[^()]|\\([^()]*\\))*\\)';
// 一个例子至少带对错号或英文意思，光秃秃的中文（「Use it with 就」）是说明的一部分
const ITEM = `(?:${ZH}\\s*[✓✗](?:\\s*${GLOSS})?|${ZH}\\s*${GLOSS})`;
const LIST = `${ITEM}(?:(?:,?\\s+(?:(?:and|or|but)\\s+)?|\\s+/\\s+)${ITEM})*`;

const parseList = (text: string): Example[] =>
  Array.from(text.matchAll(new RegExp(`(${ZH})\\s*([✓✗])?\\s*(${GLOSS})?`, 'g'))).map(([, chinese, mark, gloss]) => ({
    chinese,
    english: gloss?.slice(1, -1),
    right: mark ? mark === '✓' : undefined
  }));

/** 中文中间的省略写成「…」：素材里有的是三个英文句点，贴在字的底边上 */
export const ellipsis = (text: string): string =>
  text.replace(/([\u3400-\u9fff])\.{3}/g, '$1…').replace(/\.{3}(?=[\u3400-\u9fff])/g, '…');

/** 说明的一行拆成文字和例子：冒号后面、到句子结束都是例子的，单独拿出来一条一条排 */
export const splitPoint = (line: string): (string | Example[])[] => {
  const parts: (string | Example[])[] = [];
  let from = 0;
  Array.from(line.matchAll(new RegExp(`:\\s*(${LIST})(?:\\.(?=\\s|$)|(?=\\s*$))`, 'g'))).forEach(m => {
    const at = m.index ?? 0;
    parts.push(line.slice(from, at + 1).trim(), parseList(m[1]));
    from = at + m[0].length;
  });
  const rest = line.slice(from).trim();
  return rest ? [...parts, rest] : parts;
};

/** 一条常见错误：什么时候、不要这样说、要这样说 */
export interface Mistake {
  when?: string;
  wrong: Example[];
  right: Example[];
  /** 错在哪里 */
  note?: string;
}

/**
 * 「For “X suits Y”, don’t say 特别合适这个工作 ✗. Say 特别适合这个工作 ✓ (especially suits this job). 为什么」，
 * 或者「After 长得, don’t use 是: 长得是 ✗. Say 长得像 ✓ (look alike).」
 */
export const parseMistake = (line: string): Mistake | null => {
  const m = new RegExp(`^(?:·\\s*)?(?:(?:(.+?),?\\s+)?[Dd]on[’']t (?:say|write|use)|(.+?):)\\s+(${LIST})\\.\\s+(?:Say|Write|Use) (${LIST})(?:\\.\\s+(.+)|\\.)?$`).exec(line);
  if (!m) return null;
  const wrong = parseList(m[3]);
  const right = parseList(m[4]);
  if (!wrong.every(item => item.right === false) || !right.every(item => item.right)) return null;
  return { when: m[1] ?? m[2], wrong, right, note: m[5] };
};

/** 「为什么会混」分成原因和常见错误两块 */
export const splitReason = (text: string | null | undefined): { why: string[]; mistakes: string[] } => {
  const all = (text ?? '').split('\n').map(line => line.trim()).filter(Boolean);
  const at = all.findIndex(line => /^Common mistakes?[:：]$/.test(line));
  return at < 0 ? { why: all, mistakes: [] } : { why: all.slice(0, at), mistakes: all.slice(at + 1) };
};

/** 句子里这两个词在哪里：[开始, 结束, 第几个词]。一个词包含另一个时（只、只有）先认长的 */
export const findWords = (text: string, words: string[]): [number, number, number][] => {
  const known = words.filter(Boolean);
  if (known.length === 0) return [];
  const pattern = new RegExp([...known].sort((a, b) => b.length - a.length).join('|'), 'g');
  return Array.from(text.matchAll(pattern)).map(({ 0: word, index = 0 }) => [index, index + word.length, words.indexOf(word)]);
};

/** 一行两条搭配，分别用这两个词的：第一个词的排在左边。不是一边一个的（一行三条，两条是同一个词）返回 null */
export const alignPhrases = (row: MarkedLine[], words: string[]): [MarkedLine, MarkedLine] | null => {
  if (row.length !== 2) return null;
  const [a, b] = row.map(phrase => findWords(phrase.chinese, words)[0]?.[2]);
  if (a === 0 && b === 1) return [row[0], row[1]];
  return a === 1 && b === 0 ? [row[1], row[0]] : null;
};
