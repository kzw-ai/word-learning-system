"""一、二级词的浏览器回归：字页的部件讲解、单字词恢复字页、词页的带出的词、选等级。用法、前置准备见 tests/README.md「网页浏览器回归」；
后端的数据库副本里要先导入一、二级的素材（scripts/import_hsk12.py，带上 --parts 和 --extras）。

  python3 tests/web/beginner.py            # 全部
  python3 tests/web/beginner.py walk       # 只跑名字里含 walk 的（十个有代表性的词；WALK_WORDS=all 时库里的一、二级词全走，约 500 个，要几个小时）
  WALK_WORDS=水,学生 SHOTS=<目录> python3 tests/web/beginner.py walk   # 只走这几个词，每一步截图

前端地址取 WEB_BASE，后端 WEB_API，数据库副本 WEB_DB（同 learning_flow.py）。"""
import json
import os
import re
import sqlite3
import sys
import traceback
import urllib.request

from playwright.sync_api import sync_playwright

from beginner_practice import expected_kinds, go_on, solve
from review_round import serve_audio
from helpers import BASE, MOBILE, current_identity, guest_page, guest_state, local, ok, results, seed, skip_intro, wait_until

API = os.environ.get('WEB_API', 'http://127.0.0.1:5004').rstrip('/')
DB = os.environ.get('WEB_DB', '/tmp/webtests.db')
SHOTS = os.environ.get('SHOTS')
# walk 默认走的：带出别的词的、不带的单字词，没有搭配的，两个字、三个字、四个字的，补部件和手写的，两个字一样的
WALK = ['水', '请', '吗', '我', '学生', '妈妈', '什么', '电影院', '没关系', '不好意思']
STEPS = ['character', 'word', 'collocation', 'sentence', 'exercise']
PATHS = {'character': '/character-learning', 'word': '/word-learning', 'collocation': '/collocation-learning',
         'sentence': '/sentence-learning', 'exercise': '/exercise'}


def rows(sql, *args):
    con = sqlite3.connect(DB)
    try:
        return con.execute(sql, args).fetchall()
    finally:
        con.close()


def get(path):
    with urllib.request.urlopen(API + path) as resp:
        return json.load(resp)


def beginner_words():
    """库里的一、二级词 {汉字: 接口返回}"""
    words = [get(f'/word/{word_id}') for (word_id,) in rows('SELECT id FROM word WHERE hsk_level IN (1, 2) ORDER BY id')]
    return {w['hanzi']: w for w in words}


def path_of(page):
    return page.url.split('?')[0][len(BASE):]


def step_states(page):
    """步骤条上五段各是什么状态"""
    return page.evaluate("() => Object.fromEntries([...document.querySelectorAll('[data-step]')].map(s => [s.dataset.step, s.dataset.state]))")


def arrive(page, step):
    """到了这一步，而且词已经显示出来"""
    page.wait_for_url('**' + PATHS[step], timeout=15000)
    if step == 'exercise':
        page.wait_for_selector('[data-round-progress]', timeout=15000)
    else:
        page.wait_for_function("(s) => document.querySelector('[data-step][aria-current=\"step\"]')?.dataset.step === s"
                               " && document.querySelector('main:not([aria-busy])')", arg=step, timeout=15000)
    page.wait_for_timeout(650)   # 换页后才出现的按钮头半秒不收点击


def shot(page, name):
    if SHOTS:
        os.makedirs(SHOTS, exist_ok=True)
        page.wait_for_timeout(300)
        page.screenshot(path=f'{SHOTS}/{name}.png')


def main_button(page, name='Continue'):
    page.get_by_role('button', name=name, exact=True).click()


def self_check(page, guest, word, choice='I’ve never seen this word.'):
    """自评这个词，选一项，点 Continue。返回自评页上写的从哪里开始"""
    seed(page, guest, word['id'], word['hanzi'], 'entrance', when='2031-01-01T00:00:00.000Z')
    page.goto(f"{BASE}/word-learning-entrance?wordId={word['id']}")
    page.locator('[data-target-word]').wait_for(timeout=15000)
    page.wait_for_timeout(700)
    page.get_by_text(choice).click()
    note = page.locator('[aria-live="polite"]').first.inner_text()
    shot(page, f"{word['hanzi']}-0-self-check")
    main_button(page)
    return note


def t_walk(browser):
    """一、二级的词：没见过 → 该有的每一步都走到 → 练习全答对 → 小结"""
    chosen = os.environ.get('WALK_WORDS', ','.join(WALK))
    for hanzi, word in beginner_words().items():
        if chosen != 'all' and hanzi not in chosen.split(','):
            continue
        ctx, page, guest = guest_page(browser)
        errors = []
        page.on('pageerror', lambda e, errors=errors: errors.append(str(e)))
        serve_audio(page)   # 录音没拷过来的话，听音题会被去掉
        questions = []

        def on_response(resp, questions=questions):
            if re.search(r'/api/learning/word/\d+/exercises', resp.url) and resp.ok:
                questions[:] = resp.json()['data']['questions']
        page.on('response', on_response)
        chars = word['characters']
        noted = any(c.get('parts') or c.get('note') for c in chars)
        expected = [s for s in STEPS if not (s == 'character' and len(chars) == 1 and not noted)
                    and not (s == 'collocation' and not word['collocations'])]
        note = self_check(page, guest, word)
        starts = 'characters' if len(chars) > 1 else 'character' if noted else 'word itself'
        ok(f'{hanzi}: self-check says where it starts', note == f'You’ll start with the {starts}.')
        visited = []
        for number, step in enumerate(expected, 1):
            arrive(page, step)
            visited.append(step)
            shot(page, f'{hanzi}-{number}-{step}')
            if step == 'exercise':
                break
            text = page.locator('main').inner_text()
            if step == 'character':
                ok(f'{hanzi}: every character has its note', all((c.get('note') or '')[:12] in re.sub(r'\s+', ' ', text) for c in chars))
            if step == 'word':
                ok(f'{hanzi}: words built from it are listed on the word page, and nothing about its parts',
                   all(b['hanzi'] in text and b['pinyin'] in text for b in word.get('builds', []))
                   and ('Words with' in text) == bool(word.get('builds'))
                   and 'More with' not in text and 'How to write it' not in text)
            if step == 'sentence':
                ok(f'{hanzi}: every example is there', page.get_by_role('button', name=re.compile(r'^(Play sentence \d|Stop)$')).count() == len(word['examples']))
            states = step_states(page)
            done = STEPS[:STEPS.index(step)]
            ok(f'{hanzi}: step bar on {step}', all(states[s] == ('done' if s in expected else 'skipped') for s in done))
            main_button(page, 'Start practice' if step == 'sentence' else 'Continue')
        ok(f'{hanzi}: steps {" > ".join(visited)}', visited == expected)
        for question in list(questions):
            ok(f"{hanzi}: {question['id']} answered right", solve(page, question) == 'correct')
            shot(page, f"{hanzi}-6-{question['id'].split('-')[-1]}-{question['type']}")
            go_on(page)
        done = wait_until(page, lambda: page.locator('[data-summary]').count() > 0, 10000)
        kinds = [q['type'] for q in questions]
        # 四个字的只有「不好意思」一个，没有一样长的词当干扰项，不出听音题
        ok(f'{hanzi}: {len(questions)} questions, then the summary', done and expected_kinds(hanzi, kinds if len(chars) < 4 else ['listen', *kinds])
           and kinds.count('collocation') == len(word['collocations']))
        page.wait_for_timeout(800)
        shot(page, f'{hanzi}-9-summary')
        level = rows('SELECT hsk_level FROM word WHERE id = ?', word['id'])[0][0]
        modules = [m for (m,) in rows('SELECT DISTINCT module_type FROM learning_session WHERE user_id = ? AND word_id = ?', guest, word['id'])]
        ok(f'{hanzi} (HSK {level}): a session for every step', set(modules) == {'entrance', *expected})
        ok(f'{hanzi}: no page errors', not errors)
        ctx.close()


def t_back_and_resume(browser):
    """单字词的字页：返回、刷新、离开再回来都停在该停的那一步；没有讲解的单字词（三、四级）仍然没有字页"""
    word = next(w for w in beginner_words().values() if len(w['characters']) == 1 and w['characters'][0].get('parts'))
    ctx, page, guest = guest_page(browser)
    # 首页只接着学所选那一级的词
    level = rows('SELECT hsk_level FROM word WHERE id = ?', word['id'])[0][0]
    page.request.put(f'{BASE}/api/users/{guest}/hsk-level', headers={'X-Guest-Id': guest}, data={'level': level})
    self_check(page, guest, word)
    arrive(page, 'character')
    ok('back: the character page has no step before it', page.locator('button').first.get_attribute('aria-label') == 'Back to home')
    page.keyboard.press('ArrowLeft')
    page.wait_for_timeout(1000)
    ok('back: ArrowLeft stays on the character page', path_of(page) == PATHS['character'])
    main_button(page)
    arrive(page, 'word')
    page.keyboard.press('ArrowLeft')
    arrive(page, 'character')
    ok('back: the word page goes back to the character page', path_of(page) == PATHS['character'])
    page.go_back()
    arrive(page, 'word')
    page.get_by_role('button', name='Characters', exact=False).first.click()
    arrive(page, 'character')
    ok('back: the step bar opens the character page', path_of(page) == PATHS['character'])
    page.reload()
    arrive(page, 'character')
    ok('resume: reload stays on the character page', path_of(page) == PATHS['character'])
    ok('resume: the position is saved as the character step',
       wait_until(page, lambda: guest_state(page, guest).get('module') == 'character', 8000)
       and (local(page, guest) or {}).get('entryModule') == 'character')
    # 词的数据还没到时，步骤条上的「Characters」也已经是做过的，不先灰一下再变蓝
    main_button(page)
    arrive(page, 'word')
    held = []
    page.route(re.compile(r'/word/\d+$'), lambda route: held.append(route))
    page.reload()
    page.wait_for_selector('[data-step]')
    wait_until(page, lambda: held, 8000)
    ok('resume: the character step counts as done while the word is loading', step_states(page)['character'] == 'done')
    page.unroute(re.compile(r'/word/\d+$'))   # 扣住的请求随着放行
    arrive(page, 'word')
    page.get_by_role('button', name='Characters', exact=False).first.click()
    arrive(page, 'character')
    page.locator('button').first.click()
    page.wait_for_url(BASE + '/', timeout=15000)
    button = page.get_by_role('button', name=f"Continue {word['hanzi']}", exact=True).last
    button.wait_for(timeout=15000)
    page.wait_for_timeout(700)
    button.click()
    arrive(page, 'character')
    ok('resume: Continue on the home page goes back to the character page', path_of(page) == PATHS['character'])
    ctx.close()

    # 三、四级的单字词：字页照旧跳到词页，词页上照旧有怎么写
    plain = rows("""SELECT w.id, c.character FROM word w JOIN character c ON c.word_id = w.id
                    WHERE w.hsk_level = 4 GROUP BY w.id HAVING COUNT(*) = 1 LIMIT 1""")[0]
    ctx, page, guest = guest_page(browser)
    seed(page, guest, *plain, 'character', when='2031-01-01T00:00:00.000Z', extra={'entryModule': 'character'})
    page.goto(BASE + PATHS['character'])
    arrive(page, 'word')
    ok('HSK 4 single character: still goes straight to the word page', step_states(page)['character'] == 'skipped')
    ok('HSK 4 single character: still shows how to write it there', wait_until(page, lambda: 'How to write it' in page.locator('main').inner_text(), 5000))
    ctx.close()


def t_parts(browser):
    """部件：黑的笔画正好是它那几笔；三个部件、长释义不出框；分不出笔画的单独显示部件；取不到笔画数据时也有部件可看"""
    words = beginner_words()
    word = next(w for w in words.values() if len(w['characters']) == 1 and len(w['characters'][0].get('parts', [])) == 2)
    char = word['characters'][0]
    # 不用 service worker：它从缓存里给的笔画数据，测试拦不住
    ctx = browser.new_context(**MOBILE, service_workers='block')
    page = ctx.new_page()
    page.goto(BASE + '/')
    skip_intro(page)
    guest = current_identity(page)
    seed(page, guest, word['id'], word['hanzi'], 'character', when='2031-01-01T00:00:00.000Z', extra={'entryModule': 'character'})
    page.goto(BASE + PATHS['character'])
    arrive(page, 'character')
    parts = page.get_by_role('list', name='Parts').get_by_role('listitem')
    dark = parts.evaluate_all("(items) => items.map(li => [...li.querySelectorAll('path')].map((p, i) => p.getAttribute('fill') === '#0e1433' ? i : -1).filter(i => i >= 0))")
    ok('parts: the dark strokes are the ones of that part', dark == [p['strokes'] for p in char['parts']])

    def show(parts_shown, block_strokes=False):
        fake = {**word, 'characters': [{**char, 'parts': parts_shown}]}
        page.route(re.compile(r'/word/\d+$'), lambda route: route.fulfill(status=200, content_type='application/json', body=json.dumps(fake)))
        if block_strokes:
            page.route('**/hanzi-data/**', lambda route: route.abort())
        page.goto(BASE + PATHS['character'])
        arrive(page, 'character')
        inside = page.evaluate("""() => { const list = document.querySelector('[aria-label="Parts"]').getBoundingClientRect();
            return [...document.querySelectorAll('[aria-label="Parts"] *')].every(e => { const r = e.getBoundingClientRect();
              return e.classList.contains('sr-only') || !r.width || (r.left >= list.left - 1 && r.right <= list.right + 1); }); }""")
        page.unroute(re.compile(r'/word/\d+$'))
        return inside
    three = [{'part': '讠', 'role': 'meaning', 'meaning': 'speech'}, {'part': '身', 'role': 'sound', 'pinyin': 'shēn'},
             {'part': '寸', 'role': 'meaning', 'meaning': 'a very small length, about an inch'}]
    for width, height in ((390, 844), (375, 667), (360, 740), (320, 568)):
        page.set_viewport_size({'width': width, 'height': height})
        ok(f'parts: three parts and a long meaning stay inside at {width}x{height}', show(three))
        shot(page, f'parts-three-{width}')
        ok(f'parts: {word["hanzi"]} stays inside at {width}x{height}', show(char['parts']))
    text = page.get_by_role('list', name='Parts').inner_text()
    ok('parts: without stroke numbers the part itself is drawn', show(three) and page.locator('[aria-label="Parts"] svg').count() == 0
       and '身' in page.get_by_role('list', name='Parts').inner_text() and '身' not in text)
    ok('parts: without stroke data the part itself is drawn', show(char['parts'], block_strokes=True)
       and page.locator('[aria-label="Parts"] svg').count() == 0)
    ctx.close()


def t_levels(browser):
    """选等级：首页、设置页都有一到四级；选了一级，第一个词是一级的，进度按一级算"""
    ctx, page, guest = guest_page(browser)
    radios = page.get_by_role('radiogroup', name='Your level').get_by_role('radio')
    ok('levels: four on the home page', [r.strip() for r in radios.all_inner_texts()] == ['HSK 1', 'HSK 2', 'HSK 3', 'HSK 4'])
    ok('levels: HSK 4 unless chosen', page.get_by_role('radio', name='HSK 4').get_attribute('aria-checked') == 'true')
    first = {level: rows('SELECT id FROM word WHERE hsk_level = ? ORDER BY freq_rank, id LIMIT 1', level)[0][0] for level in (1, 2)}
    for level in (1, 2):
        page.get_by_role('radio', name=f'HSK {level}').click()
        word = get(f'/word/{first[level]}')['hanzi']
        ok(f'levels: HSK {level} starts with one of its own words', wait_until(
            page, lambda: 'Your first word' in page.locator('main').inner_text() and word in page.locator('main').inner_text(), 8000))
        ok(f'levels: HSK {level} says which word list it is', 'from the HSK\u00a03.0 list' in page.locator('main').inner_text())
    page.goto(BASE + '/settings')
    ok('levels: settings shows the one chosen', wait_until(
        page, lambda: page.get_by_role('radio', name='HSK 2').get_attribute('aria-checked') == 'true', 8000))
    page.get_by_role('radio', name='HSK 1').click()
    page.wait_for_timeout(1200)
    page.goto(BASE + '/learning-dashboard')
    total = rows('SELECT COUNT(*) FROM word WHERE hsk_level = 1')[0][0]
    ok('levels: progress counts HSK 1 words', wait_until(
        page, lambda: page.get_by_label(f'0 of {total} HSK 1 words studied').count() > 0, 8000))
    ctx.close()


TESTS = {'walk': t_walk, 'back and resume': t_back_and_resume, 'parts': t_parts, 'levels': t_levels}

if __name__ == '__main__':
    wanted = [a for a in sys.argv[1:] if not a.startswith('--')]
    if '--list' in sys.argv:
        print('\n'.join(TESTS))
        sys.exit()
    with sync_playwright() as p:
        browser = p.chromium.launch(channel='chrome')
        for name, test in TESTS.items():
            if wanted and not any(w in name for w in wanted):
                continue
            print(f'== {name}')
            try:
                test(browser)
            except Exception:
                traceback.print_exc()
                ok(f'{name}: ran to the end', False)
        browser.close()
    passed = sum(1 for _, good in results if good)
    print(f'{passed}/{len(results)} passed')
    sys.exit(passed != len(results))
