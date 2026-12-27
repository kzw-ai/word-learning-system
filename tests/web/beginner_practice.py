"""一、二级的练习和复习：听音选词、补部件、连词成句、手写，从自评做到小结，隔几天再复习；中途离开、断网、连点、只用键盘、
各种尺寸；学完一级去下一级；辨析只列自己这一级的、标着拼音。用法、前置准备见 tests/README.md「网页浏览器回归」；
后端的数据库副本里要先导入一、二级的素材，带上补部件、连词成句（scripts/import_hsk12.py --extras）。

  python3 tests/web/beginner_practice.py             # 全部
  python3 tests/web/beginner_practice.py journey     # 只跑名字里含 journey 的
  SHOTS=<目录> python3 tests/web/beginner_practice.py journey   # 每道题的几个状态都截图

前端地址取 WEB_BASE，后端 WEB_API，数据库副本 WEB_DB（同 learning_flow.py）。手写照 public/hanzi-data 里的笔画数据一笔一笔画。"""
import json
import os
import re
import sqlite3
import sys
import traceback
from collections import Counter

from playwright.sync_api import sync_playwright

import review_round as rounds
from helpers import BASE, MOBILE, current_identity, guest_page, ok, results, seed, skip_intro, wait_until

DB = os.environ.get('WEB_DB', '/tmp/webtests.db')
SHOTS = os.environ.get('SHOTS')
HANZI_DATA = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..', 'public', 'hanzi-data')
# 自评到小结都走一遍的十个词：单字补部件、上下结构、语气词、叠字词、助词、平时手写的、三个字的
JOURNEY = ['请', '吗', '妈妈', '得', '学生', '水', '明天', '找', '出租车', '电影院']
TITLES = {'Which word do you hear?': 'listen', 'Which word means this?': 'definition', 'Complete the phrase': 'collocation', 'Which part is missing?': 'part',
          'Put the words in order': 'order', 'Write the missing character': 'write', 'Trace the character': 'write', 'Type the missing character': 'type', 'What does this word mean?': 'meaning'}


def rows(sql, *args):
    con = sqlite3.connect(DB)
    try:
        return con.execute(sql, args).fetchall()
    finally:
        con.close()


def beginner_ids():
    spelled = {}
    for word_id, char in rows('SELECT c.word_id, c.character FROM character c JOIN word w ON w.id = c.word_id WHERE w.hsk_level IN (1, 2) ORDER BY c.id'):
        spelled[word_id] = spelled.get(word_id, '') + char
    return {hanzi: word_id for word_id, hanzi in spelled.items()}


IDS = beginner_ids()


def days_pass(page, guest, days):
    """过了几天：把这个人的作答和排好的日程都往前挪，本机记着的「今天复习过的词」也清掉"""
    page.evaluate("() => Object.keys(localStorage).filter(key => key.startsWith('reviewRoundDay:')).forEach(key => localStorage.removeItem(key))")
    con = sqlite3.connect(DB, timeout=10)
    shift = f'-{days} days'
    for table in ('exercise_record', 'extra_exercise_record'):
        con.execute(f'UPDATE {table} SET created_at = datetime(created_at, ?), answered_at = datetime(answered_at, ?) '
                    'WHERE session_id IN (SELECT session_id FROM learning_session WHERE user_id = ?)', (shift, shift, guest))
    con.execute('UPDATE learning_session SET start_time = datetime(start_time, ?), created_at = datetime(created_at, ?) WHERE user_id = ?', (shift, shift, guest))
    con.execute('UPDATE user_progress SET next_review_suggested = datetime(next_review_suggested, ?), first_studied = datetime(first_studied, ?), '
                'last_studied = datetime(last_studied, ?) WHERE user_id = ?', (shift, shift, shift, guest))
    con.commit()
    con.close()


shots = Counter()


def shot(page, name, wait=450):
    if SHOTS:
        os.makedirs(SHOTS, exist_ok=True)
        page.wait_for_timeout(wait)
        shots[name] += 1
        page.screenshot(path=f"{SHOTS}/{name}{'' if shots[name] == 1 else f'-{shots[name]}'}.png")


# ---------- 答题（练习页和复习页一样） ----------

def kind(page):
    """现在是哪种题（看标题）；不在题目上为空"""
    title = page.evaluate("() => document.querySelector('main h1')?.innerText.trim() ?? ''")
    return TITLES.get(title.replace('\u00a0', ' '))


def draw(page, character):
    box = page.locator('canvas').bounding_box()
    with open(f'{HANZI_DATA}/{character}.json', encoding='utf-8') as f:
        medians = json.load(f)['medians']
    at = lambda x, y: (box['x'] + (x * 0.9 + 51) / 1024 * box['width'], box['y'] + ((900 - y) * 0.9 + 51) / 1024 * box['height'])
    for stroke in medians:
        page.mouse.move(*at(*stroke[0]))
        page.mouse.down()
        for point in stroke[1:]:
            page.mouse.move(*at(*point), steps=3)
        page.mouse.up()


def options(page):
    return page.locator('button[aria-pressed]:not([disabled])')


def option(page, text):
    """写着（画着）text 的那个选项"""
    return page.get_by_role('button', name=re.compile(r'^[A-D]\.\s*' + re.escape(text) + '$')).first


def other_option(page, text):
    """还能选的、不是 text 的一个"""
    return options(page).filter(has_not_text=re.compile(r'[A-D]\.\s*' + re.escape(text) + r'\s*\d?$')).last


def bank_tile(page, tile):
    """下面还没放上去的那块。词块上面可能标着拼音，只看中文那行"""
    return page.locator('[data-bank] button').filter(has=page.locator('[lang="zh-CN"]', has_text=re.compile('^' + re.escape(tile) + '$'))).first


def put(page, tiles):
    for tile in tiles:
        bank_tile(page, tile).click()


def respond(page, question, right=True):
    """作答，还没按 Check"""
    now = kind(page)
    if now == 'write':
        draw(page, question['correctAnswer'] if right else '一')
    elif now == 'type':
        page.locator('[data-fill-input]').fill(question['correctAnswer'] if right else '错')
    elif now == 'part':
        answer = question['part']['answer']
        (option if right else other_option)(page, answer).click()
    elif now == 'order':
        tiles = question['order']['tiles']
        while page.locator('[data-line] button').count():
            page.locator('[data-line] button').last.click()
        # 第二次错换一种错法：和第一次一样的顺序交不上去
        page.evaluate('() => { window.__wrongs = (window.__wrongs ?? 0) + 1; }')
        wrong = [tiles[-1], *tiles[:-1]] if page.evaluate('() => window.__wrongs % 2') else [*tiles[1:], tiles[0]]
        put(page, tiles if right else wrong)
    else:
        (option if right else other_option)(page, question['correctAnswer']).click()


def check(page):
    page.wait_for_timeout(150)
    page.get_by_role('button', name='Check', exact=True).click()


def feedback(page):
    page.locator('[data-feedback]').wait_for(timeout=15000)
    return page.locator('[data-feedback]').get_attribute('data-feedback')


def solve(page, question, right=True, name=None):
    """答完一道，停在结果面板上，返回对错。答错的选择题、连词成句错两次"""
    now = kind(page)
    label = f'{name}-{now}' if name else None
    if label:
        shot(page, f'{label}-1-ask')
    respond(page, question, right)
    if label:
        shot(page, f'{label}-2-picked')
    check(page)
    if not right and now not in ('write', 'type'):
        page.get_by_text(re.compile('^Not quite')).first.wait_for()
        if label:
            shot(page, f'{label}-3-again', 700)
        page.wait_for_timeout(600)
        respond(page, question, False)
        check(page)
    result = feedback(page)
    if label:
        shot(page, f'{label}-4-{result}', 1500)
    return result


def go_on(page):
    page.wait_for_timeout(620)
    page.locator('[data-feedback-continue]').click()
    page.wait_for_timeout(350)


# ---------- 练习页 ----------

def watch_questions(page):
    found = []

    def on_response(resp):
        if re.search(r'/api/learning/word/\d+/exercises', resp.url) and resp.ok:
            found[:] = resp.json()['data']['questions']
    page.on('response', on_response)
    return found


def open_practice(page, guest, word):
    """直接到这个词的练习页"""
    seed(page, guest, IDS[word], word, 'exercise', when='2031-01-01T00:00:00.000Z', extra={'entryModule': 'exercise', 'vksLevel': 'B'})
    page.goto(BASE + '/exercise')
    page.wait_for_selector('[data-round-progress]', timeout=15000)
    page.wait_for_timeout(700)


def practice(page, questions, wrong=(), name=None):
    """做到小结。wrong：第一次要答错的几种（末尾重考的都答对）。返回 [(哪种, 对错)]"""
    done, todo = [], list(questions)
    for question in todo:
        now = kind(page)
        bad = now in wrong and question['id'] not in [q for q, *_ in done]
        done.append((question['id'], now, solve(page, question, not bad, name)))
        if bad:
            todo.append(question)
        go_on(page)
    page.locator('[data-summary]').wait_for(timeout=15000)
    if name:
        shot(page, f'{name}-9-summary', 900)
    return done


def self_check(page, guest, word, choice='I’ve never seen this word.'):
    seed(page, guest, IDS[word], word, 'entrance', when='2031-01-01T00:00:00.000Z')
    page.goto(f'{BASE}/word-learning-entrance?wordId={IDS[word]}')
    page.locator('[data-target-word]').wait_for(timeout=15000)
    page.wait_for_timeout(700)
    page.get_by_text(choice).click()
    page.get_by_role('button', name='Continue', exact=True).click()
    for _ in range(6):
        page.wait_for_timeout(900)
        if '/exercise' in page.url:
            break
        page.get_by_role('button', name=re.compile('^(Continue|Start practice)$')).click()
    page.wait_for_url('**/exercise', timeout=15000)
    page.wait_for_selector('[data-round-progress]', timeout=15000)
    page.wait_for_timeout(700)


def expected_kinds(word, question_types):
    """第一次练习该有哪几种题：听音、看英文选词、选搭配（没有搭配的是连词成句）、字形题"""
    return question_types == ['listen', 'definition', *(['collocation'] * question_types.count('collocation') or ['order']), 'fill_word']


# ---------- 复习 ----------

def review(page, wrong=lambda now: False, name=None):
    """一轮复习做到小结，返回这一轮每一步的 [(词号, 题型, 界面上是哪种, 对错)]。wrong(question)：第一次要不要答错"""
    done = []
    for _ in range(60):
        phase = rounds.reach(page, 'summary', 'material', 'question', 'other')
        if phase == 'summary':
            page.locator('[data-round-summary="saved"]').wait_for()
            return done
        if phase == 'other' and kind(page) is None:
            page.wait_for_timeout(300)
            continue
        state = rounds.state(page)
        if state['step']['kind'] == 'material':
            page.wait_for_timeout(620)
            page.get_by_role('button', name='Continue').click()
            page.wait_for_timeout(300)
            continue
        question, repeat = state['question'], bool(state['step'].get('repeat'))
        now = kind(page)
        result = solve(page, question, repeat or not wrong(question), f"{name}-{question['wordId']}" if name else None)
        done.append((question['wordId'], question['type'], now, result))
        go_on(page)
    raise AssertionError('the round never ended')


def review_until(page, stop):
    """混合复习：一题题答对，做到 stop(题) 成立的那道停下，返回这道题；没有就到小结，返回 None"""
    for _ in range(60):
        phase = rounds.reach(page, 'summary', 'material', 'question')
        if phase == 'summary':
            return None
        page.wait_for_timeout(500)
        state = rounds.state(page)
        if state['step']['kind'] == 'material':
            page.get_by_role('button', name='Continue').click()
            page.wait_for_timeout(300)
            continue
        if stop(state['question']):
            return state['question']
        solve(page, state['question'])
        go_on(page)
    raise AssertionError('the round never ended')


def order_due(browser):
    """一个人的复习里轮到「吗」的连词成句，停在那道题上。句子「你想喝茶吗？」里的词都学过、这个词复习过一次、另外几种都考过才出，
    后两样直接写进数据库。返回 (ctx, page, 那道题)"""
    ctx, page, guest, _ = rounds.reviewer(browser, words=[IDS[word] for word in ('吗', '你', '想', '喝', '茶')])
    page.goto(BASE + '/')
    days_pass(page, guest, 5)
    rounds.study(guest, IDS['吗'])
    con = sqlite3.connect(DB, timeout=10)
    con.executemany("INSERT INTO extra_exercise_record (session_id, word_id, question_type, options, selected, is_correct, is_retry, answered_at, created_at) "
                    "SELECT session_id, word_id, ?, '[]', '吗', 1, 0, start_time, start_time FROM learning_session WHERE user_id = ? AND word_id = ? ORDER BY start_time LIMIT 1",
                    [(done, guest, IDS['吗']) for done in ('listen', 'meaning', 'part')])
    con.commit()
    con.close()
    page.goto(BASE + f"/review?words={IDS['吗']}")
    return ctx, page, review_until(page, lambda question: question['type'] == 'order')


# ---------- 场景 ----------

def t_journey(browser):
    """十个词从自评做到小结，有对有错；过几天一轮一轮复习，听音、看词选意思、补部件都轮得到。
    连词成句要句子里的词大多学过才出，这十个词凑不齐，另查（order_due）"""
    ctx, page, guest = guest_page(browser)
    errors = []
    page.on('pageerror', lambda e: errors.append(str(e)))
    page.request.put(f'{BASE}/api/users/{guest}/hsk-level', headers={'X-Guest-Id': guest}, data={'level': 1})
    rounds.serve_audio(page)
    questions = watch_questions(page)
    words = [w for w in JOURNEY if w in IDS]
    ok('journey: ten words to walk', len(words) == 10)
    seen, wrong_ones = set(), {'请': {'part'}, '吗': {'order'}, '学生': {'listen', 'write'}, '明天': {'definition'}, '找': {'collocation'}}
    for word in words:
        self_check(page, guest, word)
        types = [q['type'] for q in questions]
        ok(f'journey {word}: the questions come in order', expected_kinds(word, types))
        done = practice(page, questions, wrong_ones.get(word, ()), word)
        seen |= {now for _, now, _ in done}
        firsts = {}
        for question_id, now, result in done:
            firsts.setdefault(question_id, (now, result))
        ok(f'journey {word}: marked the way it was answered', all((result == 'wrong') == (now in wrong_ones.get(word, ())) for now, result in firsts.values()))
        ok(f'journey {word}: missed ones came back at the end', len(done) == len(questions) + len([1 for now, r in firsts.values() if r == 'wrong'])
           and all(r == 'correct' for _, _, r in done[len(questions):]))
    ok('journey: every kind of question was there', seen == {'listen', 'definition', 'collocation', 'part', 'write', 'order'})
    paper = dict(rows("SELECT e.question_type, COUNT(*) FROM exercise_record e JOIN learning_session s USING (session_id) WHERE s.user_id = ? GROUP BY 1", guest))
    extra = dict(rows("SELECT e.question_type, COUNT(*) FROM extra_exercise_record e JOIN learning_session s USING (session_id) WHERE s.user_id = ? GROUP BY 1", guest))
    ok(f'journey: answers are saved, the new kinds apart from the others {paper} {extra}', set(paper) == {'definition', 'collocation', 'fill_word'} and set(extra) == {'listen', 'order'}
       and extra['listen'] >= 11)
    ok('journey: parts are written down as the character or as the part picked',
       {a.startswith('[part ') for (a,) in rows("SELECT e.user_answer FROM exercise_record e JOIN learning_session s USING (session_id) WHERE s.user_id = ? AND s.word_id = ? AND e.question_type = 'fill_word'",
                                               guest, IDS['请'])} == {True, False})
    kinds = Counter()
    for visit in range(4):
        days_pass(page, guest, 40)
        for _ in range(4):
            page.goto(BASE + '/review')
            if rounds.reach(page, 'summary', 'material', 'question', 'other') == 'other' and not wait_until(page, lambda: page.evaluate(rounds.PHASE) != 'other', 4000):
                break
            # 每种新题的第一道答错，别的都对
            done = review(page, lambda q: q['type'] in ('part', 'order', 'meaning', 'listen') and not kinds[q['type']] and not kinds.update([q['type']]),
                          f'review{visit + 1}')
            kinds.update(t for _, t, _, _ in done)
            shot(page, f'review{visit + 1}-summary', 900)
            by_word = Counter((w, t) for w, t, _, _ in done if t in ('listen', 'meaning', 'part', 'order'))
            ok(f'review {visit + 1}: one extra question for each word, {len({w for w, *_ in done})} words', all(n <= 2 for n in by_word.values()))
            left = page.get_by_role('button', name=re.compile('Review .* more'))
            page.wait_for_timeout(1500)
            if not left.count():
                break
    ok(f'review: the kinds took their turn, no ordering with words not learned yet {dict(kinds)}', all(kinds[k] for k in ('listen', 'meaning', 'part')) and not kinds['order'])
    ok('journey: no page errors', not errors)
    if errors:
        print('  ', errors[:3])
    ctx.close()


def t_leave_and_return(browser):
    """做到一半离开再回来：听过的不再考；复习里排错的顺序、划掉的部件还在"""
    ctx, page, guest = guest_page(browser)
    rounds.serve_audio(page)
    page.request.put(f'{BASE}/api/users/{guest}/hsk-level', headers={'X-Guest-Id': guest}, data={'level': 1})
    questions = watch_questions(page)
    open_practice(page, guest, '请')
    ok('return: starts with listening', kind(page) == 'listen')
    solve(page, questions[0])
    go_on(page)
    solve(page, questions[1])
    page.wait_for_timeout(800)
    page.locator('button').first.click()
    page.wait_for_url(BASE + '/', timeout=15000)
    page.get_by_role('button', name='Continue 请', exact=True).last.wait_for(timeout=15000)
    page.wait_for_timeout(700)
    page.get_by_role('button', name='Continue 请', exact=True).last.click()
    page.wait_for_url('**/exercise', timeout=15000)
    page.wait_for_selector('[data-round-progress]')
    page.wait_for_timeout(700)
    # 答对的释义题也不再考（原有的规则），从选搭配接着做
    ok('return: the listening question is not asked again', kind(page) == 'collocation' and {q['type'] for q in questions} == {'collocation', 'fill_word'})
    practice(page, questions)
    ctx.close()

    ctx, page, question = order_due(browser)
    ok('return: got to an ordering question in a review', question is not None and kind(page) == 'order')
    respond(page, question, False)
    placed = lambda: page.locator('[data-line] button [lang="zh-CN"]').all_inner_texts()
    line = placed()
    check(page)
    page.get_by_text(re.compile('^Not quite')).first.wait_for()
    ok('return: the wrong order stays put, the misplaced words in red', len(line) > 1 and placed() == line and page.locator('[data-look="wrong"]').count() > 0)
    ok('return: the same order cannot be handed in twice', page.get_by_role('button', name='Check', exact=True).is_disabled())
    before = rounds.state(page)['question']['options']
    page.reload()
    page.get_by_text(re.compile('^Not quite')).first.wait_for()
    ok('return: after a reload the words are in the same places', page.locator('[data-bank] button [lang="zh-CN"]').all_inner_texts() == before)
    respond(page, question)
    check(page)
    ok('return: the right order after that', feedback(page) == 'correct')
    ctx.close()


def t_offline(browser):
    """断网：练习里补部件照答，连上再交；复习里笔画没取到的补部件，字形题改成手写再改成打字，单独的换一道"""
    ctx = browser.new_context(**MOBILE, service_workers='block')
    page = ctx.new_page()
    page.goto(BASE + '/')
    skip_intro(page)
    guest = current_identity(page)
    rounds.serve_audio(page)
    questions = watch_questions(page)
    open_practice(page, guest, '请')
    for question in questions[:-1]:
        solve(page, question)
        go_on(page)
    page.wait_for_timeout(800)
    ctx.set_offline(True)
    ok('offline: a part question already on screen works without the network', kind(page) == 'part' and solve(page, questions[-1]) == 'correct')
    go_on(page)
    page.locator('[data-save-error]').wait_for(timeout=60000)
    ok('offline: says the answer is not saved', 'Couldn’t save your answers' in page.locator('[data-save-error]').inner_text())
    ctx.set_offline(False)
    page.wait_for_timeout(700)
    page.get_by_role('button', name='Try again').click()
    page.locator('[data-summary]').wait_for(timeout=30000)
    ok('offline: saved once the network is back', rows("SELECT COUNT(*) FROM exercise_record e JOIN learning_session s USING (session_id) WHERE s.user_id = ? AND e.question_type = 'fill_word'", guest)[0][0] == 1)
    # 笔画数据取不到
    page.route('**/hanzi-data/**', lambda route: route.abort())
    open_practice(page, guest, '电影院')
    ok('offline: 电影院 is asked by its part', 'part' in questions[-1])
    for question in questions:
        if question['type'] == 'fill_word':
            break
        solve(page, question)
        go_on(page)
    ok('offline: without stroke data the part question turns into writing', wait_until(page, lambda: kind(page) == 'write', 8000))
    draw(page, '一')
    check(page)
    ok('offline: and then into typing, saying why', wait_until(page, lambda: kind(page) == 'type', 25000))
    shot(page, 'offline-typing')
    page.locator('[data-fill-input]').fill(question['correctAnswer'])
    check(page)
    ok('offline: typed answers count', feedback(page) == 'correct')
    ctx.close()


def t_part_not_drawn(browser):
    """复习里单独的补部件（平时手写的字）笔画取不到：换成看词选意思，说一声；作答照样记上"""
    ctx = browser.new_context(**MOBILE, service_workers='block')
    page = ctx.new_page()
    page.goto(BASE + '/')
    skip_intro(page)
    guest = current_identity(page)
    page.request.put(f'{BASE}/api/users/{guest}/hsk-level', headers={'X-Guest-Id': guest}, data={'level': 1})
    rounds.serve_audio(page)
    questions = watch_questions(page)
    open_practice(page, guest, '学生')
    practice(page, questions)
    page.route('**/hanzi-data/**', lambda route: route.abort())
    swapped = False
    for _ in range(4):   # 听音、看词选意思考过以后轮到补部件
        days_pass(page, guest, 40)
        page.goto(BASE + '/review')
        while rounds.reach(page, 'summary', 'question') == 'question' and not swapped:
            page.wait_for_timeout(700)
            if page.get_by_text('That question didn’t load').count():
                swapped = True
                break
            question = rounds.state(page)['question']
            if kind(page) == 'write':
                draw(page, '一')
                check(page)
                wait_until(page, lambda: kind(page) == 'type', 25000)
            solve(page, question)
            go_on(page)
        if swapped:
            break
    ok('part not drawn: another question took its place, saying so', swapped and kind(page) == 'meaning')
    shot(page, 'part-not-drawn')
    solve(page, rounds.state(page)['question'])
    go_on(page)
    saved = lambda: rows("SELECT e.question_type FROM extra_exercise_record e JOIN learning_session s USING (session_id) WHERE s.user_id = ? ORDER BY e.id DESC LIMIT 1", guest)
    ok('part not drawn: the new answer is saved', wait_until(page, lambda: saved() == [('meaning',)], 8000))
    ctx.close()


def t_double_click(browser):
    """连点：选项、Check、Continue、词块连点两下，每道题还是只记一次"""
    ctx, page, guest = guest_page(browser)
    rounds.serve_audio(page)
    questions = watch_questions(page)
    open_practice(page, guest, '吗')
    double = lambda target: target.dblclick(delay=20)
    for question in questions:
        now = kind(page)
        if now == 'order':
            for tile in question['order']['tiles']:
                double(bank_tile(page, tile))
            ok('double click: a word goes up once', page.locator('[data-line] button').count() == len(question['order']['tiles']))
        elif now == 'write':
            draw(page, question['correctAnswer'])
        else:
            double(option(page, question['correctAnswer']))
        page.wait_for_timeout(150)
        double(page.get_by_role('button', name='Check', exact=True))
        ok(f'double click: the {now} result stays on screen', feedback(page) == 'correct' and page.wait_for_timeout(700) is None and page.locator('[data-feedback]').count() == 1)
        double(page.locator('[data-feedback-continue]'))
        page.wait_for_timeout(500)
    page.locator('[data-summary]').wait_for(timeout=15000)
    counts = rows("SELECT question_id, COUNT(*) FROM (SELECT session_id, question_id FROM exercise_record UNION ALL SELECT session_id, question_type FROM extra_exercise_record) "
                  'JOIN learning_session s USING (session_id) WHERE s.user_id = ? GROUP BY 1', guest)
    ok(f'double click: one record for each question {counts}', len(counts) == len(questions) and all(n == 1 for _, n in counts))
    ctx.close()


def t_keyboard(browser):
    """电脑上只用键盘：数字选、退格拿回、回车往下，答完空格听"""
    ctx = browser.new_context(viewport={'width': 1440, 'height': 900}, locale='en-US')
    page = ctx.new_page()
    page.goto(BASE + '/')
    skip_intro(page)
    guest = current_identity(page)
    rounds.serve_audio(page)
    questions = watch_questions(page)
    press = page.keyboard.press
    played = []
    page.on('request', lambda request: played.append(request.url) if '/api/audio/' in request.url else None)
    for word in ('吗', '请'):
        open_practice(page, guest, word)
        for question in questions:
            now = kind(page)
            page.wait_for_timeout(300)
            if now == 'order':
                tiles = page.locator('[data-bank] button [lang="zh-CN"]').all_inner_texts()
                press(str(tiles.index(question['order']['tiles'][-1]) + 1))
                press('Backspace')
                ok('keyboard: Backspace takes the last word back', page.locator('[data-line] button').count() == 0)
                for tile in question['order']['tiles']:
                    press(str(tiles.index(tile) + 1))
            elif now == 'part':
                shown = page.locator('button[aria-pressed]').evaluate_all("els => els.map(e => e.querySelector('[lang]').innerText.trim())")
                press(str(shown.index(question['part']['answer']) + 1))
                shot(page, 'keyboard-part')
            elif now == 'write':
                draw(page, question['correctAnswer'])   # 初学者在电脑上也默认手写
            elif now == 'type':
                ok('keyboard: beginners write by default on a computer too', False)
            else:
                shown = page.locator('button[aria-pressed] [lang]').all_inner_texts()
                press(str(shown.index(question['correctAnswer']) + 1))
            page.wait_for_timeout(150)
            press('Enter')
            ok(f'keyboard {word}: {now} answered', feedback(page) == 'correct')
            page.wait_for_timeout(900)
            before = len(played)
            page.evaluate("() => { window.__plays = 0; const real = HTMLMediaElement.prototype.play; HTMLMediaElement.prototype.play = function (...a) { window.__plays += 1; return real.apply(this, a); }; }")
            press('Space')
            page.wait_for_timeout(300)
            ok(f'keyboard {word}: Space plays the {now} answer', page.evaluate('() => window.__plays') > 0 or len(played) > before)
            press('Enter')
            page.wait_for_timeout(700)
        page.locator('[data-summary]').wait_for(timeout=15000)
    ctx.close()


def made_question(word):
    """一个词的连词成句、单独的补部件（data/learning_materials/hsk12/词的题目.json），做成练习接口里的样子。练习里平时轮不到最长的那几个"""
    with open(os.path.join(HANZI_DATA, '..', '..', 'data', 'learning_materials', 'hsk12', '词的题目.json'), encoding='utf-8') as f:
        made = json.load(f)['words'][word]
    order, part = made['order'], made.get('part')
    pinyin = rows('SELECT pinyin FROM example WHERE word_id = ? AND sentence = ?', IDS[word], order['sentence'])[0][0]
    return {'order': {'id': f'order-{IDS[word]}', 'type': 'order', 'question': order['translation'], 'options': order['tiles'],
                      'correctAnswer': ' '.join(order['tiles']), 'order': {**order, 'pinyin': pinyin, 'audio': ''}},
            'part': part and {'id': 'authored-1', 'type': 'fill_word', 'question': '', 'options': [], 'correctAnswer': part['char'], 'part': part}}


SIZES = {'320x568': (320, 568), '360x640': (360, 640), '390x844': (390, 844), 'landscape': (844, 390), 'desktop': (1440, 900)}
FITS = """() => {
  const screen = document.querySelector('[data-screen-scroll]');
  const next = document.querySelector('[data-feedback-continue]')?.getBoundingClientRect();
  const wide = [...document.querySelectorAll('main *')].filter(e => { const r = e.getBoundingClientRect(), page = screen.getBoundingClientRect();
    return r.width > 1 && !e.closest('.sr-only') && (r.right > page.right + 1 || r.left < page.left - 1); }).length;
  const small = [...document.querySelectorAll('main button:not([disabled]), footer button')].filter(b => { const r = b.getBoundingClientRect(); return r.height > 0 && r.height < 43.5; }).map(b => b.innerText);
  return { noSideways: screen.scrollWidth <= screen.clientWidth + 1 && wide === 0, nextInView: !next || (next.bottom <= innerHeight + 1 && next.top > 0), bigEnough: small.length === 0 };
}"""


def t_sizes(browser):
    """两种新题在各种尺寸上：不横向滚动，Continue 在屏幕里，能点的够大；没答、选中、第一次错、答错、答对都看"""
    for name, (width, height) in SIZES.items():
        options_ = dict(viewport={'width': width, 'height': height}, **({} if width >= 1000 else dict(is_mobile=True, has_touch=True)))
        ctx = browser.new_context(locale='en-US', reduced_motion='reduce', **options_)
        page = ctx.new_page()
        page.goto(BASE + '/')
        skip_intro(page)
        guest = current_identity(page)
        rounds.serve_audio(page)
        questions = watch_questions(page)
        bad = []
        look = lambda what: bad.extend((what, page.evaluate(FITS)) for _ in [0] if not all(page.evaluate(FITS).values()))
        for word in ('电影院', '吗', '请'):
            open_practice(page, guest, word)
            for question in questions:
                now = kind(page)
                look(f'{word} {now}')
                if now not in ('part', 'order'):
                    solve(page, question)
                    look(f'{word} {now} right')
                    go_on(page)
                    continue
                label = f'size-{name}-{word}-{now}'
                shot(page, f'{label}-1')
                respond(page, question, False)
                look(f'{word} {now} picked')
                shot(page, f'{label}-2')
                check(page)
                page.get_by_text(re.compile('^Not quite')).first.wait_for()
                page.wait_for_timeout(700)
                look(f'{word} {now} again')
                shot(page, f'{label}-3')
                respond(page, question, word == '请')
                check(page)
                feedback(page)
                page.wait_for_timeout(700)
                look(f'{word} {now} result')
                shot(page, f'{label}-4')
                go_on(page)
        # 四个字一起补部件；字最多的、英文最长的、词块最宽的连词成句
        page.unroute_all()
        rounds.serve_audio(page)
        for word, now in (('不好意思', 'part'), ('晴', 'order'), ('右边', 'order'), ('机场', 'order')):
            question = made_question(word)[now]
            body = json.dumps({'success': True, 'data': {'word': word, 'wordId': IDS[word], 'definition': '', 'source': 'authored', 'reviewTypes': None, 'questions': [question]}})
            page.route('**/api/learning/word/*/exercises*', lambda route, _request=None, body=body: route.fulfill(status=200, content_type='application/json', body=body))
            open_practice(page, guest, word)
            look(f'{word} {now}')
            respond(page, question, False)
            look(f'{word} {now} picked')
            check(page)
            page.get_by_text(re.compile('^Not quite')).first.wait_for()
            page.wait_for_timeout(700)
            look(f'{word} {now} again')
            respond(page, question, False)
            check(page)
            feedback(page)
            page.wait_for_timeout(700)
            look(f'{word} {now} result')
            page.unroute('**/api/learning/word/*/exercises*')
        ok(f'sizes {name}: everything fits', not bad)
        for item in bad:
            print('  ', item)
        ctx.close()


def t_level_done(browser):
    """学完一级：首页、看板、自评页都带到下一级，点了就是下一级的第一个词；没存上时留在原地说一声"""
    first_of = lambda level: rows('SELECT id FROM word WHERE hsk_level = ? ORDER BY freq_rank LIMIT 1', level)[0][0]
    total = rows('SELECT COUNT(*) FROM word WHERE hsk_level = 1')[0][0]
    for start in ('/', '/learning-dashboard', '/word-learning-entrance'):
        ctx, page, guest = guest_page(browser)
        page.request.put(f'{BASE}/api/users/{guest}/hsk-level', headers={'X-Guest-Id': guest}, data={'level': 1})
        con = sqlite3.connect(DB, timeout=10)
        con.execute("INSERT INTO user_progress (user_id, word_id, mastery_level, review_count, next_review_suggested, last_studied, first_studied) "
                    "SELECT ?, id, 0.9, 6, datetime('now', '+9 days'), datetime('now', '-2 days'), datetime('now', '-20 days') FROM word WHERE hsk_level = 1", (guest,))
        con.commit()
        con.close()
        page.goto(BASE + start)
        ok(f'level done {start}: says so', wait_until(page, lambda: f'You’ve learned all {total} HSK\u00a01 words' in page.locator('main').inner_text(), 10000))
        ok(f'level done {start}: no empty "Learn a new word"', page.get_by_text('Learn a new word').count() == 0)
        page.wait_for_timeout(700)
        shot(page, f"done-{start.strip('/') or 'home'}")
        button = page.get_by_role('button', name='Start HSK\u00a02')
        page.route('**/hsk-level', lambda route: route.abort())
        button.click()
        ok(f'level done {start}: says when the level was not saved', wait_until(page, lambda: page.get_by_role('alert').filter(has_text='Couldn’t save your level').count() > 0, 15000)
           and page.url.rstrip('/') == (BASE + start).rstrip('/'))
        shot(page, f"done-{start.strip('/') or 'home'}-unsaved")
        page.unroute('**/hsk-level')
        page.wait_for_timeout(700)
        page.get_by_role('button', name='Start HSK\u00a02').click()
        ok(f'level done {start}: goes on with the first HSK 2 word', wait_until(
            page, lambda: '/word-learning-entrance' in page.url and page.locator('[data-target-word]').count() > 0, 15000)
           and rows('SELECT hsk_level FROM user_profile WHERE user_id = ?', guest) == [(2,)]
           and {v: k for k, v in IDS.items()}[first_of(2)] in page.locator('[data-target-word]').inner_text())
        ctx.close()


def t_pairs(browser):
    """辨析：在学一级的只看到一、二级的词对，先学的在前；四级的还是原来那些"""
    side = lambda beginner: rows("SELECT COUNT(*) FROM confusable_pairs p JOIN word w ON w.id = p.word1_id WHERE (COALESCE(w.hsk_level, 0) IN (1, 2)) = ?", beginner)[0][0]
    for level in (1, 4):
        ctx, page, guest = guest_page(browser)
        page.request.put(f'{BASE}/api/users/{guest}/hsk-level', headers={'X-Guest-Id': guest}, data={'level': level})
        page.goto(BASE + '/confusable-words')
        note = page.get_by_label(re.compile(r'^Pair 1 of \d+$'))
        note.wait_for(timeout=15000)
        shown = int(note.get_attribute('aria-label').split()[-1])
        ok(f'pairs: {shown} for HSK {level}', shown == (side(1) if level == 1 else min(20, side(0))))
        shot(page, f'pairs-{level}')
        if level == 1:
            names = page.evaluate("() => fetch('/api/confusable/pairs?limit=20', { headers: { 'X-Guest-Id': localStorage.getItem('learningSystem.guestId') } }).then(r => r.json()).then(d => d.pairs.map(p => p.word1.id))")
            ranks = [rows('SELECT freq_rank FROM word WHERE id = ?', i)[0][0] for i in names]
            ok('pairs: the ones learned first come first', ranks == sorted(ranks) and len(names) == shown)
            page.wait_for_timeout(600)
            page.get_by_role('button', name='Next pair').first.click()
            page.wait_for_timeout(600)
            ok('pairs: Next pair moves on', page.get_by_label(f'Pair 2 of {shown}').count() > 0)
        ctx.close()


# 页面上标了拼音的每一句：[[拼音, 汉字, 左, 上, 宽]…]
RUBY = """root => [...document.querySelectorAll(root + ' p[lang="zh-CN"]')].map(line => { const box = line.getBoundingClientRect();
    return [...line.querySelectorAll('.inline-flex.items-end')].map(word => { const [pinyin, hanzi] = word.querySelector('.flex-col').children, at = word.getBoundingClientRect();
        return [pinyin.innerText.trim(), hanzi.innerText.trim(), Math.round(at.left - box.left), Math.round(at.top - box.top), Math.round(at.width)]; }); }).filter(words => words.length)"""


def t_pairs_pinyin(browser):
    """一、二级的辨析：例句、常见错误、小测题干都标拼音，空位答完才标、答题前后句子不动；「过 / 了」的「过」全页读轻声。三、四级的不标"""
    pair_id = rows("SELECT id FROM confusable_pairs WHERE questions LIKE '%word1_reading%'")[0][0]
    light = json.loads(rows('SELECT questions FROM confusable_pairs WHERE id = ?', pair_id)[0][0])[0]['pair']['word1_reading']
    for size in ({'width': 390, 'height': 844}, {'width': 320, 'height': 568}, {'width': 844, 'height': 390}, {'width': 1440, 'height': 900}):
        name = f"{size['width']}x{size['height']}"
        ctx = browser.new_context(viewport=size, is_mobile=size['width'] < 1000, has_touch=size['width'] < 1000)
        page = ctx.new_page()
        page.goto(BASE + '/')
        skip_intro(page)
        rounds.serve_audio(page)
        played = []
        page.on('request', lambda request: played.append(request.url) if '/api/audio/' in request.url else None)
        page.goto(f'{BASE}/confusable-words?pair={pair_id}&from=review')
        page.get_by_role('button', name='See the difference').wait_for(timeout=15000)
        pair = page.evaluate("id => fetch('/api/confusable/pair/' + id).then(reply => reply.json()).then(data => data.pair)", pair_id)
        card = page.locator('main h2').first.locator('xpath=../..')
        ok(f'pairs pinyin {name}: the card says guo, with the meaning that goes with it', f"\n{light['pinyin']}\n" in card.inner_text() and light['definition'].split('. ')[1][:20] in card.inner_text().replace('\n', ' '))
        page.wait_for_timeout(600)
        page.get_by_role('button', name=f"Play {light['pinyin']}").first.click()
        ok(f'pairs pinyin {name}: and plays it', wait_until(page, lambda: any(light['audio'] in url for url in played), 5000))
        page.get_by_role('button', name='See the difference').click()
        page.locator('[data-quiz-question="3"]').wait_for()
        page.wait_for_timeout(900)
        # 讲解里的句子：去掉和小测重复的那几句以后，剩下的每一句
        said = [x for line in pair['examples'].split('\n') for x in re.split(r'\s*→\s*', re.sub(r'\s*\(.*', '', line[1:]).strip())]
        said += [x for line in pair['reason'].split('Common mistakes:\n')[1].split('\n') for x in re.findall('([\u4e00-\u9fff][\u4e00-\u9fff，。？！]*)\\s*[✗✓]', line)]
        plain = lambda text: re.sub('[^\u4e00-\u9fff]', '', text)
        shown = page.evaluate(RUBY, 'main')
        ok(f'pairs pinyin {name}: every example and mistake', sorted(plain(x) for x in said) == sorted(''.join(w[1] for w in line) for line in shown[:-4]) and all(w[0] for line in shown[:-4] for w in line))
        before = page.evaluate(RUBY, '[data-quiz-question]')
        ok(f'pairs pinyin {name}: only the blank has no pinyin', len(before) == 4 and all([w[1] == '' for w in line].count(True) == 1 and all(bool(w[0]) == bool(w[1]) for w in line) for line in before))
        for i, question in enumerate(pair['questions']):
            if i:
                page.get_by_role('button', name='Next question').click()
                page.wait_for_timeout(900)
            right = question['options'].index(question['correct_answer'])
            page.locator(f'[data-quiz-question="{i}"] [data-quiz-options] button').nth(right if i % 2 else 1 - right).click()
            page.locator('[data-quiz-result]').wait_for()
            page.wait_for_timeout(500)
            if question['correct_answer'] == pair['word1']['hanzi'] and size['height'] > 400:
                result = page.locator('[data-quiz-result]')
                # 矮屏上结果面板不重复写词（上面的题干里有字有拼音），只留喇叭，选项才露得出来
                ok(f'pairs pinyin {name}: result {i + 1} says guo', result.get_by_role('button', name=f"Play {light['pinyin']}", exact=True).filter(visible=True).count() == 1
                   and (f"\n{light['pinyin']}\n" in result.inner_text()) == (size['height'] >= 600))
            if size['height'] > 400:
                hidden = page.evaluate("""i => document.querySelector(`[data-quiz-question="${i}"] [data-quiz-options]`).getBoundingClientRect().bottom
                    - document.querySelector('[data-quiz-result]').getBoundingClientRect().top""", i)
                ok(f'pairs pinyin {name}: the options stay in sight after answer {i + 1} ({round(-hidden)}px to spare)', hidden <= 0)
        after = page.evaluate(RUBY, '[data-quiz-question]')
        ok(f'pairs pinyin {name}: the answer gets its pinyin', all(w[0] and w[1] for line in after for w in line)
           and [''.join(w[1] for w in line) for line in after] == [plain(q['stem'].replace('( )', q['correct_answer'])) for q in pair['questions']])
        ok(f'pairs pinyin {name}: nothing moves when the answer shows', [[w[2:] for w in line] for line in before] == [[w[2:] for w in line] for line in after])
        ok(f'pairs pinyin {name}: no sideways scroll', page.evaluate("() => { const box = document.querySelector('[data-screen-scroll]'); return box.scrollWidth <= box.clientWidth + 1; }"))
        ctx.close()
    ctx, page, guest = guest_page(browser)
    other = rows('SELECT p.id FROM confusable_pairs p JOIN word w ON w.id = p.word1_id WHERE w.hsk_level = 4 AND p.questions IS NOT NULL ORDER BY p.id LIMIT 1')[0][0]
    page.goto(f'{BASE}/confusable-words?pair={other}&from=review&revisit=1')
    page.locator('[data-quiz-question="0"]').wait_for(timeout=15000)
    ok('pairs pinyin: levels 3 and 4 stay as they were', page.evaluate(RUBY, 'main') == [] and page.locator('[data-quiz-question="0"] p[lang="zh-CN"]').inner_text().strip() != '')
    ctx.close()


def t_pairs_in_sight(browser):
    """辨析小测在小屏、横屏上：每道答完，两个选项（带着勾叉）都露在结果面板上面"""
    ids = [row[0] for row in rows("SELECT p.id FROM confusable_pairs p JOIN word w ON w.id = p.word1_id WHERE w.hsk_level IN (1, 2) ORDER BY p.id")]
    for size in ({'width': 320, 'height': 568}, {'width': 667, 'height': 375}):
        ctx, page, guest = guest_page(browser, viewport=size, is_mobile=True, has_touch=True, reduced_motion='reduce')
        rounds.serve_audio(page)
        hidden = []
        for pair_id in ids[::6]:
            page.goto(f'{BASE}/confusable-words?pair={pair_id}&from=review')
            page.get_by_role('button', name='See the difference').click()
            for i in range(4):
                if i:
                    page.wait_for_timeout(550)
                    page.get_by_role('button', name='Next question').click()
                page.locator(f'[data-quiz-question="{i}"] [data-quiz-options] button').first.click()
                page.locator('[data-quiz-result]').wait_for()
                page.wait_for_timeout(1000)
                top, bottom = page.evaluate("""i => { const box = document.querySelector(`[data-quiz-question="${i}"] [data-quiz-options]`).getBoundingClientRect(), area = document.querySelector('[data-screen-scroll]').getBoundingClientRect();
                    return [box.top - area.top, area.bottom - box.bottom]; }""", i)
                if min(top, bottom) < -1:
                    hidden.append((pair_id, i + 1, round(top), round(bottom)))
        ok(f"pairs in sight {size['width']}x{size['height']}: options after each answer, {len(ids[::6])} pairs {hidden}", not hidden)
        ctx.close()


def practice_until_write(page, questions):
    for question in list(questions):
        if kind(page) == 'write':
            return question
        solve(page, question)
        go_on(page)
    raise AssertionError('no writing question')


def t_several_meanings(browser):
    """几个词性的词：搭配答错了不写它的第一条意思（「花钱」下面写 flower 对不上）；写字题几个意思都写"""
    ctx, page, guest = guest_page(browser)
    rounds.serve_audio(page)
    questions = watch_questions(page)
    open_practice(page, guest, '花')
    said = []
    for question in list(questions):
        solve(page, question, kind(page) != 'collocation')
        if question['type'] == 'collocation':
            said.append(page.locator('[data-feedback]').inner_text())
        go_on(page)
    ok(f'meanings: not in the phrase panel {said}', len(said) == 2 and not any('flower;' in text or ': flower' in text for text in said))
    ctx.close()
    ctx, page, guest = guest_page(browser)
    rounds.serve_audio(page)
    questions = watch_questions(page)
    open_practice(page, guest, '花')
    practice(page, questions, {'definition'})
    ok('meanings: the summary still has the second one', 'to spend' in page.locator('[data-missed]').inner_text())
    open_practice(page, guest, '画')
    question = practice_until_write(page, questions)
    solve(page, question, False)
    ok('meanings: the writing panel has both', all(part in page.locator('[data-feedback]').inner_text().replace('\u00a0', ' ') for part in ('to draw', 'picture')))
    ctx.close()


def t_other_levels(browser):
    """三、四级的练习一点不变：没有听音开头，没有补部件、连词成句，题干不标拼音"""
    ctx, page, guest = guest_page(browser)
    rounds.serve_audio(page)
    questions = watch_questions(page)
    word_id, word = rows("""SELECT w.id, group_concat(c.character, '') FROM word w JOIN character c ON c.word_id = w.id WHERE w.hsk_level = 4
                           AND w.id IN (SELECT word_id FROM exercise_item WHERE question_type = 'collocation') GROUP BY w.id LIMIT 1""")[0]
    seed(page, guest, word_id, word, 'exercise', when='2031-01-01T00:00:00.000Z', extra={'entryModule': 'exercise', 'vksLevel': 'B'})
    page.goto(BASE + '/exercise')
    page.wait_for_selector('[data-round-progress]')
    page.wait_for_timeout(700)
    ok('HSK 4: the same three kinds as before', {q['type'] for q in questions} == {'definition', 'collocation', 'fill_word'} and all('part' not in q and 'reading' not in q for q in questions))
    done = practice(page, questions)
    ok('HSK 4: no new kinds on the page', {now for _, now, _ in done} == {'definition', 'collocation', 'write'})
    # 排不下词块的搭配题写成一行：分词用的空格不露出来
    long_id = rows("SELECT word_id FROM exercise_item WHERE stem = '( ) 的 红绿灯'")[0][0]
    seed(page, guest, long_id, '十字路口', 'exercise', when='2031-01-01T00:00:00.000Z', extra={'entryModule': 'exercise', 'vksLevel': 'B'})
    page.goto(BASE + '/exercise')
    page.wait_for_selector('[data-round-progress]')
    page.wait_for_timeout(700)
    for question in list(questions):
        if question['question'] == '( ) 的 红绿灯':
            break
        solve(page, question)
        go_on(page)
    ok('HSK 4: no spaces between the words of a long phrase', '的红绿灯' in page.locator('[data-stem]').inner_text())
    # 画板里最多两行、写不全：小结里错过的意思题照旧写着意思
    page.set_viewport_size({'width': 320, 'height': 568})
    ids = {name: word_id for word_id, name in rows("SELECT w.id, group_concat(c.character, '') FROM word w JOIN character c ON c.word_id = w.id WHERE w.hsk_level > 2 GROUP BY w.id")}
    seed(page, guest, ids['被'], '被', 'exercise', when='2031-01-01T00:00:00.000Z', extra={'entryModule': 'exercise', 'vksLevel': 'B'})
    page.goto(BASE + '/exercise')
    page.wait_for_selector('[data-round-progress]')
    page.wait_for_timeout(700)
    practice(page, questions, {'definition'})
    ok('HSK 3: the summary says what the missed word means', 'passive voice' in page.locator('[data-missed]').inner_text())
    # 搭配页底部那行意思只在高屏上写
    seed(page, guest, ids['发生'], '发生', 'collocation', when='2031-01-01T00:00:00.000Z', extra={'entryModule': 'collocation', 'vksLevel': 'A'})
    page.goto(BASE + '/collocation-learning')
    page.get_by_role('button', name='Play phrase 1').wait_for()
    page.wait_for_timeout(500)
    meaning = page.get_by_text('to happen; to occur; to take place')
    short = meaning.count() > 0 and meaning.first.is_visible()
    page.set_viewport_size({'width': 390, 'height': 844})
    ok('HSK 4: the word’s meaning is under the phrases on tall screens only', not short and meaning.first.is_visible())
    ctx.close()


TESTS = {'journey': t_journey, 'leave and return': t_leave_and_return, 'offline': t_offline, 'part not drawn': t_part_not_drawn, 'double click': t_double_click, 'keyboard': t_keyboard,
         'sizes': t_sizes, 'level done': t_level_done, 'pairs': t_pairs, 'readings of a pair': t_pairs_pinyin, 'in sight': t_pairs_in_sight, 'several meanings': t_several_meanings, 'other levels': t_other_levels}

if __name__ == '__main__':
    wanted = [a for a in sys.argv[1:] if not a.startswith('--')]
    if '--list' in sys.argv:
        print('\n'.join(TESTS))
        sys.exit()
    with sync_playwright() as p:
        chrome = p.chromium.launch(channel='chrome')
        for title, test in TESTS.items():
            if wanted and not any(w in title for w in wanted):
                continue
            print(f'== {title}', flush=True)
            try:
                test(chrome)
            except Exception:
                traceback.print_exc()
                ok(f'{title}: ran to the end', False)
        passed = sum(1 for _, good in results if good)
        print(f'{passed}/{len(results)} passed', flush=True)
        os._exit(passed != len(results))
