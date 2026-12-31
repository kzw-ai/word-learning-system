// 构建时把笔画数据放进 public/hanzi-data（scripts/copy_hanzi_data.js）：答案字带上要比的字，名单变了跟着变，两个构建同时跑不抢文件
// 用法：node --test tests/unit/copy_hanzi_data.test.js
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { test } = require('node:test');
const { strokeData } = require('../handwriting/simulate');

const SCRIPT = path.join(__dirname, '../../scripts/copy_hanzi_data.js');
const build = dir => new Promise(resolve => {
  const child = spawn(process.execPath, ['-e', 'require(process.argv[1]).run(process.argv[2])', SCRIPT, dir], { stdio: ['ignore', 'pipe', 'pipe'] });
  let said = '';
  child.stdout.on('data', text => { said += text; });
  child.stderr.on('data', text => { said += text; });
  child.on('close', code => resolve({ code, said }));
});

test('旧文件换成带着要比的字的，退出名单的恢复原样，再跑一次什么都不改；几个一起跑也不出错', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hanzi-data-'));
  const read = char => JSON.parse(fs.readFileSync(path.join(dir, `${char}.json`), 'utf8'));
  try {
    // 以前构建的：开没带，鼎（不在名单里）带着
    fs.writeFileSync(path.join(dir, '开.json'), JSON.stringify(strokeData('开')));
    fs.writeFileSync(path.join(dir, '鼎.json'), JSON.stringify({ ...strokeData('鼎'), close: { 井: strokeData('井').medians } }));
    const runs = await Promise.all([build(dir), build(dir), build(dir)]);
    for (const { code, said } of runs) assert.equal(code, 0, said);
    assert.deepEqual(read('开').close['井'], strokeData('井').medians);
    assert.deepEqual(read('鼎'), strokeData('鼎'));
    assert.deepEqual(read('百').close['白'], strokeData('白').medians);
    assert.deepEqual(fs.readdirSync(dir).filter(name => !/^(.|ARPHICPL)\.(json|TXT)$/u.test(name)), [], '没有留下临时文件');
    assert.match((await build(dir)).said, /hanzi-data: 0 new characters copied to public\/hanzi-data, 0 written/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
