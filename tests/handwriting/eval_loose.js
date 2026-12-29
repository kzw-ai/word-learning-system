// 放宽比例判分（src/lib/handwritingLoose.ts）准不准：每个数写成「照原样判（handwriting.ts）→ 判错了再放宽判」，按笔画数分开。
//   一、写对了的判对多少：一般的笔迹、比例不对的笔迹（simulate.js 的 uneven，轻一点、重一点）、点只点了一下的；
//   二、写成笔画数一样的别的字，多放过多少：四个等级教的字，和没教的一级常用字；
//   三、写错一笔（换成乱画的、转了 45 度以上、挪开三分之一格）还判对多少。
// 用法：node --no-warnings tests/handwriting/eval_loose.js <词库副本.db>     （只读，约十分钟）
//   环境变量：SEED 换一批笔迹（默认 1）；SHOW=1 列出放过的是哪些；SAMPLES 真人手写样本的 json（{字: [[[x, y]…]…]}，不进仓库）也量一遍
// 改了 handwritingLoose.ts 或 closeCharacters.json 以后跑。
const fs = require('fs');
const { isMainThread, parentPort, workerData } = require('worker_threads');
const { LEVELS, commonCharacters, dotted, inThreads, random, strokeData, uneven, vary, vocabulary } = require('./simulate');
const { loader } = require('../unit/load_ts');

const BANDS = [[1, 3], [4, 5], [6, 8], [9, 40]];
const OWN = {
  '一般': (s, rand) => vary(s, { ...LEVELS.normal, join: 0 }, rand),
  '比例有点不对': (s, rand) => uneven(s, rand, 0.6),
  '比例很不对': (s, rand) => uneven(s, rand),
  '比例有点不对，点只点了一下': (s, rand) => dotted(uneven(s, rand, 0.6)),
};
/** 写错一笔 */
const spoiled = (strokes, rand) => {
  const out = vary(strokes, { ...LEVELS.neat, join: 0 }, rand);
  const at = Math.floor(rand() * out.length);
  const [cx, cy] = [0, 1].map(axis => out[at].reduce((sum, p) => sum + p[axis], 0) / out[at].length);
  const kind = rand();
  if (kind < 1 / 3) {
    const [angle, half, x, y] = [rand() * Math.PI, 125 + rand() * 250, 200 + rand() * 624, 200 + rand() * 624];
    out[at] = [-1, 0, 1].map(end => [x + end * half * Math.cos(angle), y + end * half * Math.sin(angle)]);
  } else if (kind < 2 / 3) {
    const angle = (45 + 90 * rand()) * Math.PI / 180;
    out[at] = out[at].map(([x, y]) => [cx + (x - cx) * Math.cos(angle) - (y - cy) * Math.sin(angle), cy + (x - cx) * Math.sin(angle) + (y - cy) * Math.cos(angle)]);
  } else {
    const angle = rand() * 2 * Math.PI;
    out[at] = out[at].map(([x, y]) => [x + 330 * Math.cos(angle), y + 330 * Math.sin(angle)]);
  }
  return out;
};

const measure = ({ dbFile, seed, samples, part, parts }) => {
  const load = loader();
  const { gradeHandwriting, targetStrokes } = load('src/lib/handwriting');
  const { compareLoosely, gradeLoosely, isOpenMoon, otherForms } = load('src/lib/handwritingLoose');
  const close = JSON.parse(fs.readFileSync(require.resolve('../../src/lib/exercise/closeCharacters.json'), 'utf8'));
  const people = samples ? JSON.parse(fs.readFileSync(samples, 'utf8')) : {};
  const { answers, chars } = vocabulary(dbFile);
  const taught = new Set([...chars, ...answers.keys()]);
  const known = [...new Set([...taught, ...commonCharacters()])].filter(strokeData);
  const others = new Map();
  const written = char => {
    if (!others.has(char)) {
      const [standard, rand] = [targetStrokes(strokeData(char)), random(seed * 7919 + char.codePointAt(0))];
      others.set(char, [standard, ...Object.values(OWN).slice(0, 2).flatMap(write => Array.from({ length: 6 }, () => write(standard, rand))), ...(people[char] ? [people[char]] : [])]);
    }
    return others.get(char);
  };
  return [...answers.keys()].filter((char, i) => strokeData(char) && i % parts === part).flatMap(answer => {
    const data = strokeData(answer);
    const count = data.medians.length;
    const rivals = Array.from(close[answer] ?? '').map(strokeData);
    const rows = [];
    const put = (group, char, all) => {
      const right = all.map(strokes => gradeHandwriting(strokes, data).correct);
      rows.push({ group, char, answer, count, all: all.length, before: right.filter(Boolean).length, after: all.filter((strokes, i) => (right[i] || gradeLoosely(strokes, data, rivals, otherForms(answer, strokes)) !== null)
        && !(answer === '日' && isOpenMoon(strokes, data))).length });
    };
    const [standard, rand] = [targetStrokes(data), random(seed * 104729 + answer.codePointAt(0) * 31)];
    for (const [name, write] of Object.entries(OWN)) put(name, answer, Array.from({ length: 30 }, () => write(standard, rand)));
    if (people[answer]?.length === count) put('真人样本', answer, [people[answer]]);
    if (count > 1) put('写错一笔', answer, Array.from({ length: 30 }, () => spoiled(standard, rand)));
    for (const char of known) {
      const group = taught.has(char) ? '写成教过的别的字' : '写成没教过的常用字';
      if (char === answer || strokeData(char).medians.length !== count) continue;
      // 标准写法就离得很远的，写几遍都不会像：只计数，不一份份比
      if (compareLoosely(targetStrokes(strokeData(char)), data).cost > 0.25) rows.push({ group, char, answer, count, all: 13, before: 0, after: 0 });
      else put(group, char, written(char));
    }
    return rows;
  });
};

if (!isMainThread) {
  parentPort.postMessage(measure(workerData));
} else {
  const [dbFile] = process.argv.slice(2);
  if (!dbFile) {
    console.error('用法：node --no-warnings tests/handwriting/eval_loose.js <词库副本.db>');
    process.exit(2);
  }
  const seed = Number(process.env.SEED || 1);
  void inThreads(__filename, { dbFile, seed, samples: process.env.SAMPLES }, 8).then(rows => {
    const sum = (list, key) => list.reduce((total, row) => total + row[key], 0);
    const share = (list, key) => `${(100 * sum(list, key) / sum(list, 'all')).toFixed(1)}%`;
    console.log(`种子 ${seed}`);
    for (const [from, to] of BANDS) {
      const mine = rows.filter(({ count }) => count >= from && count <= to);
      console.log(`${from} 到 ${to} 画，${new Set(mine.map(({ answer }) => answer)).size} 个字`);
      for (const group of [...Object.keys(OWN), '真人样本', '写错一笔']) {
        const list = mine.filter(row => row.group === group);
        if (list.length > 0) console.log(`  ${group}：判对 ${share(list, 'before')} → ${share(list, 'after')}`);
      }
      for (const group of ['写成教过的别的字', '写成没教过的常用字']) {
        const list = mine.filter(row => row.group === group);
        const more = sum(list, 'after') - sum(list, 'before');
        console.log(`  ${group}（笔画数一样）：${sum(list, 'all')} 份，放过 ${sum(list, 'before')} → ${sum(list, 'after')} 份（多 ${(10000 * more / sum(list, 'all')).toFixed(2)}‱）`);
        if (!process.env.SHOW) continue;
        console.log(`    多放过的：${list.filter(row => row.after > row.before).sort((a, b) => (b.after - b.before) - (a.after - a.before)).slice(0, 60).map(row => `${row.char}→${row.answer} ${row.after - row.before}`).join('、')}`);
      }
    }
  });
}
