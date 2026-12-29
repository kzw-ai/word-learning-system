// 算出放宽比例判分时要一起比的字 src/lib/exercise/closeCharacters.json：学习者可能写成的字（四个等级教的，加 3755 个一级常用字）里，
// 笔画数一样，写它的笔迹放宽了比也会像答案的（写「正」像「平」、写「丁」像「厂」）。
// 判分时答案要比它们都更像才算对，见 src/lib/handwritingLoose.ts、src/lib/exercise/closeCharacters.ts。
// 用法：node --no-warnings scripts/build_close_characters.js <词库副本.db>     （只读，约十分钟）
// 什么时候重跑：词表加了字、改了 src/lib/handwritingLoose.ts。跑完再跑 tests/handwriting/eval_loose.js。
const fs = require('fs');
const path = require('path');
const { isMainThread, parentPort, workerData } = require('worker_threads');
const { LEVELS, ROOT, commonCharacters, inThreads, random, strokeData, uneven, vary, vocabulary } = require('../tests/handwriting/simulate');
const { loader } = require('../tests/unit/load_ts');

const OUT = path.join(ROOT, 'src/lib/exercise/closeCharacters.json');
/** 标准写法离答案比这还远的，不用一遍遍写了试 */
const FAR = 0.2;
/** 一个答案最多和几个字比，取最像的几个：再多判得更准不了多少，要取的笔画数据却多 */
const MOST = 12;
/** 没教过的字，拿它比会把这么多写对的答案说成写错了，就不比：和答案几乎一样，也没什么人写（「成」和「戍」、「日」和「曰」） */
const HARMFUL = 0.06;
/** 每个字写几遍 */
const HANDS = [
  [8, (strokes, rand) => vary(strokes, { ...LEVELS.normal, join: 0 }, rand)],
  [16, (strokes, rand) => uneven(strokes, rand, 0.6)],
  [8, (strokes, rand) => uneven(strokes, rand)],
];

const compare = ({ dbFile, part, parts }) => {
  const load = loader();
  const { targetStrokes } = load('src/lib/handwriting');
  const { compareLoosely, gradeLoosely, looksLike, otherForms } = load('src/lib/handwritingLoose');
  const { answers, chars } = vocabulary(dbFile);
  const taught = new Set([...chars, ...answers.keys()]);
  const known = [...new Set([...taught, ...commonCharacters()])].filter(strokeData);
  const standard = char => targetStrokes(strokeData(char));
  const written = new Map();
  const samples = char => {
    if (!written.has(char)) {
      const rand = random(char.codePointAt(0) * 13 + 5);
      written.set(char, [standard(char), ...HANDS.flatMap(([times, write]) => Array.from({ length: times }, () => write(standard(char), rand)))]);
    }
    return written.get(char);
  };
  return [...answers.keys()].filter((char, i) => strokeData(char) && i % parts === part).map(answer => {
    const data = strokeData(answer);
    const rand = random(answer.codePointAt(0) * 13 + 31);
    const like = strokes => looksLike(strokes, data, otherForms(answer, strokes));
    // 写对的：标准的写法，有另一种写法的也写
    const right = [data, ...otherForms(answer, standard(answer))]
      .flatMap(item => Array.from({ length: 20 }, () => uneven(targetStrokes(item), rand, 0.6))).filter(like);
    /** 离答案（或者它的另一种写法）多远 */
    const far = strokes => Math.min(...[data, ...otherForms(answer, strokes)].map(item => compareLoosely(strokes, item).cost));
    const close = known.filter(char => char !== answer && strokeData(char).medians.length === data.medians.length && far(standard(char)) <= FAR)
      .map(char => ({ char, times: samples(char).filter(like).length }))
      .filter(({ char, times }) => times > 0
        && (taught.has(char) || right.filter(strokes => gradeLoosely(strokes, data, [strokeData(char)], otherForms(answer, strokes)) === null).length <= HARMFUL * right.length))
      .sort((a, b) => b.times - a.times || (a.char < b.char ? -1 : 1));
    return [answer, close.slice(0, MOST).map(({ char }) => char).join('')];
  });
};

if (!isMainThread) {
  parentPort.postMessage(compare(workerData));
} else {
  const [dbFile] = process.argv.slice(2);
  if (!dbFile) {
    console.error('用法：node --no-warnings scripts/build_close_characters.js <词库副本.db>');
    process.exit(2);
  }
  void inThreads(__filename, { dbFile }, 8).then(rows => {
    const listed = rows.filter(([, close]) => close).sort(([a], [b]) => (a < b ? -1 : 1));
    fs.writeFileSync(OUT, `{\n${listed.map(([answer, close]) => `  ${JSON.stringify(answer)}: ${JSON.stringify(close)}`).join(',\n')}\n}\n`);
    const counts = listed.map(([, close]) => Array.from(close).length);
    console.log(`要写的字 ${rows.length} 个，有容易混的 ${listed.length} 个，平均比 ${(counts.reduce((a, b) => a + b, 0) / rows.length).toFixed(1)} 个字`);
  });
}
