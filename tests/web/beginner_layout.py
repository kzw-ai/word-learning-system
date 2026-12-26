"""一、二级学习和练习里排得对不对（2026-12-26 美学审查以后改的）：句子按小句断行、结果面板不挡排好的句子、小结里同一个词合成一行、
释义的补充另起一行、揭晓时句子不跳、灰影均匀、只剩字形的部件不画。用法、前置准备同 beginner_practice.py。

  python3 tests/web/beginner_layout.py             # 全部
  python3 tests/web/beginner_layout.py clauses     # 只跑名字里含 clauses 的（--list 列出来）"""
import base64
import json
import re
import sys
import traceback

from pathlib import Path

from playwright.sync_api import sync_playwright

from beginner_practice import IDS, check, draw, feedback, made_question, open_practice, option, practice, rows, shot, solve, watch_questions
from helpers import BASE, ok, results, seed
from practice_edges import fresh, practice_until

ROOT = Path(__file__).resolve().parents[2]

# 每一小句：自然排开多宽、那一段有多宽、现在占几行。标着拼音的句子里一个词一格，标点跟着前面的词
CLAUSES = """() => [...document.querySelectorAll('main p[lang="zh-CN"]')].flatMap(p => {
  const words = [...p.querySelectorAll('span.inline-flex.items-end')], room = p.getBoundingClientRect().width, all = [];
  let now = [];
  words.forEach((word, i) => {
    now.push(word);
    if (!/[，。！？；：…]$/.test(word.textContent) && i < words.length - 1) return;
    const wide = now.reduce((n, w) => n + w.getBoundingClientRect().width + parseFloat(getComputedStyle(w).marginRight), 0);
    const lines = now.map(w => Math.round(w.getBoundingClientRect().bottom)).filter((y, k, ys) => k === 0 || Math.abs(y - ys[k - 1]) > 6).length;
    all.push({ text: now.map(w => w.textContent).join(''), fits: wide <= room, lines });
    now = [];
  });
  return all;
})"""


# 一张截图里各种灰度有多少像素（在空白页里解码，不用另装图片库）
GRAYS = """async data => { const image = new Image(); image.src = 'data:image/png;base64,' + data; await image.decode();
  const canvas = Object.assign(document.createElement('canvas'), { width: image.width, height: image.height }), pen = canvas.getContext('2d'); pen.drawImage(image, 0, 0);
  const { data: px } = pen.getImageData(0, 0, image.width, image.height), count = {};
  for (let i = 0; i < px.length; i += 4) { const gray = Math.round(px[i] * 0.299 + px[i + 1] * 0.587 + px[i + 2] * 0.114); count[gray] = (count[gray] ?? 0) + 1; }
  return Object.entries(count).map(([gray, n]) => [Number(gray), n]); }"""


def open_page(page, guest, module, word_id, word):
    seed(page, guest, word_id, word, module, when='2031-01-01T00:00:00.000Z', extra={'entryModule': module, 'vksLevel': 'B'})
    page.goto(f'{BASE}/{module}-learning')
    page.locator('main:not([aria-busy]) [lang="zh-CN"]').first.wait_for(state='attached', timeout=15000)
    page.wait_for_timeout(900)


def t_clauses(browser):
    """例句：一行放得下的小句不从中间断开，换成窄屏、再换回来也是。三、四级一样"""
    ctx, page, guest = fresh(browser, reduced_motion='reduce')
    chosen = [(IDS[word], word) for word in ('学生', '老师', '虽然')]
    chosen += [(rows("SELECT example.word_id FROM example JOIN word ON word.id = example.word_id WHERE word.hsk_level IN (3, 4) AND sentence LIKE '%，%，%' ORDER BY example.id")[n][0], '') for n in (0, 5, 9)]
    split, seen = [], 0
    for word_id, word in chosen:
        page.set_viewport_size({'width': 390, 'height': 844})
        open_page(page, guest, 'sentence', word_id, word or '词')
        for width in (390, 320, 390):
            page.set_viewport_size({'width': width, 'height': 844})
            page.wait_for_timeout(150)
            now = page.evaluate(CLAUSES)
            seen += len(now)
            split += [(width, clause['text']) for clause in now if clause['fits'] and clause['lines'] > 1]
        shot(page, f'clauses-{word_id}', 200)
    ok(f'clauses: none of {seen} that fits on a line is split {split[:4]}', seen > 40 and not split)
    ctx.close()


def t_parts(browser):
    """几个部件都只剩字形的不画部件，讲解还在；古字形画的是它、现在看不出来的写「Once showed」"""
    ctx, page, guest = fresh(browser)
    open_page(page, guest, 'character', IDS['这'], '这')
    ok('parts: 这 has no row of plain shapes', page.locator('ul[aria-label="Parts"]').count() == 0 and page.get_by_text('Only a shape').count() == 0)
    ok('parts: the explanation is still there', page.get_by_text('to go to meet someone').count() == 1)
    open_page(page, guest, 'character', IDS['天'], '天')
    said = [re.sub(r'\s+', ' ', item) for item in page.locator('ul[aria-label="Parts"] li p').all_inner_texts()]
    ok(f'parts: says what it once showed {said}', any('Once showed the head' in item for item in said) and not any('old form' in item for item in said))
    ctx.close()


def t_order_result(browser):
    """连词成句答完：英文在上面的画板里，面板不再写；排好的那几行整个露在面板上面。词块的字离边 11px。用字最多的几句，都连错两次"""
    plain = lambda text: re.sub(r'\s+', ' ', text).replace('’', "'")
    for name, (width, height) in {'390x844': (390, 844), '360x740': (360, 740), '375x667': (375, 667), '320x568': (320, 568)}.items():
        ctx, page, guest = fresh(browser, viewport={'width': width, 'height': height}, reduced_motion='reduce')
        for word in ('晴', '右边', '机场'):
            question = made_question(word)['order']
            body = json.dumps({'success': True, 'data': {'word': word, 'wordId': IDS[word], 'definition': '', 'source': 'authored', 'reviewTypes': None, 'questions': [question]}})
            page.route('**/api/learning/word/*/exercises*', lambda route, _request=None, body=body: route.fulfill(status=200, content_type='application/json', body=body))
            open_practice(page, guest, word)
            tiles = question['order']['tiles']
            if name == '390x844':
                pad = page.locator('[data-bank] button').first.evaluate('b => getComputedStyle(b).paddingLeft')
                ok(f'order result {word}: 11px beside the words {pad}', pad == '11px')
            solve(page, question, False)
            page.wait_for_timeout(700)
            english, said = plain(question['order']['translation']), plain(page.locator('[data-feedback]').inner_text())
            ok(f'order result {name} {word}: the English is not written again', english[:15] in plain(page.locator('[data-stem]').inner_text()) and english[:15] not in said)
            # 照词块量，不照外面那层
            seen = page.evaluate("""() => { const tiles = [...document.querySelectorAll('[data-line] button')].map(b => b.getBoundingClientRect()), page = document.querySelector('[data-screen-scroll]').getBoundingClientRect(),
              sheet = document.querySelector('[data-feedback]').getBoundingClientRect();
              return [Math.min(...tiles.map(t => t.top)) - page.top, Math.min(sheet.top, page.bottom) - Math.max(...tiles.map(t => t.bottom))].map(Math.round); }""")
            ok(f'order result {name} {word}: the {len(tiles)} words show above it {seen}', min(seen) >= 0)
            shot(page, f'order-result-{name}-{word}')
            page.unroute('**/api/learning/word/*/exercises*')
        ctx.close()


def t_summary(browser):
    """小结：同一个词听错、选错、补错合成一行，下面写考过哪几样；意思写全。排错的整句按小句断行"""
    ctx, page, guest = fresh(browser)
    questions = watch_questions(page)
    open_practice(page, guest, '水')
    practice(page, questions, wrong=('listen', 'definition', 'part', 'order', 'collocation', 'write', 'type', 'meaning'))
    page.wait_for_timeout(500)
    shot(page, 'summary-rows')
    found = page.locator('[data-summary] li').all_inner_texts()
    words = page.locator('[data-summary] li p[lang="zh-CN"]').evaluate_all("list => list.map(p => (p.querySelector('[aria-hidden]') ?? p).textContent)")
    ok(f'summary: every word or sentence once {words}', len(words) == len(set(words)) > 1)
    ok(f'summary: what was asked about it is on one line {found[:1]}', sum(len(re.findall(r'\b(?:Listening|Meaning|Character)\b', row)) >= 2 and ' · ' in row for row in found) == 1)
    cut = page.locator('[data-summary] li p').evaluate_all('list => list.filter(p => p.scrollHeight > p.clientHeight + 1).length')
    ok('summary: nothing is cut off', cut == 0)
    ctx.close()


PHOTO = """() => { const meaning = document.querySelector('section[aria-label="Meaning"]'), photo = meaning.querySelector('img'), text = meaning.firstElementChild;
  const broken = [], walk = document.createTreeWalker(text, NodeFilter.SHOW_TEXT);
  while (walk.nextNode()) for (const word of walk.currentNode.textContent.matchAll(/[A-Za-z]+/g)) { const r = document.createRange(); r.setStart(walk.currentNode, word.index); r.setEnd(walk.currentNode, word.index + word[0].length);
    if (new Set([...r.getClientRects()].map(b => Math.round(b.top))).size > 1) broken.push(word[0]); }
  const t = text.getBoundingClientRect(), p = photo?.getBoundingClientRect();
  return { shown: Boolean(photo?.naturalWidth), beside: Boolean(p) && p.left >= Math.max(t.right, ...[...text.querySelectorAll('span')].map(e => e.getBoundingClientRect().right)) + 6 && p.right <= innerWidth - 12, wide: Math.round(t.width), broken }; }"""


def t_photo(browser):
    """词页的图：在意思右边，长单词不从中间断开、不压到图上；没有照片的词、三、四级的词没有；取不到时意思占满一行"""
    ctx, page, guest = fresh(browser)
    # 「好看」现在没有图：给它配上，看断不开的 good‑looking 会不会压到图上
    picture = json.loads((ROOT / 'data/word_photos.json').read_text(encoding='utf-8'))['photos']['苹果']['file']
    page.route(re.compile(rf"/word/{IDS['好看']}$"), lambda route: (lambda reply: route.fulfill(response=reply, json={**reply.json(), 'photo': f'/word-photos/{picture}'}))(route.fetch()))
    for word in ('苹果', '休息', '超市', '好看'):
        for size in ((390, 844), (360, 740), (320, 568)):
            page.set_viewport_size({'width': size[0], 'height': size[1]})
            open_page(page, guest, 'word', IDS[word], word)
            now = page.evaluate(PHOTO)
            ok(f'photo: {word} at {size[0]} {now}', now['shown'] and now['beside'] and not now['broken'])
        shot(page, f'photo-{word}', 200)
    page.set_viewport_size({'width': 390, 'height': 844})
    old = rows("SELECT w.id FROM word w WHERE w.hsk_level = 4 ORDER BY w.id LIMIT 1")[0][0]
    for name, word_id in (('因为', IDS['因为']), ('HSK 4', old)):
        open_page(page, guest, 'word', word_id, name if word_id != old else '词')
        now = page.evaluate(PHOTO)
        ok(f'photo: none for {name}', not now['shown'] and now['wide'] == 350)
    page.route('**/word-photos/**', lambda route: route.fulfill(status=404, body=''))
    open_page(page, guest, 'word', IDS['猫'], '猫')
    now = page.evaluate(PHOTO)
    ok(f'photo: missing, the meaning takes the whole line {now}', not now['shown'] and not now['beside'] and now['wide'] == 350)
    ctx.close()


def t_definition(browser):
    """释义题：最后的补充另起一行、小一号；短的不拆。三、四级照旧"""
    ctx, page, guest = fresh(browser)
    questions = watch_questions(page)
    open_practice(page, guest, '日')
    question = practice_until(page, questions, 'definition')
    sizes = page.evaluate("""() => { const leaf = text => [...document.querySelectorAll('[data-stem] span')].filter(s => s.textContent.replace(/\\u00a0/g, ' ').includes(text)).pop();
      const main = leaf('day'), aside = leaf('(used in dates)'); return [main, aside].map(e => [e.textContent.replace(/\\u00a0/g, ' '), parseFloat(getComputedStyle(e).fontSize), Math.round(e.getBoundingClientRect().top)]); }""")
    ok(f"definition: the note is below, smaller {question['question']} {sizes}", sizes[0][0] == 'day' and sizes[1][0] == '(used in dates)' and sizes[1][1] < sizes[0][1] - 4 and sizes[1][2] > sizes[0][2])
    shot(page, 'definition-aside')
    ctx.close()


def t_reveal(browser):
    """写字题揭晓：空位里填上字、标上拼音，每个词都还在原来的地方，逗号还挨着字"""
    ctx, page, guest = fresh(browser, reduced_motion='reduce')
    questions = watch_questions(page)
    open_practice(page, guest, '学生')
    question = practice_until(page, questions, 'write')
    where = """() => { const p = document.querySelector('[data-stem] p').getBoundingClientRect(); return [...document.querySelectorAll('[data-stem] span.inline-flex.items-end')]
      .map(w => [...w.children].map(c => { const r = c.getBoundingClientRect(); return [r.left - p.left, r.right - p.left, r.bottom - p.top].map(Math.round); })); }"""
    before = page.evaluate(where)
    shot(page, 'reveal-1')
    draw(page, question['correctAnswer'])
    check(page)
    feedback(page)
    page.wait_for_timeout(700)
    after = page.evaluate(where)
    shot(page, 'reveal-2')
    ok(f'reveal: no word moves {[(a, b) for a, b in zip(before, after) if a != b]}', len(before) > 3 and before == after)
    ctx.close()


def t_shade(browser):
    """补部件：选中的灰着放进空位，笔画交叠的地方不更深"""
    ctx, page, guest = fresh(browser, device_scale_factor=2, reduced_motion='reduce')
    questions = watch_questions(page)
    blank, worst = ctx.new_page(), {}
    for word in ('请', '电影院'):
        open_practice(page, guest, word)
        question = practice_until(page, questions, 'part')
        for char in [o if isinstance(o, str) else o.get('part') for o in question['part']['options']]:
            option(page, char).click()
            page.wait_for_timeout(120)
            # 只留灰影，底换成白的
            tile = page.locator('main svg[viewBox="0 0 1024 1024"]').filter(has=page.locator('rect')).first
            tile.evaluate("""svg => { svg.style.background = '#fff'; const inner = svg.querySelector('rect').parentElement; [...svg.children].forEach(c => { if (!c.contains(inner)) c.style.display = 'none'; });
              [...inner.children].forEach((c, i, all) => { c.style.visibility = i === all.length - 1 ? '' : 'hidden'; }); }""")
            image = base64.b64encode(tile.screenshot()).decode()
            tile.evaluate("svg => svg.querySelectorAll('*').forEach(c => { c.style.display = ''; c.style.visibility = ''; })")
            dark = {value: n for value, n in blank.evaluate(GRAYS, image) if value < 235}
            usual = max(dark, key=dark.get)
            worst[char] = sum(n for value, n in dark.items() if value < usual - 12)
    ok(f'shade: one even gray {worst}', len(worst) >= 4 and not any(worst.values()))
    ctx.close()


TESTS = {'clauses': t_clauses, 'parts': t_parts, 'order result': t_order_result, 'summary': t_summary, 'definition': t_definition, 'photo': t_photo, 'reveal': t_reveal, 'shade': t_shade}

if __name__ == '__main__':
    wanted = [a for a in sys.argv[1:] if not a.startswith('--')]
    if '--list' in sys.argv:
        print('\n'.join(TESTS))
        sys.exit()
    with sync_playwright() as p:
        chrome = p.chromium.launch(channel='chrome')
        for name, test in TESTS.items():
            if wanted and not any(w in name for w in wanted):
                continue
            print(f'== {name}')
            try:
                test(chrome)
            except Exception:
                traceback.print_exc()
                ok(f'{name}: ran to the end', False)
        chrome.close()
    passed = sum(1 for _, good in results if good)
    print(f'{passed}/{len(results)} passed')
    sys.exit(passed != len(results))
