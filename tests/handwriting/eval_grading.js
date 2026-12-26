// 手写判分准不准：用模拟的笔迹（见 simulate.js）把词库里要写的字全写一遍，一、二级和三、四级分开量两个数：
//   写对的判对（越高越好），写成别的字也判对（越低越好；别的字：四个等级教的字里，标准写法会被判成答案的）。
//   每个数写成「只看笔画（src/lib/handwriting.ts） → 判对以后再和形近字比（src/lib/exercise/lookAlikes.ts）」。
// 用法：node --no-warnings tests/handwriting/eval_grading.js <词库副本.db>     （只读）
//   环境变量：N 每个字写几遍（默认 40）；SEED 换一批笔迹；SHOW=1 列出改判的字
// 改了判分、CLEARLY_CLOSER 或形近字名单以后跑：写对的判对最多降 0.3 个百分点。
//
// 2026-10-31 加连笔处理：写对的判对约 40% → 98%。
const { isMainThread, parentPort, workerData } = require('worker_threads');
const { LEVELS, inThreads, random, strokeData, vary, vocabulary, warp } = require('./simulate');
const { loader } = require('../unit/load_ts');

const KINDS = ['neat', 'normal', 'sloppy', 'warp'];
const NAMES = { neat: '工整', normal: '一般', sloppy: '潦草', warp: '一般，整个字也歪' };

const measure = ({ dbFile, times, seed, part, parts }) => {
  const load = loader();
  const { gradeHandwriting, targetStrokes, writtenAsOther } = load('src/lib/handwriting');
  const { lookAlikes } = load('src/lib/exercise/lookAlikes');
  const { answers, chars } = vocabulary(dbFile);
  const strokesOf = new Map([...new Set([...chars, ...answers.keys()])].filter(strokeData).map(char => [char, targetStrokes(strokeData(char))]));
  const write = (char, kind, rand) => {
    const strokes = strokesOf.get(char);
    return kind === 'warp' ? vary(warp(strokes, rand), LEVELS.normal, rand) : vary(strokes, LEVELS[kind], rand);
  };
  const rows = [];
  for (const answer of [...answers.keys()].filter((_, i) => i % parts === part)) {
    if (!strokesOf.has(answer)) continue;
    const data = strokeData(answer);
    const levels = [...answers.get(answer)];
    const others = lookAlikes(answer);
    const try_ = char => KINDS.forEach(kind => {
      const rand = random(seed * 7919 + char.codePointAt(0) * 31 + answer.codePointAt(0));
      let before = 0;
      let after = 0;
      for (let i = 0; i < times; i += 1) {
        const strokes = write(char, kind, rand);
        const own = gradeHandwriting(strokes, data);
        if (!own.correct) continue;
        before += 1;
        if (!others.some(other => writtenAsOther(own, gradeHandwriting(strokes, strokeData(other))))) after += 1;
      }
      rows.push({ answer, char, kind, levels, before, after });
    });
    try_(answer);
    for (const [char, strokes] of strokesOf) if (char !== answer && Math.abs(strokes.length - data.medians.length) <= 2 && gradeHandwriting(strokes, data).correct) try_(char);
  }
  return rows;
};

if (!isMainThread) {
  parentPort.postMessage(measure(workerData));
} else {
  const [dbFile] = process.argv.slice(2);
  if (!dbFile) {
    console.error('用法：node --no-warnings tests/handwriting/eval_grading.js <词库副本.db>');
    process.exit(2);
  }
  const times = Number(process.env.N || 40);
  const seed = Number(process.env.SEED || 1);
  void inThreads(__filename, { dbFile, times, seed }).then(rows => {
    const beginner = level => level === 1 || level === 2;
    for (const [name, has] of [['一、二级', levels => levels.some(beginner)], ['三、四级', levels => levels.some(level => !beginner(level))]]) {
      const mine = rows.filter(row => has(row.levels));
      const own = mine.filter(row => row.char === row.answer);
      const wrong = mine.filter(row => row.char !== row.answer);
      console.log(`\n${name}：要写的字 ${own.length / KINDS.length} 个，写进去会判对的别的字 ${wrong.length / KINDS.length} 对，每个写 ${times} 遍`);
      for (const kind of KINDS) {
        const share = list => ['before', 'after'].map(key => {
          const some = list.filter(row => row.kind === kind);
          return `${(100 * some.reduce((sum, row) => sum + row[key], 0) / (some.length * times)).toFixed(2)}%`;
        }).join(' → ');
        console.log(`  ${NAMES[kind]}：写对的判对 ${share(own)}；写成别的字也判对 ${share(wrong)}`);
      }
    }
    if (!process.env.SHOW) return;
    const changed = list => [...new Set(list.map(row => row.char + row.answer))].map(key => {
      const some = list.filter(row => row.char + row.answer === key);
      return { key, lost: some.reduce((sum, row) => sum + row.before - row.after, 0), left: some.reduce((sum, row) => sum + row.after, 0) };
    });
    console.log(`\n写对了却改判错的（${KINDS.length * times} 遍里）：${changed(rows.filter(row => row.char === row.answer)).filter(({ lost }) => lost > 0).sort((a, b) => b.lost - a.lost).map(({ key, lost }) => `${key[0]} ${lost}`).join('、') || '没有'}`);
    console.log(`\n写成别的字还判对的，最多的几对：${changed(rows.filter(row => row.char !== row.answer)).sort((a, b) => b.left - a.left).slice(0, 40).map(({ key, left }) => `${key[0]}→${key[1]} ${left}`).join('、')}`);
  });
}
