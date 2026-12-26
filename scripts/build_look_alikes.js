// 算出手写题的形近字名单 src/lib/exercise/lookAlikes.json：写进去会被判成答案的别的字（百 ← 白、午 ← 牛）。
// 判对以后再和它们比一次，见 src/lib/exercise/lookAlikes.ts。
// 用法：node --no-warnings scripts/build_look_alikes.js <词库副本.db>     （只读，约两分钟）
// 什么时候重跑：词表加了字、改了 src/lib/handwriting.ts 的判分。跑完看 tests/handwriting/eval_grading.js 的两个比例。
//
// pairs：答案 → 形近字，越容易混的越靠前。只收学习者会写到的字（四个等级教的，加下面 ALSO 几个常和它们写混的），并且：
//   标准写法就会判成答案，或者工整、一般的笔迹里有三成以上会；
//   写对答案的笔迹里，会被说成写了它的不到千分之五；写它的笔迹里，认得出来的有四成以上（认不出的留着没用）。
// characters：每个字的拼音和很短的意思，手写的，重跑时照留；缺的会列出来，补在 json 里（不补也行，提示里就只写字）。
const fs = require('fs');
const path = require('path');
const { isMainThread, parentPort, workerData } = require('worker_threads');
const { LEVELS, ROOT, inThreads, random, strokeData, vary, vocabulary, warp } = require('../tests/handwriting/simulate');
const { loader } = require('../tests/unit/load_ts');

const OUT = path.join(ROOT, 'src/lib/exercise/lookAlikes.json');

/** 词表里没有、但常和里面的字写混的：早旱、候侯、页贝、考孝、合含、会仓 */
const ALSO = '旱侯贝孝含仓';
/** 只差长短、位置的，不比：写得随意时分不清，宁可算对 */
const TOO_CLOSE = ['千干于', '已己', '土士', '未末', '人入八'];

const ACCEPTED = 0.3;
const FALSE_ALARM = 0.005;
const CAUGHT = 0.4;

/** 一份答案字的形近字：[{ answer, char, rate, caught, alarms }]，rate 写它会判成答案的比例 */
const compare = ({ dbFile, part, parts }) => {
  const { gradeHandwriting, targetStrokes, writtenAsOther } = loader()('src/lib/handwriting');
  const { answers, chars } = vocabulary(dbFile);
  const standard = new Map([...new Set([...chars, ...answers.keys(), ...ALSO])].filter(strokeData).map(char => [char, targetStrokes(strokeData(char))]));
  /** 写 char 的笔迹，各写 times 遍；同一个字每次出来的都一样 */
  const samples = (char, kinds, times) => {
    const rand = random(char.codePointAt(0));
    const strokes = standard.get(char);
    return kinds.flatMap(kind => Array.from({ length: times }, () =>
      (kind === 'warp' ? vary(warp(strokes, rand), LEVELS.normal, rand) : vary(strokes, LEVELS[kind], rand))));
  };
  const found = [];
  const written = new Map();
  for (const answer of [...answers.keys()].filter((char, i) => standard.has(char) && i % parts === part)) {
    const data = strokeData(answer);
    const graded = strokes => ({ strokes, own: gradeHandwriting(strokes, data) });
    const right = ({ own }) => own.correct;
    let good = null;
    for (const [char, shape] of standard) {
      if (char === answer || Math.abs(shape.length - data.medians.length) > 2) continue;
      if (TOO_CLOSE.some(group => group.includes(char) && group.includes(answer))) continue;
      // 标准写法离得远的、先写几遍一遍都不会判对的，不用细算
      const whole = gradeHandwriting(shape, data);
      if (whole.meanCost > 0.15 || whole.expected - whole.matched + whole.extra > 3) continue;
      if (!written.has(char)) written.set(char, samples(char, ['normal', 'neat'], 20));
      const all = written.get(char);
      const first = all.slice(0, 10).map(graded).filter(right);
      if (!whole.correct && first.length === 0) continue;
      const taken = [...first, ...all.slice(10).map(graded).filter(right)];
      const rate = taken.length / all.length;
      if (!whole.correct && rate < ACCEPTED) continue;
      const other = strokeData(char);
      const flagged = ({ strokes, own }) => writtenAsOther(own, gradeHandwriting(strokes, other));
      const varied = 3 * 200;
      good = good ?? samples(answer, ['normal', 'sloppy', 'warp'], 200).map(graded).filter(right);
      found.push({ answer, char, rate, caught: taken.filter(flagged).length / (taken.length || 1), alarms: good.filter(flagged).length / varied });
    }
  }
  return found;
};

const write = (dbFile, found) => {
  const keep = ({ caught, alarms }) => caught >= CAUGHT && alarms < FALSE_ALARM;
  const pairs = {};
  for (const { answer, char } of found.filter(keep).sort((a, b) => (a.answer < b.answer ? -1 : a.answer > b.answer ? 1 : b.rate - a.rate))) pairs[answer] = (pairs[answer] ?? '') + char;
  const before = fs.existsSync(OUT) ? JSON.parse(fs.readFileSync(OUT, 'utf8')).characters : {};
  const used = [...new Set(Object.entries(pairs).flatMap(([answer, alike]) => [answer, ...alike]))].sort();
  const characters = Object.fromEntries(used.filter(char => before[char]).map(char => [char, before[char]]));
  const lines = table => Object.entries(table).map(([key, value]) => `    ${JSON.stringify(key)}: ${JSON.stringify(value)}`).join(',\n');
  fs.writeFileSync(OUT, `{\n  "pairs": {\n${lines(pairs)}\n  },\n  "characters": {\n${lines(characters)}\n  }\n}\n`);

  const counts = Object.values(pairs).map(alike => alike.length);
  console.log(`要写的字 ${vocabulary(dbFile).answers.size} 个，有形近字的 ${counts.length} 个，共 ${counts.reduce((a, b) => a + b, 0)} 对，一个字最多 ${Math.max(...counts)} 个`);
  const left = found.filter(item => !keep(item)).map(({ answer, char, caught, alarms }) => `${char}→${answer}（认出 ${Math.round(caught * 100)}%，冤枉 ${(alarms * 100).toFixed(1)}%）`);
  console.log(`会判混、但分不清不收的 ${left.length} 对：${left.join('、')}`);
  const missing = used.filter(char => !characters[char]);
  if (missing.length > 0) console.log(`还没有拼音和意思的 ${missing.length} 个：${missing.join('')}`);
};

if (!isMainThread) {
  parentPort.postMessage(compare(workerData));
} else {
  const [dbFile] = process.argv.slice(2);
  if (!dbFile) {
    console.error('用法：node --no-warnings scripts/build_look_alikes.js <词库副本.db>');
    process.exit(2);
  }
  void inThreads(__filename, { dbFile }).then(found => write(dbFile, found));
}
