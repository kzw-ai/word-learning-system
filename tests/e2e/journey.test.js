#!/usr/bin/env node
/**
 * E2E 学习旅程测试：像学习者那样一步步点，走两段主流程
 *   A. 第一次来：首页 → 自评（没见过）→ 字、词、搭配、例句 → 练习 → 小结 → 看板。
 *      开头说明里答四级、三级各走一遍：四级的第一个词是单字词，没有「字」这一页，三级的走全五步
 *   B. 练完带出易混淆词：练习 → 辨析（看对比、做小测）→ 看板
 * 每一步都核对：到了哪一页、是不是同一个词。哪一步不对就停，退出码非 0。
 *
 * 前置条件与 smoke.test.js 相同（前端 :3000 + 后端 :5004）；环境变量 BASE_URL、CHROME_PATH 同 smoke.test.js。
 * 运行: npm run test:e2e:journey
 */
const puppeteer = require('puppeteer-core');

const BASE = (process.env.BASE_URL || 'http://localhost:3000').replace(/\/$/, '');
const CHROME =
  process.env.CHROME_PATH ||
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const pathOf = (page) => new URL(page.url()).pathname;

function check(what, ok, detail = '') {
  console.log(`  ${ok ? '✓' : '✗'} ${what}${detail ? `（${detail}）` : ''}`);
  if (!ok) throw new Error(`${what} ${detail}`);
}

/** 用鼠标点名字（aria-label 或文字）是 name 的按钮：等它出现、能点；换页、换按钮后半秒内的点击不收（防连点两下），先等一下 */
async function press(page, name) {
  await sleep(650);
  const button = await page.waitForFunction((t) => [...document.querySelectorAll('button')].find((b) =>
    [b.getAttribute('aria-label'), b.innerText].some((text) => (text || '').trim() === t)
    && !b.disabled && b.getAttribute('aria-disabled') !== 'true'), { timeout: 10000 }, name)
    .catch(() => null);
  if (!button) throw new Error(`${pathOf(page)} 没有能点的「${name}」按钮`);
  await button.asElement().click();
}

async function arrive(page, path) {
  await page.waitForFunction((p) => window.location.pathname === p, { timeout: 10000 }, path).catch(() => null);
  check(`到了 ${path}`, pathOf(page) === path, pathOf(page) === path ? '' : `实际在 ${pathOf(page)}`);
}

const pageText = (page) => page.evaluate(() => document.querySelector('main')?.textContent ?? '');

async function newVisitor(browser, errors) {
  const context = await browser.createBrowserContext();
  const page = await context.newPage();
  await page.setViewport({ width: 430, height: 932, deviceScaleFactor: 2 });
  page.on('pageerror', (e) => errors.push(e.message.split('\n')[0]));
  return { context, page };
}

/** 逐题作答，直到出了小结或离开练习页。随便选一项：答错了再选、最后再考一遍的也都走到 */
async function practice(page, word) {
  const characters = Array.from(word);
  let answered = 0;
  for (let i = 0; i < 120; i++) {
    const state = await page.evaluate(() => {
      if (window.location.pathname !== '/exercise') return 'left';
      if (document.querySelector('[data-summary]')) return 'summary';
      if (document.querySelector('[data-feedback]')) return 'feedback';
      if (document.querySelector('[data-fill-input]:not([disabled])')) return 'type';
      const named = (name) => [...document.querySelectorAll('button')].some((b) => b.innerText.trim() === name && !b.disabled);
      if (named('Type instead')) return 'write';
      if (document.querySelector('button[aria-pressed]:not([disabled])')) return 'choose';
      return 'waiting';
    });
    if (state === 'left' || state === 'summary') return { ended: state, answered };
    if (state === 'feedback') {
      await sleep(650);
      const next = await page.$('[data-feedback-continue]:not([disabled])');
      if (next) await next.click().catch(() => null); // 正好在换题
      await sleep(400);
    } else if (state === 'write') {
      // 填字题默认手写：这里改用打字作答（手写判分另有测试）
      await press(page, 'Type instead');
    } else if (state === 'type') {
      await page.type('[data-fill-input]', characters[answered % characters.length]);
      await page.keyboard.press('Enter');
      answered += 1;
      await sleep(600);
    } else if (state === 'choose') {
      await (await page.$('button[aria-pressed]:not([disabled])')).click();
      await press(page, 'Check');
      answered += 1;
      await sleep(600);
    } else {
      await sleep(500);
    }
  }
  throw new Error('练习一直做不完');
}

/** 新手引导先问会多少中文：答的就是从几级学起，不答按一级 */
async function answerLevel(page, level) {
  const answer = await page.waitForFunction((t) => [...document.querySelectorAll('[role="dialog"] [role="radio"]')].find((b) => b.innerText.includes(t)), { timeout: 10000 }, `HSK ${level}`);
  await answer.asElement().click();
  await sleep(2500); // 存等级、按新等级取第一个词
  await press(page, 'Skip');
}

async function firstWord(browser, errors, level) {
  console.log(`\n== A. 第一次来：学完第一个词（HSK ${level}）==`);
  const { context, page } = await newVisitor(browser, errors);
  await page.goto(BASE + '/', { waitUntil: 'networkidle2' });
  await answerLevel(page, level);
  check('标题写着所选的等级', (await pageText(page)).replace(/\u00a0/g, ' ').includes(`Learn HSK ${level} words`));
  // 首页画板上「Your first word」就是接下来要自评的那个词
  const offered = await page.waitForFunction(() => {
    const main = document.querySelector('main');
    return main?.textContent.includes('Your first word') && main.querySelector('[lang="zh-CN"]')?.textContent;
  }, { timeout: 10000 }).then((h) => h.jsonValue());
  check('首页写着第一个词', Boolean(offered), offered);

  await press(page, 'Start my first word');
  await arrive(page, '/word-learning-entrance');
  const word = await page.waitForSelector('[data-target-word]', { timeout: 10000 }).then((el) => el.evaluate((e) => e.textContent.trim()));
  check('自评问的是同一个词', word === offered, word);
  const never = await page.evaluateHandle(() => [...document.querySelectorAll('label')].find((l) => l.innerText.includes('never seen')));
  check('有「没见过」这一项', Boolean(never.asElement()));
  await never.asElement().click();
  await press(page, 'Continue');

  // 没见过：从第一步学起。单字词没有「字」这一页，没有搭配的词没有「搭配」这一页
  const STEPS = [['character', '/character-learning'], ['word', '/word-learning'], ['collocation', '/collocation-learning'], ['sentence', '/sentence-learning']];
  const first = Array.from(word).length > 1 ? '/character-learning' : '/word-learning';
  await arrive(page, first);
  const visited = [];
  while (pathOf(page) !== '/exercise') {
    const at = pathOf(page);
    const index = STEPS.findIndex(([, path]) => path === at);
    check(`学习页 ${at}`, index >= 0 && !visited.includes(at) && visited.every((v) => STEPS.findIndex(([, path]) => path === v) < index));
    visited.push(at);
    const [step] = STEPS[index];
    await page.waitForFunction((s) => document.querySelector('[data-step][aria-current="step"]')?.dataset.step === s && document.querySelector('main:not([aria-busy])'), { timeout: 10000 }, step);
    check(`${at} 上是这个词`, (await pageText(page)).includes(word), word);
    await press(page, step === 'sentence' ? 'Start practice' : 'Continue');
    await page.waitForFunction((p) => window.location.pathname !== p, { timeout: 10000 }, at);
  }
  check('词、例句两页都走过', visited.includes('/word-learning') && visited.includes('/sentence-learning'), visited.join(' → '));

  const { ended, answered } = await practice(page, word);
  check('练习做完停在小结', ended === 'summary' && answered > 0, `作答 ${answered} 次`);
  check('小结上是这个词', (await pageText(page)).includes(word), word);
  await press(page, 'See my progress');
  await arrive(page, '/learning-dashboard');
  await context.close();
}

async function contrast(browser, errors) {
  console.log('\n== B. 练完带出易混淆词 ==');
  const { context, page } = await newVisitor(browser, errors);
  await page.goto(BASE + '/', { waitUntil: 'networkidle2' });
  await answerLevel(page, 4); // 一、二级的练习有别的题型，这里走四级的
  const pair = await page.evaluate(async () => {
    const { pairs } = await (await fetch('/api/confusable/pairs?limit=20')).json();
    return pairs.find((p) => p.word1.hanzi && p.word2.hanzi && p.questions?.length > 1);
  });
  check('词库里有带小测的词对', Boolean(pair), pair && `${pair.word1.hanzi} 和 ${pair.word2.hanzi}`);

  // 正在练这一对的目标词。两个词都复习过几天才解锁辨析，一次走不到：假装服务器说该辨析了，只换这一个回答
  await page.evaluate(({ id, hanzi }) => {
    const guest = localStorage.getItem('learningSystem.guestId');
    localStorage.setItem(`learningSession:${guest}`, JSON.stringify({ wordId: id, word: hanzi, module: 'exercise', lastUpdated: new Date().toISOString() }));
  }, pair.word1);
  await page.setRequestInterception(true);
  page.on('request', (request) => {
    if (new URL(request.url()).pathname === `/api/confusable/for-word/${pair.word1.id}`) {
      void request.respond({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, pair_id: pair.id, attempted: false }) });
    } else void request.continue();
  });
  await page.goto(BASE + '/exercise', { waitUntil: 'networkidle2' });
  const { answered } = await practice(page, pair.word1.hanzi);
  check('练习做完', answered > 0, `作答 ${answered} 次`);
  await arrive(page, '/confusable-words');
  check('带来的是这一对', new URL(page.url()).searchParams.get('pair') === String(pair.id), page.url());
  const title = await page.waitForSelector('main h1', { timeout: 10000 }).then((el) => el.evaluate((e) => e.textContent));
  check('标题是这两个词', title.includes(pair.word1.hanzi) && title.includes(pair.word2.hanzi), title);

  await press(page, 'See the difference');
  // 展开以后主按钮一道道带去小测，每道选一个，都答完才是「See my progress」
  await press(page, 'Quick check');
  for (let i = 0; i < pair.questions.length; i++) {
    if (i > 0) await press(page, 'Next question');
    await sleep(900); // 滚到这一题
    const option = await page.$(`[data-quiz-question="${i}"] button[data-state="idle"]:not([disabled])`);
    check(`小测第 ${i + 1} 题能答`, Boolean(option));
    await option.click();
    await page.waitForSelector('[data-quiz-result]', { timeout: 5000 });
  }
  await press(page, 'See my progress');
  await arrive(page, '/learning-dashboard');
  await context.close();
}

(async () => {
  const browser = await puppeteer.launch({ executablePath: CHROME, headless: 'new' });
  const errors = [];
  let failed = 0;
  const journeys = [() => firstWord(browser, errors, 4), () => firstWord(browser, errors, 3), () => contrast(browser, errors)];
  for (const journey of journeys) {
    try {
      await journey();
    } catch (e) {
      failed += 1;
      console.log(`  ✗ 停在这一步: ${e.message.split('\n')[0]}`);
    }
  }
  console.log('\n页面 JS 错误:', errors.length ? errors : '无');
  await browser.close();
  const ok = failed === 0 && errors.length === 0;
  console.log(ok ? '\n✅ 学习旅程测试通过' : `\n❌ 学习旅程测试失败（${failed} 段没走完，页面错误 ${errors.length} 个）`);
  process.exit(ok ? 0 : 1);
})();
