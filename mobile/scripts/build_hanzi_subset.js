#!/usr/bin/env node
// 把词库里所有字的笔画数据打包进 App（没打包的字要联网取，断网就写不了字），
// 生成 mobile/src/lib/hanziIndex.ts（char → require 静态索引）。
// 与网页版 scripts/copy_hanzi_data.js 同源：笔画数据按文鼎公众许可（Arphic Public License）分发。
//
// 用法：node scripts/build_hanzi_subset.js [网页仓库的位置] [词库文件]
//   默认用 word-app-rn 旁边的「word learning system」，和里面的词库 words_extended.db（论文词库的字只在这里）。
//   需要那里的 public/hanzi-data（网页构建时生成）、批次素材 data/learning_materials/hsk3、hsk4、hsk12，
//   和 data/character_parts.json（有讲解的字）。只取里面有哪些字，素材的内容不进 App。
//   词库、一二级的题、同音字表和形近字名单（src/lib/exercise/homophones.json、lookAlikes.json）更新以后要重跑。已经打包的字不会去掉。
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const MOBILE = path.resolve(__dirname, '..');
const WEB = path.resolve(process.argv[2] || process.env.WEB_REPO || path.join(MOBILE, '../../word learning system'));
const HANZI_SRC = path.join(WEB, 'public/hanzi-data');
const DB = path.resolve(process.argv[3] || path.join(WEB, 'words_extended.db'));
const DEST = path.join(MOBILE, 'assets/hanzi-data');
const INDEX = path.join(MOBILE, 'src/lib/hanziIndex.ts');

for (const needed of [HANZI_SRC, DB]) {
  if (!fs.existsSync(needed)) {
    console.error(`找不到 ${needed}，没有改动任何文件`);
    process.exit(1);
  }
}

const isHanzi = ch => /^\p{Script=Han}$/u.test(ch);
const chars = new Set();
const add = text => {
  for (const ch of text || '') if (isHanzi(ch)) chars.add(ch);
};

fs.mkdirSync(DEST, { recursive: true });
for (const name of fs.readdirSync(DEST)) if (name.endsWith('.json')) add(name.slice(0, -5));
const before = chars.size;

for (const level of ['hsk3', 'hsk4', 'hsk12']) {
  const dir = path.join(WEB, 'data/learning_materials', level);
  if (!fs.existsSync(dir)) {
    console.warn(`没有 ${dir}，只按词库里的字打包`);
    continue;
  }
  for (const name of fs.readdirSync(dir).filter(n => n.endsWith('.json'))) {
    const data = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'));
    // hsk12 里别的文件是按字、按词记的，下面另外取
    for (const w of Array.isArray(data.words) ? data.words : []) {
      add(w.hanzi);
      for (const c of w.characters || []) add(c.character);
    }
  }
}

// 一、二级：有讲解的字（部件画在整个字里，不用部件自己的笔画），看拼音写字和补部件要画的字，写错时拿来比的同音字
const readJson = file => {
  if (fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, 'utf8'));
  console.warn(`没有 ${file}，里面的字没算进来`);
  return {};
};
for (const character of Object.keys(readJson(path.join(WEB, 'data/character_parts.json')).characters || {})) add(character);
for (const { glyph, part } of Object.values(readJson(path.join(WEB, 'data/learning_materials/hsk12/词的题目.json')).words || {})) {
  if (glyph) add(glyph.char);
  if (part) for (const { char } of [part, ...part.options]) add(char);
}
for (const group of Object.values(readJson(path.join(MOBILE, 'src/lib/exercise/homophones.json')))) for (const [character] of group) add(character);
// 写字题判对以后要比的形近字（「体+7」的「体」），断网也要判得出来。四个等级都有
for (const [answer, alike] of Object.entries(readJson(path.join(MOBILE, 'src/lib/exercise/lookAlikes.json')).pairs || {})) add(answer + alike);

add(execFileSync('sqlite3', ['-readonly', DB, 'SELECT DISTINCT character FROM character'], { encoding: 'utf8' }));

const bundled = [];
const missing = [];
for (const ch of [...chars].sort()) {
  const target = path.join(DEST, `${ch}.json`);
  if (!fs.existsSync(target)) {
    const src = path.join(HANZI_SRC, `${ch}.json`);
    if (!fs.existsSync(src)) {
      missing.push(ch);
      continue;
    }
    fs.copyFileSync(src, target);
  }
  bundled.push(ch);
}

const lines = bundled.map(ch => `  '${ch}': require('../../assets/hanzi-data/${ch}.json'),`);
fs.writeFileSync(
  INDEX,
  `// 自动生成，勿手改。由 scripts/build_hanzi_subset.js 生成。
import type { CharacterData } from './handwriting';

export const bundledHanzi: Record<string, CharacterData> = {
${lines.join('\n')}
};
`
);

console.log(`打包 ${bundled.length} 个字，新增 ${bundled.length - before} 个`);
if (missing.length) console.warn(`没有笔画数据的字：${missing.join('')}`);
