#!/usr/bin/env node
// 生成「Third-party licenses」页（pages/licenses.tsx）的内容：素材（笔画、词典、照片、字体、图标）和网页用到的开源库，许可原文一字不改。
//   node scripts/build_licenses.js            生成 src/lib/licenses/ 下的两个文件（都提交进仓库）
//   node scripts/build_licenses.js --check    只核对和现在的来源是否一致，不一致退出 1
// 什么时候重跑：换了字体、照片（data/word_photos.json）、笔画数据，加了或升级了网页用到的库。
// materials.json 网页和 App 是同一份：这里生成以后，App 仓库跑 mobile/scripts/build_licenses.js 拷过去。
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const OUT = path.join(ROOT, 'src/lib/licenses');
const read = file => fs.readFileSync(path.join(ROOT, file), 'utf8');
const packageDir = name => path.dirname(require.resolve(`${name}/package.json`));
const licenseOf = name => {
  const dir = packageDir(name);
  const file = fs.readdirSync(dir).find(item => /^licen[cs]e(\.md|\.txt)?$/i.test(item));
  if (!file) throw new Error(`${name} 没有许可文件，要另外处理`);
  return fs.readFileSync(path.join(dir, file), 'utf8');
};

const { photos } = JSON.parse(read('data/word_photos.json'));
const credits = Object.entries(photos).filter(([, photo]) => !photo.ai).map(([word, { author, source, license }]) =>
  `${word}: ${author.replace(/^No machine-readable author provided\. (.+) assumed.*$/, '$1')}. ${/CC0/.test(license) ? 'CC0 1.0' : 'Public domain'}.\n${source}`);
const generated = Object.entries(photos).filter(([, photo]) => photo.ai).map(([word]) => word);

const materials = [
  {
    name: 'Character stroke data',
    license: 'Arphic Public License',
    about: [
      'Stroke order and handwriting checks use Hanzi Writer Data (github.com/chanind/hanzi-writer-data). It comes from the Make Me a Hanzi project and is based on fonts by Arphic Technology. The stroke files are unchanged.',
      // closeStrokes.json（App）、part_strokes.json、closeCharacters.json 都是从笔画数据里取的、算的：许可要求改过的写明怎么改、什么时候改的
      'In December 2026 we also made our own files from this data: the center lines of some characters, copied out for checking handwriting, and lists of which strokes form a part and which characters look alike. They are free to use under the same license: github.com/kzw-ai/zici-learn-chinese.',
    ],
    text: fs.readFileSync(path.join(packageDir('hanzi-writer-data'), 'ARPHICPL.TXT'), 'utf8'),
  },
  {
    name: 'CC-CEDICT dictionary',
    license: 'CC BY-SA 4.0',
    about: [
      'Many English definitions are based on CC-CEDICT, a free Chinese–English dictionary published by MDBG (mdbg.net/chinese/dictionary?page=cc-cedict). We shortened and rewrote them for learners.',
      'Definitions based on CC-CEDICT are shared under the same license, Creative Commons Attribution-ShareAlike 4.0: creativecommons.org/licenses/by-sa/4.0.',
    ],
  },
  {
    name: 'Pictures',
    license: 'CC0 and public domain',
    about: [
      `The photos on word pages are CC0 or in the public domain. Thank you to the photographers. ${generated.length} pictures are not photos: we made them with AI (Google Gemini). They are the ones for ${generated.join(', ')}.`,
    ],
    text: credits.join('\n\n'),
  },
  {
    name: 'WordSans font',
    license: 'SIL Open Font License 1.1',
    about: ['WordSans, used for English and pinyin, is our modified version of Lexend. We added missing pinyin letters and made the third tone mark taller.'],
    text: read('public/fonts/OFL-WordSans.txt'),
  },
  {
    name: 'WordKai font',
    license: 'SIL Open Font License 1.1',
    about: ['WordKai, used for large Chinese characters, is a smaller, renamed version of LXGW WenKai GB, which is based on Klee.'],
    text: read('public/fonts/OFL.txt'),
  },
  {
    name: 'Material Symbols icons',
    license: 'Apache License 2.0',
    about: ['Some icons, such as the speaker, are Material Symbols by Google.'],
    text: read('scripts/licenses/Apache-2.0.txt'),
  },
];

// 学习者的浏览器里会用到的库（src、pages、components 里引用的）。只在服务器上跑的 Flask、gunicorn 不随网页分发，不列
const software = ['react', 'react-dom', 'scheduler', 'next', 'hanzi-writer', 'lucide-react'].map(name => ({
  name,
  license: JSON.parse(fs.readFileSync(path.join(packageDir(name), 'package.json'), 'utf8')).license,
  about: [],
  text: licenseOf(name),
}));

const files = { 'materials.json': materials, 'software.json': software };
const check = process.argv.includes('--check');
let stale = false;
for (const [name, content] of Object.entries(files)) {
  const file = path.join(OUT, name);
  const next = `${JSON.stringify(content, null, 1)}\n`;
  if (check) {
    if (!fs.existsSync(file) || fs.readFileSync(file, 'utf8') !== next) {
      stale = true;
      console.error(`${name} 和来源对不上，重跑 node scripts/build_licenses.js`);
    }
  } else fs.writeFileSync(file, next);
}
if (stale) process.exit(1);
console.log(check ? '许可页的内容和来源一致' : '写好了 src/lib/licenses/');
