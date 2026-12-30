"""一、二级词的浏览器回归：字页的部件讲解、单字词恢复字页、词页的带出的词、选等级；新访客先说自己会多少中文、默认学一级，
声调入门，量词和变调的小字说明，学过的字收成一行。用法、前置准备见 tests/README.md「网页浏览器回归」；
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

from playwright.sync_api import Error as PlaywrightError, sync_playwright

from beginner_practice import expected_kinds, go_on, solve
from review_round import serve_audio
from helpers import (BASE, MOBILE, PASSWORD, chosen_level, current_identity, guest_page, guest_state, local, login, new_user, ok, open_settings,
                     put_state, register, results, seed, sign_out, sign_up_in_page, skip_intro, wait_until)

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


def plain_text(page):
    return page.locator('main').inner_text().replace('\u00a0', ' ')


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
    """选等级：首页、设置页都有一到四级（五级起有词才显示）；选了一级，第一个词是一级的，进度按一级算"""
    ctx, page, guest = guest_page(browser)
    radios = page.get_by_role('radiogroup', name='Your level').get_by_role('radio')
    ok('levels: every level with words is on the home page', wait_until(page, lambda: [level_name(r) for r in radios.all()] == [f'HSK {n}' for n in offered_levels()], 5000))
    first = {level: rows('SELECT id FROM word WHERE hsk_level = ? ORDER BY freq_rank, id LIMIT 1', level)[0][0] for level in (1, 2)}
    for level in (1, 2):
        page.get_by_role('radio', name=f'HSK {level}').click()
        word = get(f'/word/{first[level]}')['hanzi']
        # 一级的第一个词「一」单独看像一道横线：把前三个词一起摆出来
        face, caption = ('一二三', 'Your first words') if level == 1 else (word, 'Your first word')
        ok(f'levels: HSK {level} starts with one of its own words', wait_until(
            page, lambda: re.search(f'{caption}(?!s)', plain_text(page)) and word in face and face in page.locator('main').inner_text(), 8000))
        words = rows('SELECT COUNT(*) FROM word WHERE hsk_level = ?', level)[0][0]
        ok(f'levels: HSK {level} says how many words, from which list', f'{words} words · new HSK (2025)' in plain_text(page))
    for level in (3, 4):
        page.get_by_role('radio', name=f'HSK {level}').click()
        words = rows('SELECT COUNT(*) FROM word WHERE hsk_level = ?', level)[0][0]
        ok(f'levels: HSK {level} says it the same way', wait_until(page, lambda: f'{words} words · new HSK (2025)' in plain_text(page), 5000))
    ok('levels: never "3.0" or "2.0"', '3.0' not in plain_text(page) and '2.0' not in plain_text(page))
    page.get_by_role('radio', name='HSK 2').click()
    page.wait_for_timeout(800)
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




# ---------- 新访客先说自己会多少中文，默认学一级 ----------

ASK = 'How much Chinese do you know?'


def saved_level(user):
    """服务器上存的等级；没选过、没有档案时是 None"""
    found = rows('SELECT hsk_level FROM user_profile WHERE user_id = ?', user)
    return found[0][0] if found else None


def asked(page):
    return page.get_by_role('dialog', name=ASK)


def answer(page, level):
    asked(page).get_by_role('radio', name=f'HSK {level}').click()


def dots(page):
    return page.get_by_role('dialog').get_by_role('img', name=re.compile(r'^\d of \d$')).get_attribute('aria-label')


def first_visit(browser, **kwargs):
    ctx = browser.new_context(**(kwargs or MOBILE))
    page = ctx.new_page()
    page.set_default_timeout(15000)
    return ctx, page


def level_name(button):
    """这一格是哪一级。有五级时「HSK」只在最前面写一次，格子里只有数字，读屏器念的是全称"""
    return button.get_attribute('aria-label') or button.inner_text().strip()


def offered_levels():
    """给选的几级：一到四级，五级起有词才显示"""
    return [1, 2, 3, 4] + [n for n in (5, 6) if level_size(n)]


def shown_level(page):
    return level_name(page.get_by_role('radiogroup', name='Your level').locator('[aria-checked="true"]'))


def level_size(level):
    """词库里这一级有几个词"""
    return rows('SELECT COUNT(*) FROM word WHERE hsk_level = ?', level)[0][0]


def learned(user, *words, days=3):
    """直接写进库：这个人学过这几个一、二级词"""
    con = sqlite3.connect(DB, timeout=10)
    for i, word_id in enumerate(words):
        con.execute("INSERT INTO user_progress (user_id, word_id, mastery_level, review_count, next_review_suggested, last_studied, first_studied, created_at) "
                    "VALUES (?, ?, 0.8, 3, datetime('now', '+5 days'), datetime('now', ?), datetime('now', ?), datetime('now', ?))",
                    (user, word_id, *[f'-{days * 1440 - i} minutes'] * 3))
    con.commit()
    con.close()


def t_ask(browser):
    """第一次来先问会多少中文：选了就存、首页跟着变；说是新手的多看一页声调；不答直接跳过的按一级"""
    ctx, page = first_visit(browser)
    heard, spoken = [], []
    page.on('request', lambda r: '/api/audio/' in r.url and heard.append(r.url.rsplit('/', 1)[1]))
    page.expose_function('spokeAloud', lambda text: spoken.append(text))
    page.add_init_script("if (window.speechSynthesis) speechSynthesis.speak = u => window.spokeAloud(u.text)")
    page.goto(BASE + '/')
    asked(page).wait_for()
    guest = current_identity(page)
    ok('ask: HSK 1 is saved as soon as a new visitor opens the page', wait_until(page, lambda: saved_level(guest) == 1, 8000))
    options = [o.replace('\u00a0', ' ') for o in asked(page).get_by_role('radio').all_inner_texts()]
    count = {level: n for level, n in rows('SELECT hsk_level, COUNT(*) FROM word GROUP BY 1')}
    ok('ask: an answer for every level, each with its level and how many words', len(options) == len(offered_levels())
       and all(f'HSK {i} · {count[i]} words' in text for i, text in zip(offered_levels(), options)) and options[0].startswith('I’m new to Chinese'))
    ok('ask: nothing is chosen for them, and Next waits', asked(page).locator('[aria-checked="true"]').count() == 0
       and page.get_by_role('button', name='Next').is_disabled())
    shot(page, 'ask-1')
    answer(page, 3)
    ok('ask: the home page behind follows the answer', wait_until(page, lambda: shown_level(page) == 'HSK 3' and saved_level(guest) == 3, 8000))
    page.get_by_role('button', name='Next').click()
    ok('ask: HSK 3 goes straight to how it works', 'quick' in page.get_by_role('dialog').get_by_role('heading').inner_text() and dots(page) == '2 of 4')
    page.wait_for_timeout(600)
    page.get_by_role('button', name='Back').click()
    ok('ask: the answer is kept on the way back', asked(page).get_by_role('radio', name='HSK 3').get_attribute('aria-checked') == 'true')
    answer(page, 1)
    ok('ask: answering again saves the new one', wait_until(page, lambda: saved_level(guest) == 1, 8000) and dots(page) == '1 of 5')
    page.wait_for_timeout(600)
    page.get_by_role('button', name='Next').click()
    tones = page.get_by_role('dialog', name='The tone changes the word')
    ok('tones: someone new to Chinese sees the four tones next', tones.get_by_role('listitem').count() == 4
       and [t for t in ('mā', 'má', 'mǎ', 'mà') if t in tones.inner_text()] == ['mā', 'má', 'mǎ', 'mà'])
    shot(page, 'ask-2-tones')
    for tone in ('mā', 'má', 'mǎ', 'mà'):
        before = len(heard)
        tones.get_by_role('button', name=f'Play {tone}').click()
        wait_until(page, lambda: len(heard) > before, 5000)
        page.wait_for_timeout(900)
    ok('tones: each one plays its own recording, not a computer voice', len(set(heard)) == 4 and not spoken)
    for _ in range(3):
        page.get_by_role('button', name='Next').click()
        page.wait_for_timeout(300)
    page.get_by_role('button', name='Get started').click()
    ok('ask: then the first three words, which read as numbers', wait_until(
        page, lambda: 'Your first words' in plain_text(page) and '一二三' in page.locator('main').inner_text(), 8000))
    shot(page, 'ask-3-home')
    page.add_init_script("""window.levelsSeen = new Set(); new MutationObserver(() => {
        const on = document.querySelector('main [role="radiogroup"] [aria-checked="true"]'); if (on) window.levelsSeen.add(on.getAttribute('aria-label') || on.innerText.trim()); })
        .observe(document, { childList: true, subtree: true, attributes: true })""")
    page.reload()
    page.wait_for_timeout(2000)
    ok('ask: only once', page.get_by_role('dialog').count() == 0 and shown_level(page) == 'HSK 1')
    ok('ask: and no other level flashes by while the page loads', page.evaluate('[...window.levelsSeen]') == ['HSK 1'])
    page.get_by_role('button', name='Start my first word').click()
    page.locator('[data-target-word]').wait_for()
    ok('ask: and starts with 一', page.locator('[data-target-word]').inner_text() == '一')
    ctx.close()

    ctx, page = first_visit(browser)
    page.goto(BASE + '/')
    asked(page).wait_for()
    guest = current_identity(page)
    page.wait_for_timeout(700)
    page.get_by_role('button', name='Skip').click()
    ok('ask: Skip without an answer is HSK 1', wait_until(page, lambda: saved_level(guest) == 1, 8000) and shown_level(page) == 'HSK 1')
    ctx.close()

    ctx, page = first_visit(browser, viewport={'width': 1440, 'height': 900})
    page.goto(BASE + '/')
    asked(page).wait_for()
    guest = current_identity(page)
    page.wait_for_timeout(700)
    page.keyboard.press('Enter')
    ok('ask: Enter does nothing before an answer', asked(page).count() == 1)
    page.keyboard.press('2')
    page.keyboard.press('Enter')
    ok('ask: on a computer 2, then Enter', wait_until(page, lambda: saved_level(guest) == 2, 8000) and dots(page) == '2 of 4')
    page.wait_for_timeout(600)
    page.get_by_role('button', name='Back').click()
    asked(page).get_by_role('radio', name='HSK 4').click()
    page.keyboard.press('Enter')
    ok('ask: Enter after a mouse click goes on too', dots(page) == '2 of 4')
    ctx.close()


def t_start_level(browser):
    """默认的一级和选的等级存得住：断网、没存完就关、网慢时抢着点开始、两个标签页；学过词的老用户一概不动"""
    # 断网：没存上时说一声、不让按四级开始；恢复以后自己补存
    ctx, page = first_visit(browser)
    page.route('**/hsk-level', lambda route: route.abort())
    page.goto(BASE + '/')
    asked(page).wait_for()
    guest = current_identity(page)
    answer(page, 1)
    page.wait_for_timeout(700)
    page.get_by_role('button', name='Skip').click()
    ok('start level: says when it could not be saved', wait_until(
        page, lambda: page.get_by_role('alert').filter(has_text='Couldn’t save your level').count() == 1, 20000))
    ok('start level: and still shows the answer', shown_level(page) == 'HSK 1' and saved_level(guest) is None)
    shot(page, 'start-unsaved')
    page.wait_for_timeout(600)
    page.get_by_role('button', name='Start my first word').click()
    page.wait_for_timeout(3000)
    ok('start level: does not start with an HSK 4 word instead', path_of(page) == '/')
    page.unroute('**/hsk-level')
    page.get_by_role('button', name='Start my first word').click()
    page.locator('[data-target-word]').wait_for()
    ok('start level: starting again once online saves it first', saved_level(guest) == 1 and page.locator('[data-target-word]').inner_text() == '一')
    ctx.close()

    # 没存完就关了页面：下次打开补存
    ctx, page = first_visit(browser)
    page.route('**/hsk-level', lambda route: None)
    page.goto(BASE + '/')
    asked(page).wait_for()
    guest = current_identity(page)
    answer(page, 2)
    page.wait_for_timeout(700)
    page.get_by_role('button', name='Skip').click()
    page.close()
    page = ctx.new_page()
    page.goto(BASE + '/')
    ok('start level: an answer cut off by closing the page is saved next time', wait_until(page, lambda: saved_level(guest) == 2, 10000)
       and wait_until(page, lambda: shown_level(page) == 'HSK 2' and '一起' in page.locator('main').inner_text(), 8000)
       and page.get_by_role('dialog').count() == 0 and chosen_level(page)['saved'])
    ctx.close()

    # 网慢、手快：还不知道是不是新来的就点了开始，等知道了先问他
    ctx, page = first_visit(browser)
    held = []
    page.route(re.compile('/dashboard|/due'), lambda route: held.append(route))
    page.goto(BASE + '/')
    page.get_by_role('button', name='Start my first word').click()
    page.wait_for_timeout(1500)
    ok('start level: a quick tap on a slow network waits', path_of(page) == '/' and page.get_by_role('dialog').count() == 0
       and page.locator('button[aria-busy="true"]').count() == 1)
    page.unroute(re.compile('/dashboard|/due'))   # 扣住的请求随着放行
    ok('start level: then asks first', wait_until(page, lambda: asked(page).count() == 1, 8000) and path_of(page) == '/')
    ctx.close()

    # 统计取不到（服务器出错）：没有学习位置、没有到期的，照样按一级开始
    ctx, page = first_visit(browser)
    page.route('**/dashboard*', lambda route: route.fulfill(status=500, body='{}'))
    page.goto(BASE + '/')
    page.wait_for_timeout(2500)
    guest = current_identity(page)
    page.get_by_role('button', name='Start my first word').click()
    page.locator('[data-target-word]').wait_for()
    ok('start level: still HSK 1 when the numbers can’t be loaded', saved_level(guest) == 1 and page.locator('[data-target-word]').inner_text() == '一')
    ctx.close()

    # 两个标签页：一个选了四级，另一个后来跳过，不改回一级；慢的那次默认值到得晚，也不盖掉选的
    ctx, one = first_visit(browser)
    one.goto(BASE + '/')
    asked(one).wait_for()
    guest = current_identity(one)
    wait_until(one, lambda: saved_level(guest) == 1, 8000)
    two = ctx.new_page()
    two.goto(BASE + '/')
    asked(two).wait_for()
    answer(one, 4)
    wait_until(one, lambda: saved_level(guest) == 4, 8000)
    two.wait_for_timeout(700)
    two.get_by_role('button', name='Skip').click()
    two.wait_for_timeout(1500)
    ok('two tabs: skipping in one keeps the answer given in the other', saved_level(guest) == 4)
    ctx.close()
    ctx, one = first_visit(browser)
    two = ctx.new_page()
    slow = []
    two.route('**/hsk-level', lambda route: slow.append(route))
    two.goto(BASE + '/')
    asked(two).wait_for()
    wait_until(two, lambda: slow, 8000)
    guest = current_identity(two)
    one.goto(BASE + '/')
    asked(one).wait_for()
    answer(one, 3)
    ok('two tabs: the answer is saved', wait_until(one, lambda: saved_level(guest) == 3, 8000))
    puts = []
    two.on('request', lambda r: r.method == 'PUT' and r.url.endswith('/hsk-level') and puts.append(r.post_data))
    two.unroute('**/hsk-level')   # 扣住的那次随着放行，把 3 盖成 1
    ok('two tabs: a slower default from the other tab does not undo it', wait_until(two, lambda: puts, 8000) and '3' in puts[0]
       and wait_until(two, lambda: saved_level(guest) == 3 and shown_level(two) == 'HSK 3', 8000))
    ctx.close()

    # 学过词、没选过等级的老访客：照旧按四级，不问，也不往服务器上写
    ctx, page = first_visit(browser)
    old = 'guest_' + new_user().replace('_', 'x') + 'QA' * 8
    four = rows('SELECT id FROM word WHERE hsk_level = 4 ORDER BY id LIMIT 1')[0][0]
    learned(old, four)
    page.add_init_script(f"localStorage.setItem('learningSystem.guestId', '{old}')")
    page.goto(BASE + '/')
    ok('old learner: still HSK 4', wait_until(page, lambda: page.get_by_label(f'1 of {level_size(4)} HSK 4 words studied').count() > 0, 10000))
    page.wait_for_timeout(1500)
    ok('old learner: not asked, nothing written', page.get_by_role('dialog').count() == 0 and saved_level(old) is None)
    open_settings(page)
    ok('old learner: HSK 4 in settings', wait_until(page, lambda: shown_level(page) == 'HSK 4', 5000) and saved_level(old) is None)
    ctx.close()


def t_looked_first(browser):
    """网慢，还没认出是新来的就先点开「How it works」：不算问过会多少，认出来以后照样问，不停在四级。看着的时候认出来的，看完再问；从设置页点开的也不算"""
    intro = lambda page: page.get_by_role('dialog').filter(has_text='Start with a quick')
    for name, early in (('closed first', True), ('still reading', False)):
        ctx, page = first_visit(browser)
        held = []
        page.route(re.compile('/dashboard|/due'), lambda route: held.append(route))
        page.goto(BASE + '/')
        page.get_by_role('button', name='How it works').click()
        intro(page).wait_for()
        page.wait_for_timeout(600)
        if early:
            page.get_by_role('button', name='Skip').click()
            page.wait_for_timeout(700)
        else:
            page.get_by_role('button', name='Next').click()
        page.unroute(re.compile('/dashboard|/due'))   # 扣住的请求随着放行
        if not early:
            page.wait_for_timeout(1500)
            ok('looked first, still reading: the page being read stays', asked(page).count() == 0 and 'Learn it step by step' in page.get_by_role('dialog').get_by_role('heading').inner_text())
            page.get_by_role('button', name='Skip').click()
        ok(f'looked first, {name}: then asks how much they know', wait_until(page, lambda: asked(page).count() == 1, 8000))
        guest = current_identity(page)
        ok(f'looked first, {name}: HSK 1, not HSK 4', wait_until(page, lambda: saved_level(guest) == 1, 8000) and 'HSK 1' in shown_level(page))
        page.wait_for_timeout(700)
        page.get_by_role('button', name='Skip').click()
        page.wait_for_timeout(900)
        ok(f'looked first, {name}: asked only once', page.get_by_role('dialog').count() == 0)
        page.reload()
        page.wait_for_timeout(2000)
        ok(f'looked first, {name}: not asked again next time', page.get_by_role('dialog').count() == 0)
        ctx.close()
    ctx, page = first_visit(browser)
    page.goto(BASE + '/settings')
    page.get_by_role('button', name='How it works').click()
    intro(page).wait_for()
    page.wait_for_timeout(600)
    page.get_by_role('button', name='Skip').click()
    page.wait_for_timeout(700)
    page.goto(BASE + '/')
    ok('looked first, from settings: still asked on the home page', wait_until(page, lambda: asked(page).count() == 1, 8000))
    ctx.close()


def t_start_level_accounts(browser):
    """登录、注册：访客选的跟着并进新账号；别的设备上的老账号不被这台设备的默认值改掉"""
    ctx, page = first_visit(browser)
    page.goto(BASE + '/')
    asked(page).wait_for()
    answer(page, 3)
    guest = current_identity(page)
    wait_until(page, lambda: saved_level(guest) == 3, 8000)
    page.wait_for_timeout(600)
    page.get_by_role('button', name='Skip').click()
    page.goto(BASE + '/register')
    sign_up_in_page(page, new_user())
    account = current_identity(page)
    page.goto(BASE + '/')
    ok('sign up: the account keeps the level answered as a guest', wait_until(page, lambda: shown_level(page) == 'HSK 3', 8000)
       and account != guest and saved_level(account) == 3)
    page.wait_for_timeout(1500)
    ok('sign up: not asked again', page.get_by_role('dialog').count() == 0)
    sign_out(page)
    page.goto(BASE + '/')
    ok('sign out: back as the guest, still at that level', wait_until(page, lambda: shown_level(page) == 'HSK 3' and saved_level(guest) == 3, 8000))
    ctx.close()

    ctx, page = first_visit(browser)
    page.route('**/hsk-level', lambda route: route.abort())
    page.goto(BASE + '/')
    asked(page).wait_for()
    answer(page, 2)
    page.wait_for_timeout(700)
    page.get_by_role('button', name='Skip').click()
    page.wait_for_timeout(1000)
    page.goto(BASE + '/register')
    sign_up_in_page(page, new_user())
    account = current_identity(page)
    page.unroute('**/hsk-level')
    page.goto(BASE + '/')
    ok('sign up: an answer that was never saved goes to the account', wait_until(page, lambda: saved_level(account) == 2 and shown_level(page) == 'HSK 2', 10000))
    ctx.close()

    # 老账号：学过词、没选过等级。新设备上访客已经默认一级，登录以后还是四级
    user = new_user()
    ctx, page = first_visit(browser)
    r = page.request.post(BASE + '/api/auth/register', data={'username': user, 'password': PASSWORD})
    ctx.close()
    ctx, page = first_visit(browser)
    page.goto(BASE + '/')
    asked(page).wait_for()
    page.wait_for_timeout(700)
    page.get_by_role('button', name='Skip').click()
    wait_until(page, lambda: saved_level(current_identity(page)) == 1, 8000)
    # 登录以前就学过：登录后一到首页就看得出来
    account = rows('SELECT user_id FROM user_profile WHERE username = ?', user)[0][0]
    learned(account, rows('SELECT id FROM word WHERE hsk_level = 4 ORDER BY id LIMIT 1')[0][0])
    login(page, user, True)
    page.goto(BASE + '/')
    ok('sign in: an old account without a level stays on HSK 4', r.ok and wait_until(
        page, lambda: page.get_by_label(f'1 of {level_size(4)} HSK 4 words studied').count() > 0, 10000) and saved_level(account) is None)
    ctx.close()

    # 一个词都没学过的账号，在新设备上直接登录：问他；没答以前不动服务器（可能是在 App 上刚注册的），跳过才按一级；自己选过的跳过也不动
    for chosen, after in ((None, 1), (3, 3), (4, 4)):
        user = new_user()
        ctx, page = first_visit(browser)
        page.request.post(BASE + '/api/auth/register', data={'username': user, 'password': PASSWORD})
        login(page, user, True)
        account = current_identity(page)
        if chosen:
            con = sqlite3.connect(DB, timeout=10)
            con.execute('UPDATE user_profile SET hsk_level = ? WHERE user_id = ?', (chosen, account))
            con.commit()
            con.close()
        page.goto(BASE + '/')
        asked(page).wait_for()
        page.wait_for_timeout(1500)
        ok(f'sign in: a new account (level {chosen}) is asked, nothing written yet', saved_level(account) == chosen)
        page.get_by_role('button', name='Skip').click()
        page.wait_for_timeout(1500)
        ok(f'sign in: after Skip it is HSK {after}', saved_level(account) == after and shown_level(page) == f'HSK {after}')
        ctx.close()
    user = new_user()
    ctx, page = first_visit(browser)
    page.request.post(BASE + '/api/auth/register', data={'username': user, 'password': PASSWORD})
    login(page, user, True)
    page.goto(BASE + '/')
    answer(page, 4)
    page.wait_for_timeout(600)
    ok('sign in: a new account can answer HSK 4', shown_level(page) == 'HSK 4')
    page.get_by_role('button', name='Skip').click()
    page.wait_for_timeout(1500)
    ok('sign in: and stays there after Skip', shown_level(page) == 'HSK 4' and saved_level(current_identity(page)) == 4)
    ctx.close()

    # 访客答过再登录：没选过、什么都没学过的账号照他答的；自己选过四级的、学到一半的（还没有学习记录）不动
    word_id, word = rows("SELECT w.id, group_concat(c.character, '') FROM word w JOIN character c ON c.word_id = w.id WHERE w.hsk_level = 4 GROUP BY w.id LIMIT 1")[0]
    for about, chosen, partway, after in (('without a level', None, False, 2), ('that chose HSK 4', 4, False, 4), ('partway through a word', None, True, None)):
        user = new_user()
        ctx, page = first_visit(browser)
        page.request.post(BASE + '/api/auth/register', data={'username': user, 'password': PASSWORD})
        page.goto(BASE + '/')
        asked(page).wait_for()
        answer(page, 2)
        guest = current_identity(page)
        wait_until(page, lambda: saved_level(guest) == 2, 8000)
        page.wait_for_timeout(600)
        page.get_by_role('button', name='Skip').click()
        con = sqlite3.connect(DB, timeout=10)
        con.execute('UPDATE user_profile SET hsk_level = ? WHERE username = ?', (chosen, user))
        con.commit()
        con.close()
        if partway:
            signed_in = page.request.post(BASE + '/api/auth/login', data={'username': user, 'password': PASSWORD}).json()['data']
            account, session = signed_in['user_id'], signed_in['session_token']
            page.request.put(f'{BASE}/api/users/{account}/learning-state', headers={'X-Session-Token': session},
                             data={'wordId': word_id, 'word': word, 'module': 'word', 'vksLevel': 'A', 'recommendationId': None})
        login(page, user, True)
        page.goto(BASE + '/')
        page.get_by_role('button', name=f'Continue {word}' if partway else 'Start my first word').last.wait_for()
        page.wait_for_timeout(1500)
        ok(f'answer, then sign in to an account {about}: HSK {after}', saved_level(current_identity(page)) == after
           and page.get_by_role('dialog').count() == 0 and (partway or shown_level(page) == f'HSK {after}'))
        ctx.close()


def t_sign_in_slow(browser):
    """访客答过再登录，网慢：统计、学习位置有一样没回来就点开始，先等着；标题和第一个词不会一个二级一个四级；学到一半的账号等级不动"""
    word_id, word = rows("SELECT w.id, group_concat(c.character, '') FROM word w JOIN character c ON c.word_id = w.id WHERE w.hsk_level = 4 GROUP BY w.id LIMIT 1")[0]
    for slow, partway in (('dashboard', False), ('learning-state', False), ('learning-state', True)):
        ctx, page = first_visit(browser)
        user = new_user()
        register(page, user)
        page.goto(BASE + '/')
        asked(page).wait_for()
        answer(page, 2)
        guest = current_identity(page)
        wait_until(page, lambda: saved_level(guest) == 2, 8000)
        page.wait_for_timeout(600)
        page.get_by_role('button', name='Skip').click()
        if partway:
            signed_in = page.request.post(BASE + '/api/auth/login', data={'username': user, 'password': PASSWORD}).json()['data']
            page.request.put(f"{BASE}/api/users/{signed_in['user_id']}/learning-state", headers={'X-Session-Token': signed_in['session_token']},
                             data={'wordId': word_id, 'word': word, 'module': 'word', 'vksLevel': 'A', 'recommendationId': None})
        held = []
        page.route(re.compile(rf'/api/.*user_[^/]*/{slow}'), lambda route: held.append(route) if route.request.method == 'GET' else route.continue_())
        login(page, user, True)
        if not page.url.rstrip('/') == BASE:
            page.goto(BASE + '/')
        account = current_identity(page)
        start = page.get_by_role('button', name='Start my first word')
        start.wait_for()
        page.wait_for_timeout(900)
        shown = plain_text(page)
        ok(f'slow {slow}{" (partway)" if partway else ""}: HSK 2 in the title, no HSK 4 word under it', 'Learn HSK 2 words' in shown
           and not page.locator('main [lang="zh-CN"]').filter(has_text='得').count())
        start.click()
        page.wait_for_timeout(500)
        ok(f'slow {slow}: the tap waits', path_of(page) == '/' and held)
        page.unroute(re.compile(rf'/api/.*user_[^/]*/{slow}'))
        for route in held:
            try:
                route.continue_()
            except PlaywrightError:  # 登录后跳转时断掉的那次
                pass
        if partway:
            page.get_by_role('button', name=f'Continue {word}').last.wait_for()
            page.wait_for_timeout(1000)
            ok('slow: the word half done is still there, no level written', saved_level(account) is None)
        else:
            page.wait_for_url('**/word-learning-entrance**')
            page.locator('[data-target-word]').wait_for()
            first = page.locator('[data-target-word]').inner_text()
            ok(f'slow {slow}: then the first HSK 2 word ({first})', saved_level(account) == 2 and beginner_words().get(first) is not None)
        ctx.close()


def t_how_it_works(browser):
    """从首页、设置页再打开说明：不再问水平，最后一页是声调；几级的人都一样"""
    ctx, page, _ = guest_page(browser, level=3)
    for where, opened in (('home', 'How it works'), ('settings', 'How it works')):
        if where == 'settings':
            open_settings(page)
        page.get_by_role('button', name=opened).click()
        titles = []
        for i in range(4):
            page.wait_for_timeout(700)
            titles.append(page.get_by_role('dialog').get_by_role('heading').inner_text())
            page.get_by_role('button', name='Next' if i < 3 else 'Get started').click()
        ok(f'how it works ({where}): three steps, then the tones, no question', ASK not in titles and titles[3] == 'The tone changes the word'
           and page.get_by_role('dialog').count() == 0)
        page.wait_for_timeout(700)
    ok('how it works: the level is left alone', saved_level(current_identity(page)) == 3)
    ctx.close()


def t_word_notes(browser):
    """词页释义下面的小字：量词是什么，「一」「不」怎么变调。只给一、二级的词"""
    words = beginner_words()
    ctx, page, guest = guest_page(browser)

    def open_word(word_id, hanzi):
        seed(page, guest, word_id, hanzi, 'word', when='2031-01-01T00:00:00.000Z', extra={'entryModule': 'word'})
        page.goto(BASE + PATHS['word'])
        arrive(page, 'word')
        note = page.locator('[data-word-note]')
        return note.inner_text().replace('\u00a0', ' ') if note.count() else None
    measure = [w for w in words.values() if 'measure word' in w['definition']]
    ok('notes: every measure word says what that is', len(measure) >= 15 and all(
        'between a number and a noun' in (open_word(w['id'], w['hanzi']) or '') for w in measure))
    one = open_word(words['岁']['id'], '岁')
    meaning = page.get_by_role('region', name='Meaning').inner_text()
    ok('notes: a measure word with a meaning of its own shows it like any other word', [line for line in meaning.split('\n') if line] == ['measure word', 'years\u00a0old'] and one)
    ok('notes: 一 says when it is yí and yì', all(part in (open_word(words['一']['id'], '一') or '') for part in ('yī', 'yí gè', 'yì tiān')))
    shot(page, 'note-一')
    ok('notes: 不 says when it is bú', 'bú qù' in (open_word(words['不']['id'], '不') or ''))
    ok('notes: two third tones in a row, how they are said', all(said in (open_word(words[word]['id'], word) or '') for word, said in (('你好', 'ní hǎo'), ('洗手间', 'xíshǒujiān'))))
    dips = [w['hanzi'] for w in words.values() if len(w['hanzi']) > 1 and re.search('[ǎěǐǒǔǚ][a-z]*(?:ng|n|r)? ?[bpmfdtnlgkhjqxrzcsyw]h?[a-z]?[ǎěǐǒǔǚ]', w['pinyin'])]
    ok(f'notes: on every word like that {dips}', len(dips) == 8 and all('come together' in (open_word(words[w]['id'], w) or '') for w in dips))
    ok('notes: other words have none', open_word(words['学生']['id'], '学生') is None)
    plain = rows("""SELECT w.id, group_concat(c.character, '') FROM word w JOIN character c ON c.word_id = w.id
                    WHERE COALESCE(w.hsk_level, 0) NOT IN (1, 2) AND (w.definition LIKE 'm.%' OR w.pinyin = 'bù') GROUP BY w.id LIMIT 3""")
    ok('notes: nor do HSK 3 and 4 words', len(plain) == 3 and all(open_word(*w) is None for w in plain))
    ctx.close()


def t_stays_put(browser):
    """例句页滚到底以后，后台重取的词条到了：页面不自己往回退（量小句宽度的那一下变矮过）"""
    known = dict(rows("SELECT group_concat(c.character, ''), w.id FROM word w JOIN character c ON c.word_id = w.id WHERE w.hsk_level IN (3, 4) GROUP BY w.id"))
    for word, word_id, size in (('长', beginner_words()['长']['id'], {'width': 320, 'height': 568}), ('科学', known['科学'], {'width': 390, 'height': 844}),
                                ('长', beginner_words()['长']['id'], {'width': 260, 'height': 520})):  # 手机浏览器放大到 150%：面板带 zoom
        ctx, page, guest = guest_page(browser, viewport=size, is_mobile=True, has_touch=True)
        seed(page, guest, word_id, word, 'collocation', when='2031-01-01T00:00:00.000Z', extra={'entryModule': 'character'})
        page.goto(BASE + PATHS['collocation'])
        arrive(page, 'collocation')
        page.wait_for_timeout(700)
        held = []
        page.route(re.compile(r'/word/\d+$'), lambda route: held.append(route))
        main_button(page)
        arrive(page, 'sentence')
        page.wait_for_timeout(900)
        at = page.evaluate("() => { const box = document.querySelector('[data-screen-scroll]'); box.scrollTo(0, 99999); return box.scrollTop; }")
        page.wait_for_timeout(200)
        for route in held:
            route.continue_()
        page.unroute(re.compile(r'/word/\d+$'))
        page.wait_for_timeout(900)
        after = page.evaluate("() => document.querySelector('[data-screen-scroll]').scrollTop")
        ok(f"stays put: {word} at {size['width']} scrolled to {round(at)}, then {round(after)}", held and at > 0 and abs(after - at) < 2)
        ctx.close()


# ---------- 学过的字 ----------

def drawn(page, character):
    """笔顺动画里这个字写出来了几笔：黑色的那层，还没轮到它时整层是透明的"""
    return page.evaluate("""(c) => { const svg = document.querySelector(`[aria-label="How to write ${c}"] svg`);
        return svg ? [...svg.querySelectorAll('path[stroke^="rgba(14,20,51"]')].filter(p => getComputedStyle(p).opacity > 0.5
          && getComputedStyle(p.parentElement).opacity > 0.5 && p.style.strokeDashoffset === '0').length : 0; }""", character)


def t_known(browser):
    """以前的词里学过的字：收成一行，点开才是整块；全学过的词跳过汉字页，步骤条、自评页那句话、前进后退都跟上"""
    words = beginner_words()
    ctx, page, guest = guest_page(browser, level=1)
    learned(guest, words['你']['id'], words['好']['id'])

    # 全学过：从词页开始
    word = words['你好']
    note = self_check(page, guest, word)
    ok('known 你好: self-check says it starts with the word', note == 'You’ll start with the word itself.')
    arrive(page, 'word')
    ok('known 你好: goes straight to the word page', path_of(page) == PATHS['word'] and local(page, guest)['entryModule'] == 'word')
    ok('known 你好: Characters is left out on the step bar', step_states(page)['character'] == 'skipped'
       and page.get_by_role('button', name=re.compile('^Characters')).count() == 0 and page.get_by_text('We skipped').count() == 0)
    ok('known 你好: nothing about how to write two characters at once', 'How to write it' not in page.locator('main').inner_text())
    page.keyboard.press('ArrowLeft')
    page.wait_for_timeout(1000)
    ok('known 你好: no step before the word page', path_of(page) == PATHS['word'] and page.locator('button').first.get_attribute('aria-label') == 'Back to home')
    main_button(page)
    arrive(page, 'collocation' if word['collocations'] else 'sentence')
    ok('known 你好: still left out on the next step', step_states(page)['character'] == 'skipped'
       and page.get_by_role('button', name=re.compile('^Characters')).count() == 0)
    page.keyboard.press('ArrowLeft')
    arrive(page, 'word')
    page.goto(BASE + PATHS['character'])
    arrive(page, 'word')
    ok('known 你好: the character page passes on to the word page', path_of(page) == PATHS['word'])

    # 学过一个：那个收成一行，没学过的照旧整块、马上写给他看
    word = words['你们']
    ok('known 你们: self-check still starts with the characters', self_check(page, guest, word) == 'You’ll start with the characters.')
    arrive(page, 'character')
    row = page.locator('[data-known-character="你"]')
    text = plain_text(page)
    ok('known 你们: 你 is one line with its reading and meaning', row.count() == 1 and 'nǐ' in row.inner_text() and 'you' in row.inner_text()
       and row.bounding_box()['height'] < 90 and '尔' not in text)
    ok('known 你们: 们 is explained as before', page.locator('[data-known-character]').count() == 1
       and next(c for c in word['characters'] if c['character'] == '们')['note'][:12] in re.sub(r'\s+', ' ', text))
    ok('known 你们: says why', 'You already know 你. Tap it to look again.' in re.sub(r'\s+', ' ', text))
    ok('known 你们: 们 is written without waiting for 你', wait_until(page, lambda: drawn(page, '们') >= 5, 12000))
    ok('known 你们: 你 still has its speaker', row.get_by_role('button', name='Play character 1').count() == 1)
    shot(page, 'known-你们')
    row.locator('button').first.click()
    ok('known 你们: a tap opens the whole explanation', wait_until(page, lambda: page.locator('[data-known-character]').count() == 0, 3000)
       and '尔' in plain_text(page) and wait_until(page, lambda: drawn(page, '你') >= 7, 12000))
    ok('known 你们: focus moves to it', page.evaluate("document.activeElement.textContent.includes('nǐ')"))
    ok('known 你们: still on the character page', path_of(page) == PATHS['character'] and step_states(page)['character'] == 'current')
    shot(page, 'known-你们-open')

    # 单字词的字以前学过：没有汉字页，词页上放怎么写
    learned(guest, words['学生']['id'])
    single = next(w for w in ('学', '生') if w in words)
    self_check(page, guest, words[single])
    arrive(page, 'word')
    ok(f'known {single}: a single character learned in another word goes to the word page, with how to write it',
       step_states(page)['character'] == 'skipped' and 'How to write it' in page.locator('main').inner_text())

    # 都没学过的：和以前一样
    self_check(page, guest, words['电影'])
    arrive(page, 'character')
    ok('known: nothing is folded when both are new', page.locator('[data-known-character]').count() == 0 and 'already know' not in plain_text(page))
    ctx.close()


def t_known_other_person(browser):
    """换了人：上一个人学过哪些字，不能拿来给下一个人看（取过的词留在内存里，按身份分开）"""
    words = beginner_words()
    word = words['你们']
    ctx, page, guest = guest_page(browser, level=1)
    user = new_user()
    register(page, user)
    login(page, user, True)
    page.request.put(f'{BASE}/api/users/{guest}/hsk-level', headers={'X-Guest-Id': guest}, data={'level': 1})   # 注册时并走了
    account = current_identity(page)
    learned(account, words['你']['id'])
    for owner, headers in ((account, None), (guest, 'guest')):
        if headers:
            put_state(page, owner, word['id'], word['hanzi'], 'character')
        page.evaluate("(a) => localStorage.setItem('learningSession:' + a[0], JSON.stringify(a[1]))", [owner, {
            'wordId': word['id'], 'word': word['hanzi'], 'module': 'character', 'entryModule': 'character', 'lastUpdated': '2031-01-01T00:00:00.000Z'}])
    page.goto(BASE + PATHS['character'])
    arrive(page, 'character')
    ok('other person: the account has 你 folded', page.locator('[data-known-character="你"]').count() == 1)
    page.get_by_role('button', name='Back to home').click()
    page.wait_for_url(BASE + '/')
    page.wait_for_timeout(700)
    open_settings(page)
    page.get_by_role('button', name='Sign out').click()
    wait_until(page, lambda: current_identity(page) == guest, 10000)
    page.wait_for_timeout(700)
    held = []
    page.route(re.compile(r'/word/\d+$'), lambda route: held.append(route))
    page.get_by_role('navigation', name='Main').get_by_role('link', name='Learn').click()
    button = page.get_by_role('button', name='Continue 你们', exact=True).last
    button.wait_for(timeout=15000)
    page.wait_for_timeout(700)
    button.click()
    page.wait_for_url('**' + PATHS['character'], timeout=15000)
    wait_until(page, lambda: held, 8000)
    page.wait_for_timeout(500)
    ok('other person: the guest is not shown the account’s page while the word loads', page.locator('[data-known-character]').count() == 0)
    page.unroute(re.compile(r'/word/\d+$'))
    arrive(page, 'character')
    ok('other person: then both characters in full', page.locator('[data-known-character]').count() == 0
       and page.get_by_role('list', name='Parts').count() == 2)
    ctx.close()


def t_repeated(browser):
    """叠字词（妈妈）：一样的字只讲一次，第二个字读轻声的说一句"""
    words = beginner_words()
    ctx, page, guest = guest_page(browser, level=1)
    twice = [w for w in words.values() if len(w['characters']) == 2 and w['characters'][0]['character'] == w['characters'][1]['character']]
    ok('repeated: the list has some', len(twice) >= 8)
    for word in twice:
        char = word['characters'][0]['character']
        light = {'māma': 'ma', 'bàba': 'ba', 'xièxie': 'xie', 'gēge': 'ge', 'dìdi': 'di', 'jiějie': 'jie', 'mèimei': 'mei', 'yéye': 'ye', 'nǎinai': 'nai'}[word['pinyin']]
        for step in ('character', 'word'):
            seed(page, guest, word['id'], word['hanzi'], step, when='2031-01-01T00:00:00.000Z', extra={'entryModule': 'character'})
            page.goto(BASE + PATHS[step])
            arrive(page, step)
            once = page.get_by_role('list', name='Parts').count() <= 1 if step == 'character' else page.get_by_role('region', name='Characters').locator('button').count() == 1
            ok(f"repeated {word['hanzi']}: one {char} on the {step} page, and how the second is said", once and f'The second {char} is said lightly: {light}.' in plain_text(page))
        shot(page, f"repeated-{word['hanzi']}")
    ctx.close()


def t_finished_home(browser):
    """学完一级的首页：徽章，画板里是二级的第一个词"""
    first = rows('SELECT id FROM word WHERE hsk_level = 2 ORDER BY freq_rank LIMIT 1')[0][0]
    ctx, page, guest = guest_page(browser, level=1)
    learned(guest, *[word_id for (word_id,) in rows('SELECT id FROM word WHERE hsk_level = 1')])
    page.goto(BASE + '/')
    page.get_by_role('button', name='Start HSK\u00a02').wait_for()
    text = plain_text(page)
    ok('finished: the first HSK 2 word is next', 'First word in HSK 2' in text and get(f'/word/{first}')['hanzi'] in text and 'HSK list' not in text)
    ok('finished: with the badge', page.locator('main svg.text-ios-warm').count() == 1)
    shot(page, 'finished-home')
    ctx.close()


TESTS = {'walk': t_walk, 'back and resume': t_back_and_resume, 'parts': t_parts, 'levels': t_levels, 'ask': t_ask, 'start level': t_start_level,
         'accounts': t_start_level_accounts, 'sign in slow': t_sign_in_slow, 'looked first': t_looked_first, 'how it works': t_how_it_works, 'notes': t_word_notes, 'stays put': t_stays_put, 'known': t_known, 'other person': t_known_other_person,
         'repeated': t_repeated, 'finished': t_finished_home}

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
