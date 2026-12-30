// 算出手写题的形近字名单 src/lib/exercise/lookAlikes.json：写进去会被判成答案的别的字（百 ← 白、午 ← 牛），和答案差在哪一笔。
// 判对以后再看是不是写成了它们，见 src/lib/exercise/lookAlikes.ts、src/lib/handwritingLookAlike.ts。
// 用法：node --no-warnings scripts/build_look_alikes.js <词库副本.db 或五级或六级素材目录>     （只读，十到二十分钟）
// 传五级或六级素材目录时只补本级新字，保留原名单。
// 什么时候重跑：词表加了字、改了 src/lib/handwriting.ts 或 handwritingLookAlike.ts。跑完再跑 tests/handwriting/eval_grading.js。
//
// pairs：答案 → 形近字，越容易混的越靠前。「体+7」多它的第 7 笔，「白-1」少答案的第 1 笔，「牛~4」笔画一样多、第 4 笔不一样。收的条件：
//   学习者会写到的字（六个等级教的，加下面 ALSO 几个常和它们写混的）；标准写法就会判成答案，或者工整、一般的笔迹里有三成以上会；
//   正好差一笔，或者笔画一样多（differenceOf）；写它的笔迹里认得出来的有四成以上、标准写法认得出来（认不出的留着没用）；
//   写对答案的笔迹（simulate.js 的 awkward：误碰、抬笔、连笔、转歪压扁、潦草，四批，每个字五千到一万份）一份都不会被说成写了它，
//   而且判据放松一档（LOOSER）也不会。有一份被冤枉就不收。
// characters：每个字的拼音和很短的意思，手写的，重跑时照留；缺的会列出来，补在 json 里（不补也行，提示里就只写字）。
//   多音字（MANY_READINGS）不写：题里用的不一定是写的那个读音，「地 (de)」写成 ground 就教错了。
const fs = require('fs');
const path = require('path');
const { isMainThread, parentPort, workerData } = require('worker_threads');
const { LEVELS, ROOT, awkward, inThreads, random, strokeData, vary, vocabulary } = require('../tests/handwriting/simulate');
const { loader } = require('../tests/unit/load_ts');

const OUT = path.join(ROOT, 'src/lib/exercise/lookAlikes.json');

/** 词表里没有、但常和里面的字写混的：早旱、候侯、页贝、考孝、合含、会仓 */
const ALSO = '旱侯贝孝含仓';
/** 只差长短、位置的，不比：写得随意时分不清，宁可算对 */
const TOO_CLOSE = ['千干于', '已己', '土士', '未末', '人入八'];
/** 写成的字、答案：上面的条件都过了，之后换一批笔迹（eval_grading.js 的别的种子、公开的手写样本 Tomoe）试时冤枉过，也不收。
 * 例外：「大丈」「家象」几万份潦草的里才冤枉两三份，不收的话写成「大夫」九成会算对，得不偿失，照收（eval_grading.js 的 RARE） */
const HARMED = ['白自', '冬各', '竞竟', '使便'];
/** 多音字：四个等级里就有两个读音的，和另一个读音也常见的 */
const MANY_READINGS = '血发为好重都大要觉和地得只空教便行应着调乐长了累兴干的差还几看中会没给说什么分当数种相背量省倒转降角折假传朝藏曾卡担弹处更系切似尽禁难露落率参单冲扎挑片漂喝号圈宿盛石舍模泊薄炸占奔宁校答吧呢哪那少识强把提供观间将结据拉论任散仔脏正作通奇亲同饮过济色择';

const ACCEPTED = 0.3;
const CAUGHT = 0.4;
const LOOSER = { place: 0.1, loose: 0.6, join: 0.005, tie: 0.012, closer: 0.04, ratio: 0.6 };
const SEEDS = [11, 12, 13, 14];

/** 一份答案字的形近字：[{ answer, char, rate, difference, caught, alarms }]，rate 写它会判成答案的比例 */
const compare = ({ dbFile, part, parts }) => {
  const load = loader();
  const { gradeHandwriting, resample, targetStrokes } = load('src/lib/handwriting');
  const { differenceOf, wroteOther } = load('src/lib/handwritingLookAlike');
  const { answers, chars } = vocabulary(dbFile);
  const standard = new Map([...new Set([...chars, ...answers.keys(), ...ALSO])].filter(strokeData).map(char => [char, targetStrokes(strokeData(char))]));
  const found = [];
  const written = new Map();
  /** 写 char 的笔迹，一般、工整各二十份 */
  const samples = char => {
    if (!written.has(char)) {
      const rand = random(char.codePointAt(0));
      written.set(char, ['normal', 'neat'].flatMap(kind => Array.from({ length: 20 }, () => vary(standard.get(char), LEVELS[kind], rand))));
    }
    return written.get(char);
  };
  for (const answer of [...answers.keys()].filter((char, i) => standard.has(char) && i % parts === part)) {
    const data = strokeData(answer);
    const right = strokes => gradeHandwriting(strokes, data).correct;
    /** 说成写了 other 吗。接过抬笔、去过误碰才判对的，补过的那份也要看（同 lookAlikes.ts 的 wroteLookAlike） */
    const says = (strokes, other, difference, limits) => [strokes, gradeHandwriting(strokes, data).mended].some(ink => ink && wroteOther(ink, data, other, difference, limits));
    const alike = [];
    for (const [char, shape] of standard) {
      if (char === answer || Math.abs(shape.length - data.medians.length) > 1) continue;
      if (TOO_CLOSE.some(group => group.includes(char) && group.includes(answer)) || HARMED.includes(char + answer)) continue;
      // 标准写法离得远的、先写几遍一遍都不会判对的，不用细算
      const whole = gradeHandwriting(shape, data);
      if (whole.meanCost > 0.15 || whole.expected - whole.matched + whole.extra > 3) continue;
      if (!whole.correct && !samples(char).slice(0, 10).some(right)) continue;
      const taken = samples(char).filter(right);
      const rate = taken.length / samples(char).length;
      if (!whole.correct && rate < ACCEPTED) continue;
      const other = strokeData(char);
      const difference = differenceOf(data, other);
      const known = strokes => says(strokes, other, difference);
      const caught = difference && (!whole.correct || known(shape)) ? taken.filter(known).length / (taken.length || 1) : 0;
      alike.push({ answer, char, rate, difference, caught, alarms: {} });
    }
    const worth = alike.filter(({ caught }) => caught >= CAUGHT);
    if (worth.length > 0) {
      for (const seed of SEEDS) {
        for (const { kind, strokes } of awkward(standard.get(answer), random(seed * 104729 + answer.codePointAt(0) * 31), { resample })) {
          if (!right(strokes)) continue;
          for (const { char, difference, alarms } of worth) if (says(strokes, strokeData(char), difference, LOOSER)) alarms[kind] = (alarms[kind] ?? 0) + 1;
        }
      }
    }
    found.push(...alike);
  }
  return found;
};

const write = (dbFile, found) => {
  const quiet = ({ alarms }) => Object.keys(alarms).length === 0;
  const keep = item => item.caught >= CAUGHT && quiet(item);
  const note = ({ kind, at }) => ({ more: '+', fewer: '-', changed: '~' })[kind] + [at].flat().map(i => i + 1).join(',');
  const previous = fs.existsSync(OUT) ? JSON.parse(fs.readFileSync(OUT, 'utf8')) : { pairs: {}, characters: {} };
  const pairs = fs.statSync(dbFile).isDirectory() ? previous.pairs : {};
  for (const { answer, char, difference } of found.filter(keep).sort((a, b) => (a.answer < b.answer ? -1 : a.answer > b.answer ? 1 : b.rate - a.rate))) {
    const entries = pairs[answer]?.split(' ') ?? [];
    if (!entries.some(entry => entry.startsWith(char))) pairs[answer] = [...entries, char + note(difference)].join(' ');
  }
  const before = previous.characters;
  const used = [...new Set(Object.entries(pairs).flatMap(([answer, alike]) => [answer, ...alike.split(' ').map(entry => Array.from(entry)[0])]))].sort();
  const characters = Object.fromEntries(used.filter(char => before[char] && !MANY_READINGS.includes(char)).map(char => [char, before[char]]));
  const lines = table => Object.entries(table).sort(([a], [b]) => a < b ? -1 : 1).map(([key, value]) => `    ${JSON.stringify(key)}: ${JSON.stringify(value)}`).join(',\n');
  fs.writeFileSync(OUT, `{\n  "pairs": {\n${lines(pairs)}\n  },\n  "characters": {\n${lines(characters)}\n  }\n}\n`);

  const counts = Object.values(pairs).map(alike => alike.split(' ').length);
  console.log(`要写的字 ${vocabulary(dbFile).answers.size} 个，有形近字的 ${counts.length} 个，共 ${counts.reduce((a, b) => a + b, 0)} 对，一个字最多 ${Math.max(...counts)} 个`);
  const list = (title, items, more = () => '') => console.log(`${title} ${items.length} 对：${items.map(item => `${item.char}→${item.answer}${more(item)}`).join(' ')}`);
  list('差得不止一笔、别的笔画也对不上的，不收的', found.filter(({ difference }) => !difference));
  list('写成它也认不出几成（0% 是标准写法都认不出），不收的', found.filter(({ difference, caught }) => difference && caught < CAUGHT), ({ caught }) => `（${Math.round(caught * 100)}%）`);
  list('会冤枉写对的，不收的', found.filter(item => item.caught >= CAUGHT && !quiet(item)), ({ alarms }) => `（${Object.entries(alarms).map(([kind, count]) => `${kind} ${count}`).join('、')}）`);
  const missing = used.filter(char => !characters[char] && !MANY_READINGS.includes(char));
  if (missing.length > 0) console.log(`还没有拼音和意思的 ${missing.length} 个：${missing.join('')}`);
};

if (!isMainThread) {
  parentPort.postMessage(compare(workerData));
} else {
  const [dbFile] = process.argv.slice(2);
  if (!dbFile) {
    console.error('用法：node --no-warnings scripts/build_look_alikes.js <词库副本.db 或五级或六级素材目录>');
    process.exit(2);
  }
  void inThreads(__filename, { dbFile }).then(found => write(dbFile, found));
}
