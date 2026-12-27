// 手写判分准不准：用模拟的笔迹（见 simulate.js）把词库里要写的字全写一遍，一、二级和三、四级分开量：
//   一、写对的判对，抬了一下笔、误碰了一个点的也量。每个数写成「只看笔画（src/lib/handwriting.ts） → 判对以后再看是不是形近字（src/lib/exercise/lookAlikes.ts）」。
//   二、写对了、只是误碰、抬笔、描两遍、连着写、倒着写、写歪写扁的（simulate.js 的 awkward），有几份被说成写了形近字。要求是 0（RARE 里的两对不到万分之二也算过），不然退出码是 1。
//   三、写成别的字也判对：名单里的全部字对；和四个等级教的字里、标准写法会被判成答案的全部字对（不收进名单的也算）。
// 用法：node --no-warnings tests/handwriting/eval_grading.js <词库副本.db>     （只读，约七分钟）
//   环境变量：SEED 换一批笔迹（默认 1；生成名单用的是 11 到 14，不要用这几个）；N 每个字每种写几遍（默认 40）；SHOW=1 列出是哪些字
// 模拟的笔迹不等于真人写的：每一笔各自乱动，没有真人的习惯和笔误。改了判分或名单以后，用两个种子各跑一遍。
const { isMainThread, parentPort, workerData } = require('worker_threads');
const { KINDS, LEVELS, awkward, inThreads, lifted, random, strokeData, tapped, vary, vocabulary, warp } = require('./simulate');
const { loader } = require('../unit/load_ts');

const HANDS = { neat: '工整', normal: '一般', sloppy: '潦草', warp: '一般，整个字也歪', lift: '一般，抬了一下笔', tap: '一般，格子里误碰一个点' };
/** 写成的字、答案：几万份里会冤枉两三份，但不拦的话写错的九成会算对（丈夫写成大夫），留在名单里 */
const RARE = ['大丈', '家象'];
const AWKWARD = { lift: lifted, tap: tapped };

const measure = ({ dbFile, times, seed, part, parts }) => {
  const load = loader();
  const { gradeHandwriting, resample, targetStrokes } = load('src/lib/handwriting');
  const { wroteOther } = load('src/lib/handwritingLookAlike');
  const { lookAlikes } = load('src/lib/exercise/lookAlikes');
  const { answers, chars } = vocabulary(dbFile);
  const standard = new Map([...new Set([...chars, ...answers.keys()])].filter(strokeData).map(char => [char, targetStrokes(strokeData(char))]));
  const rows = [];
  for (const answer of [...answers.keys()].filter((char, i) => standard.has(char) && i % parts === part)) {
    const data = strokeData(answer);
    const levels = [...answers.get(answer)];
    const listed = lookAlikes(answer);
    const called = inks => listed.find(({ char, difference }) => inks.some(ink => wroteOther(ink, data, strokeData(char), difference)))?.char;
    const count = (group, char, kind, all) => {
      // 判对的笔迹；接过抬笔、去过误碰才判对的，补过的那份也要看（同 lookAlikes.ts 的 wroteLookAlike）
      const right = all.map(strokes => ({ strokes, ...gradeHandwriting(strokes, data) })).filter(({ correct }) => correct).map(({ strokes, mended }) => (mended ? [strokes, mended] : [strokes]));
      const wrong = right.map(called).filter(Boolean);
      rows.push({ group, answer, char, kind, levels, listed: listed.length > 0, written: all.length, before: right.length, after: right.length - wrong.length, wrong: [...new Set(wrong)].join('') });
    };
    const write = (group, char) => Object.keys(HANDS).forEach((kind, k) => {
      const rand = random(seed * 7919 + char.codePointAt(0) * 31 + answer.codePointAt(0) + k * 101);
      const strokes = standard.get(char) ?? targetStrokes(strokeData(char));
      count(group, char, kind, Array.from({ length: times }, () => {
        if (AWKWARD[kind]) return AWKWARD[kind](vary(strokes, { ...LEVELS.normal, join: 0 }, rand), rand);
        return kind === 'warp' ? vary(warp(strokes, rand), LEVELS.normal, rand) : vary(strokes, LEVELS[kind], rand);
      }));
    });
    write('own', answer);
    if (listed.length > 0) {
      const all = awkward(standard.get(answer), random(seed * 104729 + answer.codePointAt(0) * 31), { resample });
      KINDS.forEach(kind => count('awkward', answer, kind, all.filter(item => item.kind === kind).map(({ strokes }) => strokes)));
    }
    listed.forEach(({ char }) => write('listed', char));
    for (const [char, strokes] of standard) if (char !== answer && Math.abs(strokes.length - data.medians.length) <= 2 && gradeHandwriting(strokes, data).correct) write('other', char);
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
    const sum = (list, key) => list.reduce((total, row) => total + row[key], 0);
    const share = list => `${(100 * sum(list, 'before') / sum(list, 'written')).toFixed(2)}% → ${(100 * sum(list, 'after') / sum(list, 'written')).toFixed(2)}%`;
    const beginner = level => level === 1 || level === 2;
    console.log(`种子 ${seed}，每个字每种写 ${times} 遍`);
    for (const [name, has] of [['一、二级', beginner], ['三、四级', level => !beginner(level)]]) {
      const mine = rows.filter(({ levels }) => levels.some(has));
      const of = group => mine.filter(row => row.group === group);
      const pairs = list => new Set(list.map(({ char, answer }) => char + answer)).size;
      console.log(`\n${name}：要写的字 ${pairs(of('own'))} 个，有形近字的 ${pairs(of('awkward'))} 个；名单 ${pairs(of('listed'))} 对，写进去会判对的别的字 ${pairs(of('other'))} 对`);
      for (const [kind, label] of Object.entries(HANDS)) {
        const pick = group => of(group).filter(row => row.kind === kind);
        const listed = pick('own').filter(row => row.listed);
        console.log(`  ${label}：写对的判对 ${share(pick('own'))}（改判 ${sum(pick('own'), 'before') - sum(pick('own'), 'after')} 份；只算有形近字的 ${share(listed)}）；写成名单里的字也判对 ${share(pick('listed'))}；写成别的字也判对 ${share(pick('other'))}`);
      }
    }
    console.log('\n写对了、只是出了点状况的（有形近字的字，四个等级一起）');
    for (const kind of KINDS) {
      const some = rows.filter(row => row.group === 'awkward' && row.kind === kind);
      console.log(`  ${kind}：写了 ${sum(some, 'written')} 份，原来判对 ${sum(some, 'before')} 份，被说成写了形近字 ${sum(some, 'before') - sum(some, 'after')} 份`);
    }
    const awkwardRows = rows.filter(row => row.group === 'awkward');
    console.log(`  合计：${sum(awkwardRows, 'written')} 份，原来判对 ${sum(awkwardRows, 'before')} 份，被冤枉 ${sum(awkwardRows, 'before') - sum(awkwardRows, 'after')} 份`);
    // 冤枉一份就算没过；RARE 里的看比例
    const wronged = rows.filter(row => (row.group === 'own' || row.group === 'awkward') && row.after < row.before);
    const rare = RARE.filter(pair => {
      const mine = rows.filter(row => (row.group === 'own' || row.group === 'awkward') && row.answer === pair[1]);
      return sum(mine, 'before') - sum(mine, 'after') <= sum(mine, 'before') / 5000;
    });
    if (wronged.some(row => !rare.includes(row.wrong + row.answer))) process.exitCode = 1;
    if (!process.env.SHOW) return;
    const harmed = rows.filter(row => (row.group === 'own' || row.group === 'awkward') && row.after < row.before);
    console.log(`\n被冤枉的：${harmed.map(row => `${row.answer} 说成 ${row.wrong}（${HANDS[row.kind] ?? row.kind} ${row.before - row.after}）`).join('、') || '没有'}`);
    const left = new Map();
    rows.filter(row => row.group === 'other').forEach(row => left.set(row.char + row.answer, (left.get(row.char + row.answer) ?? 0) + row.after));
    console.log(`\n写成别的字还判对的，最多的几对：${[...left].sort((a, b) => b[1] - a[1]).slice(0, 60).map(([key, count]) => `${key[0]}→${key[1]} ${count}`).join('、')}`);
  });
}
