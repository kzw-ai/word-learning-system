"""五、六级的网页浏览器回归：等级选得到六级，学习页的用法说明，第一次练习到第三次复习从头走完（句子选词、打整词），
打整词的几种情况（也说得通的词、要第一个字、组字中按回车、只有拼音、断网续做、刷新、只用键盘），一到四级不受影响。
用法、前置准备见 tests/README.md「网页浏览器回归」，词库里要先导入五、六级的词（data/learning_materials/hsk5/、hsk6/）。

  python3 tests/web/upper.py                 # 全部，最后一行应为 N/N passed，退出码 0
  python3 tests/web/upper.py --list          # 列出场景
  python3 tests/web/upper.py offline keys    # 只跑名字里含 offline 或 keys 的场景

造数据、读本机那一轮的办法同 review_round.py（环境变量 WEB_BASE、WEB_API、WEB_DB 也一样）。
要的词从词库里挑：一个会用（tier 是 use）、三样说明都有的，不写死词号。
"""
import json
import os
import re
import sqlite3
import sys
import time
import traceback
import uuid
from functools import lru_cache
from datetime import datetime, timedelta, timezone

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from playwright.sync_api import sync_playwright  # noqa: E402

from helpers import BASE, chosen_level, ok, results, seed as seed_session, wait_until  # noqa: E402
from review_round import API, DB, DESKTOP, api, check, device, go_on, iso, reach, state, summary_ready  # noqa: E402

CAN = 'listen,part,order,sentence,typed'


# ---------- 造数据 ----------

def rows(sql, *args):
    con = sqlite3.connect(DB)
    try:
        return con.execute(sql, args).fetchall()
    finally:
        con.close()


@lru_cache(None)
def upper_words(level):
    """本级的词：{汉字: (词号, notes)}"""
    found = {}
    for word_id, notes, hanzi in rows("select w.id, w.notes, (select group_concat(character, '') from (select character from character "
                                      "where word_id = w.id order by id)) from word w where w.hsk_level = ?", level):
        found[hanzi] = (word_id, json.loads(notes or '{}'))
    assert found, f'no HSK {level} words in the database: import data/learning_materials/hsk{level} first'
    return found


def pick(test, count=1, level=5):
    found = [(word_id, hanzi, notes) for hanzi, (word_id, notes) in upper_words(level).items() if test(word_id, notes)]
    assert len(found) >= count, f'only {len(found)} words'
    return found[:count]


def typed_words(count=1, level=5):
    """会用、又有打整词题、每道都列了也说得通的词的（有的词一道列了、一道没有，出到哪道不一定）"""
    has = {}
    for word_id, detail in rows("select word_id, detail from exercise_item where face = 'typed'"):
        has[word_id] = has.get(word_id, True) and bool(json.loads(detail)['also'])
    return pick(lambda word_id, notes: notes.get('tier') == 'use' and has.get(word_id), count, level)


def learner(level=5):
    guest = 'guest_u5' + uuid.uuid4().hex[:20]
    api('PUT', f'/api/users/{guest}/hsk-level', guest, {'level': level})
    return guest


def questions(guest, word_id, can=CAN):
    return api('GET', f'/api/learning/word/{word_id}/exercises?limit=5&options=4&can={can}', guest)['data']['questions']


def study(guest, word_id, days_ago, wrong=(), can=CAN):
    """days_ago 天前做过这个词的一节，按那时该出的题。wrong：答错的几种题（face 或题型）"""
    now = datetime.now(timezone.utc)
    past, session = now - timedelta(days=days_ago), str(uuid.uuid4())
    asked = questions(guest, word_id, can)
    api('POST', '/api/learning/session/start', guest, {'sessionId': session, 'userId': guest, 'wordId': word_id, 'sessionType': 'exercise',
                                                      'moduleType': 'exercise', 'initialLevel': 'B', 'startTime': iso(past)})
    for i, question in enumerate(asked):
        at, right = past + timedelta(seconds=20 * i), kind_of(question) not in wrong
        api('POST', '/api/learning/exercise/record', guest, {
            'sessionId': session, 'attemptId': str(uuid.uuid4()), 'questionId': question['id'], 'questionType': question['type'],
            'userAnswer': question['correctAnswer'] if right else 'x', 'correctAnswer': question['correctAnswer'], 'isCorrect': right,
            'startTime': iso(at), 'endTime': iso(at + timedelta(seconds=10)), 'sentAt': iso(now)})
    api('POST', '/api/learning/session/end', guest, {'sessionId': session, 'endTime': iso(past + timedelta(minutes=3)), 'durationSeconds': 180})
    return [kind_of(question) for question in asked]


def kind_of(question):
    return question.get('face') or question['type']


def typing_due(count=1, days=(10, 6), **options):
    """count 个词今天到期、该打整词了。返回访客和几个词"""
    guest, words = learner(), typed_words(count)
    for word_id, _, _ in words:
        for i, day in enumerate(days):
            study(guest, word_id, day, **(options if i == len(days) - 1 else {}))
    return guest, words


def typed_records(guest):
    return rows('select r.user_answer, r.is_correct, r.hint_used from exercise_record r join learning_session s on s.session_id = r.session_id '
                "where s.user_id = ? and r.face = 'typed' and s.start_time > datetime('now', '-1 day') order by r.id", guest)


def age(guest, days):
    """这个访客的学习记录整个往前挪几天：不用等，下一次复习就到期了"""
    con = sqlite3.connect(DB, timeout=20)
    mine = 'session_id in (select session_id from learning_session where user_id = ?)'
    for table, columns, where in (('exercise_record', ('question_start_time', 'question_end_time', 'created_at', 'answered_at'), mine),
                                  ('learning_session', ('start_time', 'end_time', 'created_at', 'updated_at', 'round_started_at'), 'user_id = ?'),
                                  ('user_progress', ('next_review_suggested',), 'user_id = ?')):
        for column in columns:
            con.execute(f"update {table} set {column} = strftime('%Y-%m-%d %H:%M:%f000', {column}, ?) where {column} is not null and {where}", (f'-{days} days', guest))
    con.commit()
    con.close()


# ---------- 页面 ----------

INPUT = '[data-fill-input]'


def seed(page, guest, word_id, word, module, **more):
    when = datetime.now(timezone.utc).strftime('%Y-%m-%dT%H:%M:%S.000Z')
    seed_session(page, guest, word_id, word, module, when, {'entryModule': module, **more})


def blank_width(page):
    """题干里空位的宽（像素）"""
    return page.evaluate("() => Math.round(document.querySelector('[data-stem] .border-dashed').getBoundingClientRect().width)")


def start_round(page):
    page.goto(BASE + '/review')
    reach(page, 'question', 'material')


def notes_shown(page):
    return page.locator('[data-word-notes]').count()


def solve_step(page, question, right=True):
    """练习页（没有存在本机的一轮）里答一道题，停在结果面板上"""
    if question['type'] == 'fill_word':
        page.locator(INPUT).fill(question['correctAnswer'] if right else '错')
    else:
        page.locator('button[aria-pressed]').filter(has_text=re.compile(re.escape(question['correctAnswer']))).first.click()
    check(page)
    page.locator('[data-feedback]').wait_for()


# ---------- 场景 ----------

def t_levels(browser):
    """320 宽、字号 1.3 倍下，三个入口的文字不折行、点击区不挤；没有六级词时仍能选五级"""
    def fits(group):
        return group.get_by_role('radio').evaluate_all("""buttons => buttons.length === 6 && buttons.every(b => {
          const r = b.getBoundingClientRect();
          return r.width >= 44 && r.height >= 44 && r.left >= 0 && r.right <= 320 && b.scrollWidth <= b.clientWidth &&
            [...b.querySelectorAll('span')].filter(s => !s.children.length).every(s =>
              s.getBoundingClientRect().height <= parseFloat(getComputedStyle(s).lineHeight) + 1);
        })""")

    for level in (5, 6):
        ctx = browser.new_context(locale='en-US', viewport={'width': 320, 'height': 640}, is_mobile=True, has_touch=True)
        page = ctx.new_page()
        scale = ('.text-body {font-size:22.1px!important} .text-lead {font-size:24.7px!important} '
                 '.text-note, [class~="narrow:text-note"] {font-size:19.5px!important}')
        page.goto(BASE + '/')
        page.add_style_tag(content=scale)
        dialog = page.get_by_role('dialog')
        dialog.get_by_role('radio', name='HSK 6').wait_for()
        page.evaluate('document.fonts.ready')
        ok('levels: six onboarding answers fit', fits(dialog))
        name = f'HSK {level}'
        dialog.get_by_role('radio', name=name).click()
        ok(f'levels: choosing {name} saves it', wait_until(page, lambda: (chosen_level(page) or {}).get('level') == level and chosen_level(page)['saved']))
        page.get_by_role('button', name='Skip').click()
        group = page.get_by_role('radiogroup', name='Your level')
        ok(f'levels: home fits, {name} chosen', fits(group) and group.get_by_role('radio', name=name).get_attribute('aria-checked') == 'true')
        first = page.locator('[data-screen-scroll] .bg-ios-tint').first
        ok(f'levels: home shows a {name} word', wait_until(page, lambda: any(word in first.inner_text() for word in upper_words(level))))
        page.goto(BASE + '/settings')
        page.add_style_tag(content=scale)
        group.get_by_role('radio', name='HSK 6').wait_for()
        ok('levels: six fit in settings', fits(group))
        group.get_by_role('radio', name='HSK 3').click()
        ok('levels: settings can switch away', wait_until(page, lambda: (chosen_level(page) or {}).get('level') == 3 and chosen_level(page)['saved']))
        ctx.close()

    for top in (4, 5):
        ctx, page = device(browser, learner(4))

        def without_material(route):
            response = route.fetch()
            payload = response.json()
            for n in range(top + 1, 7):
                payload['data']['overallProgress']['levels'].pop(str(n), None)
            route.fulfill(response=response, json=payload)
        page.route('**/api/analytics/user/*/dashboard*', without_material)
        page.goto(BASE + '/settings')
        group = page.get_by_role('radiogroup', name='Your level')
        group.get_by_role('radio', name=f'HSK {top}').wait_for()
        ok(f'levels: without higher levels there are {top}', group.get_by_role('radio').count() == top)
        page.unroute_all(behavior='wait')   # 还在改的那次响应做完再关，不然关页面时它读不到
        ctx.close()


def t_level_up(browser, level):
    """四级到五级、五级到六级的首页入口"""
    guest = learner(level - 1)
    ctx, page = device(browser, guest)
    asked = []

    def finished(route):
        asked.append(route.request.url)
        response = route.fetch()
        payload = response.json()
        progress = payload['data']['overallProgress']
        here = progress['levels'][str(level - 1)]
        progress['studiedWords'] = here['studied'] = here['words']
        if 'maxLevel=6' in route.request.url:
            progress['finishedLevel'] = {'level': level - 1, 'words': here['words'], 'next': level}
        route.fulfill(response=response, json=payload)
    page.route('**/api/analytics/user/*/dashboard*', finished)
    page.goto(BASE + '/')
    start = page.get_by_role('button', name=f'Start HSK {level}')
    start.wait_for()
    ok(f'level up: home offers HSK {level}', all('maxLevel=6' in url for url in asked))
    start.click()
    page.wait_for_url('**/word-learning-entrance*')
    shown = page.locator('[data-screen-scroll]')
    ok(f'level up: the next word is in HSK {level}', wait_until(page, lambda: any(word in shown.inner_text() for word in upper_words(level))))
    ctx.close()


def t_notes(browser, level):
    """词页：用法三样有哪样写哪样；从搭配页开始学的，搭配页、例句页也写；学过的字跳过字页"""
    guest = learner(level)
    (full_id, full, notes), = pick(lambda _, n: n.get('tone') and n.get('use') and n.get('unlike'), level=level)
    (bare_id, bare, _), = pick(lambda _, n: not (n.get('tone') or n.get('use') or n.get('unlike')), level=level)
    (one_id, one, only), = pick(lambda _, n: n.get('unlike') and not n.get('use') and not n.get('tone'), level=level)
    ctx, page = device(browser, guest)
    page.goto(BASE + '/privacy')

    def visit(word_id, word, module, route, **more):
        seed(page, guest, word_id, word, module, **more)
        page.goto(f'{BASE}/{route}')
        page.get_by_role('button', name=re.compile('Continue|Start practice')).wait_for()
        page.locator('main:not([aria-busy])').wait_for()
        page.wait_for_timeout(400)

    visit(full_id, full, 'word', 'word-learning')
    block = page.locator('[data-word-notes]')
    text = block.inner_text()
    ok('notes: tone, use and the difference are on the word page', ('Written' in text or 'Spoken' in text) and f'vs {notes["unlike"]["word"]}' in text and block.locator('[data-note]').count() == 2)
    ok('notes: Chinese inside the English uses the reading font', block.locator('[lang="zh-CN"]').count() > 0)
    visit(one_id, one, 'word', 'word-learning')
    ok('notes: only the one it has', page.locator('[data-word-notes] p').count() == 1 and f'vs {only["unlike"]["word"]}' in page.locator('[data-word-notes]').inner_text())
    visit(bare_id, bare, 'word', 'word-learning')
    ok('notes: a word without any shows nothing', notes_shown(page) == 0)
    for route in ('collocation-learning', 'sentence-learning'):
        visit(full_id, full, route.split('-')[0], route, entryModule='collocation')
        ok(f'notes: {route} shows them after a skipped word page', notes_shown(page) == 1)
        visit(full_id, full, route.split('-')[0], route, entryModule='character')
        ok(f'notes: {route} does not repeat them after the word page', notes_shown(page) == 0)
    # 每个字都学过、读音相同的：没有字页
    skip = next(((i, w) for w, (i, _) in upper_words(level).items() if all(c.get('known') for c in api('GET', f'/word/{i}', guest)['characters'])), None)
    ok('notes: nothing is known yet for a new learner', skip is None)
    page.route(f'**/word/{full_id}', lambda route: known_all(route))
    visit(full_id, full, 'character', 'word-learning', entryModule='character')
    page.goto(BASE + '/character-learning')
    page.wait_for_url('**/word-learning')
    ok('notes: a word whose characters are all known has no character page', True)
    ctx.close()


def known_all(route):
    response = route.fetch()
    payload = response.json()
    for character in payload['characters']:
        character['known'] = True
    route.fulfill(response=response, json=payload)


def t_journey(browser, level):
    """第一次练习到第三次复习，都在练习页（逐词复习）和混合复习里从头走完；一节里题的先后、种类对得上"""
    guest = learner(level)
    (word_id, word, _), = typed_words(level=level)
    ctx, page = device(browser, guest)
    page.goto(BASE + '/privacy')
    expected = [['definition', 'collocation', 'collocation', 'fill_word'], ['sentence', 'collocation', 'fill_word'],
                ['typed', 'sentence', 'collocation'], ['typed', 'sentence', 'collocation']]
    for turn, kinds in enumerate(expected):
        asked = questions(guest, word_id)
        # 复习时学习期的题型练满了就不出，剩下的种类随复习次数变：只核对该有的那种在不在
        found = [kind_of(q) for q in asked]
        ok(f'journey {turn}: the right kinds of questions ({"/".join(found)})', found == kinds if turn == 0 else ('typed' in found) == (turn >= 2) and 'sentence' in found)
        if turn == 3:
            # 换一台设备：这台记着今天复习过这个词（时间只在服务器上往前挪了）
            ctx.close()
            ctx, page = device(browser, guest)
            page.goto(BASE + '/review')
            order = []
            while reach(page, 'summary', 'material', 'question') != 'summary':
                now = state(page)
                question = now['question']
                order.append(kind_of(question))
                if question['type'] == 'fill_word':
                    page.locator(INPUT).fill(question['correctAnswer'])
                else:
                    page.locator('button[aria-pressed]').nth(now['options'].index(question['correctAnswer'])).click()
                check(page)
                page.locator('[data-feedback="correct"]').wait_for()
                go_on(page)
            summary_ready(page)
            ok('journey 3: the mixed review starts with typing the whole word', order[0] == 'typed' and set(found) <= set(order))
            break
        seed(page, guest, word_id, word, 'exercise', reviewMode=turn > 0)
        page.goto(BASE + '/exercise')
        for i, question in enumerate(asked):
            page.locator('[data-stem]').wait_for()
            if question.get('face') == 'sentence':
                before = page.locator('main').inner_text()
                ok(f'journey {turn}: the English of a new sentence waits for the answer', question['translation'][:20] not in before)
                solve_step(page, question)
                sheet = page.locator('[data-feedback]')
                ok(f'journey {turn}: then the English and the sentence audio are there', question['translation'][:12].replace("'", '’') in sheet.inner_text().replace('\u00a0', ' ')
                   and sheet.get_by_role('button', name='Play the sentence').count() == 1)
            elif question.get('face') == 'typed':
                ok(f'journey {turn}: typing shows the English with the question', page.locator('[data-sentence-hint]').count() == 1)
                ok(f'journey {turn}: no way to handwrite it', page.get_by_role('button', name='Write instead').count() == 0)
                solve_step(page, question)
            else:
                solve_step(page, question)
            page.wait_for_timeout(600)
            page.locator('[data-feedback-continue]').click()
            page.wait_for_timeout(250)
        page.locator('[data-summary]').wait_for(timeout=20000)
        ok(f'journey {turn}: finished with a summary', f'{len(asked)} of {len(asked)}' in page.locator('[data-summary]').inner_text())
        age(guest, 8)
    ok('journey: both typed answers are saved as right without the hint', [r[1:] for r in rows(
        "select r.user_answer, r.is_correct, r.hint_used from exercise_record r join learning_session s on s.session_id = r.session_id where s.user_id = ? and r.face = 'typed' order by r.id", guest)] == [(1, 0), (1, 0)])
    ctx.close()


def t_typed(browser):
    """打整词：空位看不出几个字；也说得通的词不算错、不交、不限次数；只有拼音不交；要第一个字；答错看讲解、照着再打、末尾重考"""
    guest, ((word_id, word, notes),) = typing_due()
    ctx, page = device(browser, guest)
    start_round(page)
    now = state(page)
    question = now['question']
    ok('typed: the round opens with it', kind_of(question) == 'typed')
    width = blank_width(page)
    ok('typed: the blank is wider than one character', width > 40)
    box = page.locator(INPUT)
    for other in (question['also'][0], question['also'][-1], f' {question["also"][0]} '):
        box.fill(other)
        check(page)
        page.locator('[data-also]').wait_for()
    ok('typed: another word that works gets a hint, as often as it takes', 'That works too. We’re looking for another word.' in page.locator('[data-also]').inner_text())
    ok('typed: the box is cleared and nothing is saved', box.input_value() == '' and box.evaluate('e => e === document.activeElement') and not typed_records(guest)
       and page.locator('[data-feedback]').count() == 0)
    box.fill('caiqu')
    ok('typed: typing clears the note', page.locator('[data-also]').count() == 0)
    check(page)
    ok('typed: only pinyin asks for characters', page.locator('[data-need-hanzi]').is_visible() and not typed_records(guest))
    ok('typed: with everything selected, so typing replaces it', box.evaluate('e => e.selectionEnd - e.selectionStart') == 5)
    page.locator('[data-show-hint]').click()
    ok('typed: the first character can be shown', page.locator('[data-first-character]').inner_text().endswith(word[0]) and page.locator('[data-show-hint]').count() == 0)
    page.reload()
    page.locator('[data-first-character]').wait_for()
    ok('typed: it is still there after a reload', True)
    box = page.locator(INPUT)
    box.fill('不对的词')
    check(page)
    sheet = page.locator('[data-feedback="wrong"]')
    sheet.wait_for()
    text = sheet.inner_text()
    ok('typed: a wrong answer shows the word, what was typed and the notes', word in text and '不对的词' in text and (notes_shown(page) == 1) == bool(notes.get('tone') or notes.get('use') or notes.get('unlike')))
    ok('typed: the whole sentence is filled in with its audio', question['sentence'] in page.locator('[data-stem]').inner_text().replace(' ', '')
       and page.locator('main').get_by_role('button', name='Play the sentence').count() == 1)
    page.wait_for_timeout(600)
    page.locator('[data-copy-again]').click()
    ok('typed: then type it with the word and its pinyin in sight', word in page.locator('main').inner_text() and page.locator('[data-first-character], [data-show-hint]').count() == 0)
    page.locator(INPUT).fill(word)
    check(page)
    page.locator('[data-feedback="correct"]').wait_for()
    again = None
    while True:
        go_on(page)
        if reach(page, 'summary', 'question') == 'summary':
            break
        now = state(page)
        current = now['question']
        if kind_of(current) == 'typed':
            again = bool(now['step'].get('repeat'))
            ok('typed: at the end it comes back without the hint', page.locator('[data-show-hint]').is_visible())
            page.locator(INPUT).fill(f'{word}了')
        elif current['type'] == 'fill_word':
            page.locator(INPUT).fill(current['correctAnswer'])
        else:
            page.locator('button[aria-pressed]').nth(now['options'].index(current['correctAnswer'])).click()
        check(page)
        page.locator('[data-feedback="correct"]').wait_for()
        if again:
            ok('typed: extra characters around the word are fine', f'{word}了' in page.locator('[data-you-typed]').inner_text())
            again = 'done'
    ok('typed: it was asked again', again == 'done')
    summary_ready(page)
    listed = page.locator('[data-missed-phrases]')
    ok('typed: the summary lists the sentence as typing', question['sentence'] in listed.inner_text().replace(' ', '').replace('\n', '') and 'Typing' in listed.inner_text())
    ok('typed: saved with the hint only for the first answer', wait_until(page, lambda: len(typed_records(guest)) == 3) and typed_records(guest) == [('不对的词', 0, 1), (word, 1, 0), (f'{word}了', 1, 0)])
    ctx.close()


def t_hint_first(browser):
    """上次打错的，这次一打开就给第一个字；练习页也一样"""
    guest, ((word_id, word, _),) = typing_due(days=(14, 10, 7), wrong=('typed',))
    ctx, page = device(browser, guest)
    page.goto(BASE + '/privacy')
    asked = questions(guest, word_id)
    ok('hint first: the server says so', asked[0].get('startWithHint') is True)
    seed(page, guest, word_id, word, 'exercise', reviewMode=True)
    page.goto(BASE + '/exercise')
    hint = page.locator('[data-first-character]')
    hint.wait_for()
    ok('hint first: the practice page gives the first character', hint.inner_text().endswith(word[0]) and page.locator('[data-show-hint]').count() == 0)
    page.locator(INPUT).fill(asked[0]['also'][0])
    check(page)
    ok('hint first: another word that works is not counted here either', page.locator('[data-also]').is_visible() and page.locator('[data-feedback]').count() == 0)
    page.locator(INPUT).fill('错了')
    check(page)
    page.locator('[data-feedback="wrong"]').wait_for()
    page.wait_for_timeout(600)
    page.locator('[data-copy-again]').click()
    page.locator(INPUT).fill(word)
    check(page)
    page.locator('[data-feedback="correct"]').wait_for()
    ok('hint first: not a used hint, nobody pressed the button', wait_until(page, lambda: typed_records(guest) == [('错了', 0, 0), (word, 1, 0)]))
    ctx.close()


def compose(page, session, text):
    """拼音输入法正在组字：框里是还没定下来的拼音"""
    session.send('Input.imeSetComposition', {'text': text, 'selectionStart': len(text), 'selectionEnd': len(text)})


def t_ime(browser):
    """拼音输入法组字的时候按回车是选字，不是提交"""
    guest, ((_, word, _),) = typing_due()
    ctx, page = device(browser, guest, DESKTOP)
    start_round(page)
    session = ctx.new_cdp_session(page)
    ok('ime: on a computer the cursor is already in the box', page.locator(INPUT).evaluate('e => e === document.activeElement'))
    seen = page.evaluate("""() => { window.__enters = []; document.addEventListener('keydown', e => { if (e.key === 'Enter') window.__enters.push(e.isComposing || e.keyCode === 229); }, true); }""")
    compose(page, session, 'cai qu')
    page.keyboard.press('Enter')
    page.wait_for_timeout(300)
    ok('ime: Enter while composing does not submit', seen is None and page.evaluate('window.__enters') == [True] and page.locator('[data-feedback], [data-need-hanzi]').count() == 0)
    session.send('Input.insertText', {'text': word})
    page.wait_for_timeout(150)
    ok('ime: the chosen word is in the box', page.locator(INPUT).input_value() == word)
    page.keyboard.press('Enter')
    page.locator('[data-feedback="correct"]').wait_for()
    ok('ime: the next Enter checks it', page.evaluate('window.__enters.slice(-1)[0]') is False)
    ctx.close()


def t_keys(browser):
    """只用键盘做完一轮：打字、回车提交、照着打、选项按数字键"""
    guest, ((_, word, _),) = typing_due()
    ctx, page = device(browser, guest, DESKTOP)
    start_round(page)
    first = True
    for _ in range(20):
        if reach(page, 'summary', 'material', 'question') == 'summary':
            break
        now = state(page)
        question = now['question']
        if now['step']['kind'] == 'material':
            page.wait_for_timeout(400)
            page.keyboard.press('Enter')
            page.wait_for_timeout(300)
            continue
        page.wait_for_timeout(350)
        if question['type'] == 'fill_word':
            page.keyboard.insert_text('错了' if first else question['correctAnswer'])
        else:
            page.keyboard.press(str(now['options'].index(question['correctAnswer']) + 1))
        page.keyboard.press('Enter')
        page.locator('[data-feedback]').wait_for()
        if first:
            first = False
            page.wait_for_timeout(500)
            page.keyboard.press('Enter')
            page.locator('[data-feedback]').wait_for(state='detached')
            page.keyboard.insert_text(word)
            page.keyboard.press('Enter')
            page.locator('[data-feedback="correct"]').wait_for()
        page.wait_for_timeout(500)
        page.keyboard.press('Enter')
        page.wait_for_timeout(250)
    ok('keys: a whole round without the mouse', reach(page, 'summary') == 'summary')
    ctx.close()


def t_offline(browser):
    """断网打的整词留在本机，刷新以后从下一题接着做，连上网补交；旧网页认不得的格式"""
    guest, words = typing_due(2)
    ctx, page = device(browser, guest)
    start_round(page)
    stored = page.evaluate("() => Object.keys(localStorage).filter(k => k.startsWith('reviewRound:')).map(k => JSON.parse(localStorage.getItem(k)).format)")
    ok('offline: the round is stored in the format older pages leave alone', stored == [3])
    page.wait_for_timeout(1500)   # 几个词的词条先取着
    ctx.set_offline(True)
    first = state(page)
    page.locator('[data-show-hint]').click()
    page.locator(INPUT).fill(first['question']['correctAnswer'])
    check(page)
    page.locator('[data-feedback="correct"]').wait_for()
    go_on(page)
    second = state(page)
    ok('offline: the next word follows', second['question']['id'] != first['question']['id'] and kind_of(second['question']) == 'typed')
    page.locator(INPUT).fill('错了')
    check(page)
    page.locator('[data-feedback="wrong"]').wait_for()
    ok('offline: the explanation still has the notes', notes_shown(page) == 1 or not any(k in dict(words[0][2], **words[1][2]) for k in ('use', 'unlike')))
    ok('offline: nothing has reached the server', typed_records(guest) == [])
    ctx.set_offline(False)
    page.reload()
    reach(page, 'question')
    now = state(page)
    ok('offline: after a reload it goes on with the next question', now['at'] == second['at'] + 1)
    ok('offline: both answers arrive, in order', wait_until(page, lambda: [r[1:] for r in typed_records(guest)] == [(1, 1), (0, 0)], 20000))
    ctx.close()


def t_lower(browser):
    """三级的词（一、二级也一样）：不带 face、没有用法说明，补字题照旧能手写"""
    from review_round import pick_words, study as study_lower
    guest = 'guest_rr' + uuid.uuid4().hex[:20]
    api('PUT', f'/api/users/{guest}/hsk-level', guest, {'level': 3})
    word_id, = pick_words(guest, 1)
    study_lower(guest, word_id, ('collocation',))
    ctx, page = device(browser, guest)
    start_round(page)
    kept = page.evaluate("() => { const key = Object.keys(localStorage).find(k => k.startsWith('reviewRound:')); return JSON.parse(localStorage.getItem(key)); }")
    ok('lower: stored as before', kept['format'] == 1 and 'notes' not in kept['words'][0] and all('face' not in q for q in kept['questions'].values()))
    seen = set()
    while reach(page, 'summary', 'material', 'question') != 'summary':
        now = state(page)
        if now['step']['kind'] == 'material':
            seen.add(notes_shown(page))
            page.wait_for_timeout(600)
            page.get_by_role('button', name='Continue').click()
            page.wait_for_timeout(300)
            continue
        question = now['question']
        if question['type'] == 'fill_word':
            ok('lower: the missing character can still be handwritten', page.get_by_role('button', name='Write instead').is_visible())
            page.locator(INPUT).fill('错' if not now['step'].get('repeat') else question['correctAnswer'])
        else:
            page.locator('button[aria-pressed]').nth(now['options'].index(question['correctAnswer'])).click()
        check(page)
        page.locator('[data-feedback]').wait_for()
        seen.add(notes_shown(page))
        go_on(page)
    ok('lower: no notes anywhere', seen == {0})
    ctx.close()


def t_contrast(browser, level):
    """本级的易混淆词：后学的词学习期复习完，小结里带出辨析（低级的搭档没学过也带出）；四道题全答对就不再带出；列表只有本级的"""
    pairs = rows('select p.id, p.word1_id, p.word2_id, p.questions from confusable_pairs p join word w on w.id = p.word1_id '
                 'join word o on o.id = p.word2_id where w.hsk_level = ? and p.word2_level in (3, 4) order by p.id', level)
    assert pairs, f'no HSK {level} pairs in the database'
    once = [p for p in pairs if sum(p[1] in q[1:3] for q in rows('select id, word1_id, word2_id from confusable_pairs')) == 1]
    pair_id, word_id, _, questions = once[0]
    guest, offered = learner(level), lambda: api('GET', f'/api/confusable/for-word/{word_id}', guest)['pair_id']
    study(guest, word_id, 0)
    ok(f'contrast {level}: not offered after the first practice', offered() is None)
    for _ in range(6):
        if offered():
            break
        age(guest, 20)
        study(guest, word_id, 0)
    ok(f'contrast {level}: offered once the harder word is done, the easier one was never studied here', offered() == pair_id)
    ctx, page = device(browser, guest)
    page.goto(f'{BASE}/confusable-words?pair={pair_id}&from=review')
    page.get_by_role('button', name='See the difference').click()
    page.get_by_role('heading', name='Quick check').wait_for()
    if os.environ.get('SHOTS'):
        page.wait_for_timeout(500)
        page.screenshot(path=f"{os.environ['SHOTS']}/contrast-{level}-top.png")
    for i, question in enumerate(json.loads(questions)):
        box = page.locator('[data-quiz-question]').nth(i)
        with page.expect_response('**/api/confusable/exercise/record') as saved:
            box.get_by_role('button', name=re.compile('^' + question['correct_answer'] + '(?![一-鿿])')).first.click()
        assert saved.value.ok, saved.value.text()
        page.locator('[data-quiz-translation]', has_text=question['translation']).wait_for()   # 整句的英文答完才显示
        page.wait_for_timeout(600)   # 换上来的按钮，离上一次点击不到半秒的不收
        if os.environ.get('SHOTS'):
            page.screenshot(path=f"{os.environ['SHOTS']}/contrast-{level}-q{i + 1}.png")
        if i < 3:
            page.get_by_role('button', name=re.compile('^(Next question|Continue)')).last.click()
            page.wait_for_timeout(600)
    ok(f'contrast {level}: not offered again after all four are right', offered() is None)
    listed = {p['word1']['id'] for p in api('GET', '/api/confusable/pairs?limit=20', guest)['pairs']}
    ok(f'contrast {level}: the list is about this level only', listed and listed <= {word for word, _ in upper_words(level).values()})
    ctx.close()


def t_level_four(browser):
    """四级的词：第一次练习没有新句子；复习时一道搭配换成没见过的句子，逐词复习和混合复习里都走到，没有打整词，做完两句都见过"""
    (word_id, word), = rows("select e.word_id, (select group_concat(character, '') from (select character from character where word_id = e.word_id order by id)) "
                            "from exercise_item e join word w on w.id = e.word_id where w.hsk_level = 4 group by e.word_id "
                            "having sum(e.face = 'sentence') = 2 and sum(e.face is null and e.question_type = 'collocation') = 2 order by w.freq_rank limit 1 offset 40")
    guest, shots, seen = learner(4), os.environ.get('SHOTS'), set()
    ok('level 4: no new sentence in the first practice', study(guest, word_id, 3, wrong=('definition', 'collocation', 'fill_word')) == ['definition', 'collocation', 'collocation', 'fill_word'])
    ctx, page = device(browser, guest)
    page.goto(BASE + '/privacy')
    for turn in (1, 2):
        asked = questions(guest, word_id)
        ok(f'level 4, review {turn}: one new sentence, the rest as before', [kind_of(q) for q in asked] == ['definition', 'sentence', 'collocation', 'fill_word'])
        seen.add(asked[1]['sentence'])
        if turn == 2:
            ctx.close()
            ctx, page = device(browser, guest)
            start_round(page)
        else:
            seed(page, guest, word_id, word, 'exercise', reviewMode=True)
            page.goto(BASE + '/exercise')
        while True:
            if turn == 2:
                if reach(page, 'summary', 'material', 'question') == 'summary':
                    summary_ready(page)
                    break
                now = state(page)
                question = now['question']
            elif not asked:
                page.locator('[data-summary]').wait_for(timeout=20000)
                break
            else:
                question = asked.pop(0)
                page.locator('[data-stem]').wait_for()
            fresh = question.get('face') == 'sentence'
            if fresh:
                ok(f'level 4, review {turn}: the English waits for the answer', question['translation'][:20].replace("'", '’') not in page.locator('main').inner_text())
                if shots:
                    page.screenshot(path=f'{shots}/level4-{turn}-question.png')
            if question['type'] == 'fill_word' and not page.locator(INPUT).count():
                page.get_by_role('button', name=re.compile('Type')).first.click()
            solve_step(page, question)
            if fresh:
                sheet = page.locator('[data-feedback]')
                ok(f'level 4, review {turn}: then the English and the recording are there', question['translation'][:12].replace("'", '’') in sheet.inner_text().replace('\u00a0', ' ')
                   and sheet.get_by_role('button', name='Play the sentence').count() == 1)
                if shots:
                    page.wait_for_timeout(400)
                    page.screenshot(path=f'{shots}/level4-{turn}-answer.png')
            page.wait_for_timeout(600)
            if turn == 2:
                go_on(page)
            else:
                page.locator('[data-feedback-continue]').click()
            page.wait_for_timeout(250)
        if shots:
            page.screenshot(path=f'{shots}/level4-{turn}-summary.png')
        age(guest, 20)
    ok('level 4: two reviews showed both sentences', len(seen) == 2)
    ok('level 4: the answers are saved as new sentences', rows("select count(*) from exercise_record r join learning_session s on s.session_id = r.session_id "
                                                                 "where s.user_id = ? and r.face = 'sentence' and r.is_correct = 1", guest) == [(2,)])
    ctx.close()


SCENARIOS = [('levels', t_levels), ('level_up', t_level_up), ('notes', t_notes), ('journey', t_journey), ('typed', t_typed), ('hint_first', t_hint_first),
             ('ime', t_ime), ('keys', t_keys), ('offline', t_offline), ('contrast', t_contrast), ('four', t_level_four), ('lower', t_lower)]


def main():
    wanted = [a for a in sys.argv[1:] if not a.startswith('-')]
    if '--list' in sys.argv:
        for name, run in SCENARIOS:
            print(f'{name}: {(run.__doc__ or "").strip().splitlines()[0]}')
        return 0
    with sync_playwright() as p:
        browser = p.chromium.launch(channel='chrome', headless=True)
        for name, run in SCENARIOS:
            if wanted and not any(w in name for w in wanted):
                continue
            started = time.time()
            try:
                if run in (t_level_up, t_notes, t_journey, t_contrast):
                    for level in (5, 6):
                        run(browser, level)
                else:
                    run(browser)
            except Exception:
                traceback.print_exc()
                ok(f'{name}: ran to the end', False)
                for context in list(browser.contexts):
                    context.close()
            print(f'  {name}: {time.time() - started:.0f}s', flush=True)
        browser.close()
    passed = sum(1 for _, good in results if good)
    print(f'{passed}/{len(results)} passed ({API})')
    return 0 if passed == len(results) else 1


if __name__ == '__main__':
    sys.exit(main())
