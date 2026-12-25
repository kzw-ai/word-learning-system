// 界面字体 public/fonts/wordsans-*.woff2（scripts/build_ui_font.py 生成）
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..', '..');
const fonts = fs.readdirSync(path.join(root, 'public', 'fonts')).filter(name => name.startsWith('wordsans-'));

test('样式和预先加载用的都是目录里的那一份', () => {
  assert.equal(fonts.length, 1);
  for (const file of ['styles/ui-font.css', 'src/lib/uiFont.ts']) {
    assert.ok(fs.readFileSync(path.join(root, file), 'utf8').includes(`/fonts/${fonts[0]}`), file);
  }
});

test('有 STAT 表：没有它，iPhone 的 Safari 上所有加粗都不生效，电脑的 Chrome 看不出来', () => {
  const header = fs.readFileSync(path.join(root, 'public', 'fonts', fonts[0])).subarray(0, 256).toString('latin1');
  assert.ok(header.startsWith('wOF2') && header.includes('STAT'));
});
