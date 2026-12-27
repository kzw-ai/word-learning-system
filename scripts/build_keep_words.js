#!/usr/bin/env node
/**
 * 折行时浏览器自带的分词会拆开的一到四级词（src/lib/keepWords.json，用法见 src/lib/zhText.ts）。
 *   node scripts/build_keep_words.js <词库副本.db>
 * 词库里的例句都有分好词的拼音行，拿它当标准：浏览器在哪句里把词库里的词拆开了，就把这个词列进来；单独一个词就会拆的也列，
 * 例句里三四个字的（画画儿、火车站）也列。
 * over 是和名单里的词首尾相接的词，两边都说得通时以浏览器分的为准。最后照同一套规则重跑全部例句，列出改正了几处、改坏了几处。
 * 换了词表、例句以后重跑。
 */
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const db = process.argv[2];
if (!db) {
  console.error('用法：node scripts/build_keep_words.js <词库副本.db>');
  process.exit(2);
}
const OUT = path.join(__dirname, '../src/lib/keepWords.json');
const HANZI = /^[\u3400-\u9fff]{2,4}$/;
const rows = sql => JSON.parse(execFileSync('sqlite3', ['-json', `file:${db}?mode=ro`, sql], { maxBuffer: 1 << 28 }).toString() || '[]');
const segmenter = new Intl.Segmenter('zh', { granularity: 'word' });

const words = new Set(rows("SELECT (SELECT group_concat(character, '') FROM (SELECT character FROM character WHERE word_id = w.id ORDER BY id)) h FROM word w WHERE hsk_level IS NOT NULL").map(row => row.h).filter(word => HANZI.test(word)));
const sentences = rows('SELECT DISTINCT sentence s, pinyin p FROM example').map(({ s, p }) => ({ s, truth: (p || '').split(/\s+/).map(part => part.split('/')[0]) })).filter(({ s, truth }) => truth.join('') === s.replace(/\s/g, '') && !/\s/.test(s));

const cutsOf = pieces => {
  let at = 0;
  return new Set(pieces.map(piece => (at += piece.length)));
};
const native = text => Array.from(segmenter.segment(text), ({ segment }) => segment);
/** 分好词的句子里，哪些词库里的词被拆开了 */
const broken = (truth, cuts) => {
  let at = 0;
  return truth.filter(word => {
    const from = at;
    at += word.length;
    return words.has(word) && Array.from({ length: word.length - 1 }, (_, i) => from + 1 + i).some(cut => cuts.has(cut));
  });
};

const keep = new Set([...words].filter(word => native(word).length > 1));
sentences.forEach(({ s, truth }) => broken(truth, cutsOf(native(s))).forEach(word => keep.add(word)));
// 例句里分成一个词、词表里没有的三四个字的也算（画画儿、火车站、睡不着）；两个字的多半是「这张」「两个」，折在中间不要紧
sentences.forEach(({ truth }) => truth.filter(word => HANZI.test(word) && word.length > 2 && !/[一二三四五六七八九十]{2}|[千万]/.test(word)).forEach(word => { if (native(word).length > 1) keep.add(word); }));
const touches = (a, b) => Array.from({ length: Math.min(a.length, b.length) - 1 }, (_, i) => i + 1).some(n => a.slice(-n) === b.slice(0, n) || b.slice(-n) === a.slice(0, n));
const over = [...words].filter(word => !keep.has(word) && native(word).length === 1 && [...keep].some(other => touches(word, other)));
const sorted = list => [...list].sort((a, b) => a.localeCompare(b, 'zh'));
fs.writeFileSync(OUT, `${JSON.stringify({ keep: sorted(keep), over: sorted(over) })}\n`);

require.extensions['.ts'] = (module, file) => module._compile(require('typescript').transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { module: 'commonjs', target: 'es2020', esModuleInterop: true } }).outputText, file);
const { splitWords } = require('../src/lib/zhText.ts');
let before = 0;
let after = 0;
const worse = [];
sentences.forEach(({ s, truth }) => {
  const old = broken(truth, cutsOf(native(s)));
  // splitWords 把不是词的连成一段，段里照样能折：只看词的边界，段里的每个字之间都算能折
  const cuts = new Set();
  let at = 0;
  splitWords(s).forEach(({ text, word }) => {
    if (!word) for (let i = 1; i < text.length; i += 1) cuts.add(at + i);
    cuts.add(at += text.length);
  });
  const now = broken(truth, cuts);
  before += old.length;
  after += now.length;
  now.filter(word => !old.includes(word)).forEach(word => worse.push(`${word}：${s}`));
});
console.log(`名单 ${keep.size} 个，相接的 ${over.length} 个；${sentences.length} 句例句里拆开的词 ${before} 处 → ${after} 处，比以前多拆开的 ${worse.length} 处`);
worse.forEach(line => console.log(`  ${line}`));
