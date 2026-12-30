#!/usr/bin/env node
// 把 hanzi-writer-data 的笔画数据（每个字一个 JSON）复制到 public/hanzi-data/，填字题手写判分和
// 答后笔顺演示从这里按字取（src/lib/handwriting.ts、components/learning/HandwritingPad.tsx）。
// 写字题的答案，还把判分时要拿来比的字（closeCharacters.json、lookAlikes.json）的笔画中线放在同一个文件里（close）：
// 分开取的话，断网、网慢时有的到了有的没到，同一份笔迹有时判对有时判错。判错后要说出写成了哪个字，还要和那个字容易混的字比。
// 在 npm run build 之前自动运行（package.json 的 prebuild）；目录不提交到仓库。
// 数据按文鼎公众许可（Arphic Public License）分发，许可文件一并复制。
const fs = require('fs');
const path = require('path');

const src = path.dirname(require.resolve('hanzi-writer-data/package.json'));
const DEST = path.join(__dirname, '..', 'public', 'hanzi-data');

const lib = path.join(__dirname, '..', 'src/lib/exercise');
const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const close = read(path.join(lib, 'closeCharacters.json'));
const { pairs } = read(path.join(lib, 'lookAlikes.json'));
/** 写 answer 时要比的字：放宽了比时容易混的，和判对以后要看的形近字（「体+7」的「体」） */
const comparedWith = answer => [...new Set([...(close[answer] ?? ''), ...(pairs[answer]?.split(' ') ?? []).map(entry => [...entry][0])])];
/** answer 的文件内容，带上要比的字的笔画中线；没有要比的字时为 null */
const withClose = answer => {
  const direct = comparedWith(answer);
  if (direct.length === 0) return null;
  const nearby = new Set([...direct, ...direct.flatMap(char => Array.from(close[char] ?? ''))]);
  // 报「拨」前还要和「拔」比（lookAlikes.ts 的 namingRivals），不能等第二次请求。
  if (direct.includes('拨')) nearby.add('拔');
  nearby.delete(answer);
  const medians = char => read(path.join(src, `${char}.json`)).medians;
  return JSON.stringify({ ...read(path.join(src, `${answer}.json`)), close: Object.fromEntries([...nearby].map(char => [char, medians(char)])) });
};

/** 先写在旁边再换过去：正在取的不会取到半个文件。名字带进程号，两个构建同时跑也不抢同一个 */
const replace = (target, write) => {
  const beside = `${target}.${process.pid}.new`;
  try {
    write(beside);
    fs.renameSync(beside, target);
  } finally {
    fs.rmSync(beside, { force: true });
  }
};

/** dest：放到哪里（测试时换成临时文件夹） */
const run = (dest = DEST) => {
  fs.mkdirSync(dest, { recursive: true });
  let copied = 0;
  let together = 0;
  for (const name of fs.readdirSync(src)) {
    if (!name.endsWith('.json') || name === 'package.json') continue;
    const target = path.join(dest, name);
    const answer = name.slice(0, -'.json'.length);
    const text = withClose(answer);
    if (text) {
      // 名单会变，变了的重写
      if (fs.existsSync(target) && fs.readFileSync(target, 'utf8') === text) continue;
      replace(target, beside => fs.writeFileSync(beside, text));
      together += 1;
      continue;
    }
    // 不用比了的字，以前放进去的要比的字去掉：大小和原来的不一样就换回原来的
    const original = path.join(src, name);
    if (fs.existsSync(target) && fs.statSync(target).size === fs.statSync(original).size) continue;
    replace(target, beside => fs.copyFileSync(original, beside));
    copied += 1;
  }
  fs.copyFileSync(path.join(src, 'ARPHICPL.TXT'), path.join(dest, 'ARPHICPL.TXT'));
  console.log(`hanzi-data: ${copied} new characters copied to public/hanzi-data, ${together} written with the characters they are compared with`);
};

if (require.main === module) run();
// 测试里照同一份内容回（tests/unit/handwriting_loose.test.js）
module.exports = { run, withClose };
