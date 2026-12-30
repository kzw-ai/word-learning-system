// 五级手写名单。测试不需要另外复制整套五级素材或词库。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const { vocabulary } = require('../handwriting/simulate');
const { pairs } = require('../../src/lib/exercise/lookAlikes.json');
const close = require('../../src/lib/exercise/closeCharacters.json');

test('从每批的 characters 取五级新字并去重，旧字仍拿来比，不重算旧答案', t => {
  const dir = fs.mkdtempSync(path.join(__dirname, '.hsk5-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const batch = (name, text) => fs.writeFileSync(path.join(dir, name), JSON.stringify({
    words: [{ characters: Array.from(text, character => ({ character })) }]
  }));
  batch('一.json', '月蝴蝶');
  batch('二.json', '蝴木把');
  const { answers, chars } = vocabulary(dir);
  assert.deepEqual([...answers.keys()].sort(), [...'蝴蝶木'].sort());
  assert.ok([...'月蝴蝶木把'].every(char => chars.has(char)));
});

test('两份名单都保留一到四级的字对，也收录五级新字', () => {
  const { gloss, noMeaning } = require('../../data/review_questions.json');
  const lower = new Set([...Object.keys(require('../../data/character_parts.json').characters), ...Object.keys(gloss).join(''), ...noMeaning.join(''), '帐', '呆']);
  const count = (table, size) => Object.entries(table).filter(([char]) => lower.has(char)).reduce((n, [, row]) => n + size(row), 0);
  assert.ok(count(pairs, row => row.split(' ').length) >= 248);
  assert.ok(count(close, row => Array.from(row).length) >= 2887);
  assert.equal(pairs['兔'], '免-8');
  assert.ok(close['石'].includes('右'));
});
