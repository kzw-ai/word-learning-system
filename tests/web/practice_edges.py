"""练习和复习里不常走到、走到了会卡住或者误导人的情况（2026-12-26 审查查出来的，每条都先在旧版上重现过）：
标签页标题露答案、改手写、笔画还没到、收尾时听不了、切到后台、读屏器念的句子、焦点、连点、现在不方便听、多播一遍、
词条取不到、窄屏上的部件块、听音题选错写不写拼音。用法、前置准备同 beginner_practice.py（数据库副本里要先导入一、二级的素材）。

  python3 tests/web/practice_edges.py             # 全部
  python3 tests/web/practice_edges.py quiet       # 只跑名字里含 quiet 的（--list 列出来）
  SHOTS=<目录> python3 tests/web/practice_edges.py strokes"""
import json
import re
import sys
import traceback

from playwright.sync_api import sync_playwright

import review_round as rounds
from beginner_practice import IDS, SIZES, bank_tile, check, days_pass, draw, feedback, go_on, kind, open_practice, option, options, other_option, practice, put, respond, review_until, rows, shot, solve, watch_questions
from helpers import BASE, HIDE, MOBILE, SHOW, current_identity, ok, put_state, results, skip_intro, wait_until

# 往前拨钟：切到后台多久是按时间算的
SHIFT = """() => { window.__off = 0; const now = Date.now.bind(Date), ticks = performance.now.bind(performance);
  Date.now = () => now() + window.__off; performance.now = () => ticks() + window.__off; }"""
COUNT_PLAYS = """() => { window.__plays = 0; const real = HTMLMediaElement.prototype.play;
  HTMLMediaElement.prototype.play = function (...args) { window.__plays += 1; return real.apply(this, args); }; }"""


def fresh(browser, level=1, init=(), **options_):
    """新访客，选好等级，录音给一段静音。不用 service worker：它从缓存里给的数据测试拦不住"""
    ctx = browser.new_context(**{**MOBILE, 'service_workers': 'block', 'locale': 'en-US', **options_})
    for script in init:
        ctx.add_init_script(f'({script})()')
    page = ctx.new_page()
    page.goto(BASE + '/')
    skip_intro(page)
    guest = current_identity(page)
    page.request.put(f'{BASE}/api/users/{guest}/hsk-level', headers={'X-Guest-Id': guest}, data={'level': level})
    rounds.serve_audio(page)
    return ctx, page, guest


def practice_until(page, questions, stop):
    """一题题答对，做到 stop 这种题停下，返回这道题"""
    for question in list(questions):
        if kind(page) == stop:
            return question
        solve(page, question)
        go_on(page)
    raise AssertionError(f'never got to {stop}')


def give(page, word, change):
    """练习接口的回应改一改再给（后端还没有的字段、挑好的选项）。change(data) 就地改"""
    def handle(route, _request=None):
        body = route.fetch().json()
        change(body['data'])
        route.fulfill(status=200, content_type='application/json', body=json.dumps(body))
    page.route('**/api/learning/word/*/exercises*', handle)


def fetched(page):
    """之后取题的地址"""
    urls = []
    page.on('request', lambda request: urls.append(request.url) if re.search(r'/exercises\?|/round\?', request.url) else None)
    return urls


def t_title(browser):
    """标签页标题不带正在练的词：听音、看英文选词、选搭配考的就是它"""
    ctx, page, guest = fresh(browser, viewport={'width': 1280, 'height': 900}, is_mobile=False, has_touch=False)
    questions = watch_questions(page)
    open_practice(page, guest, '学生')
    shown = []
    for question in list(questions):
        shown.append((kind(page), page.title()))
        solve(page, question)
        go_on(page)
    ok(f'title: the word is not in the tab title before answering {shown[0]}', len(shown) == 5 and all('学生' not in title and 'Practice' in title for _, title in shown))
    ctx.close()


def t_write_instead(browser):
    """选过打字的人点「Write it instead」：这一道出手写格，记在本机的选择不变，下一道照旧打字"""
    ctx, page, guest = fresh(browser)
    page.evaluate("() => localStorage.setItem('fill-input-mode', 'type')")
    questions = watch_questions(page)
    saved = lambda: page.evaluate("() => localStorage.getItem('fill-input-mode')")
    button = lambda: page.get_by_role('button', name='Write it instead')
    open_practice(page, guest, '请')
    question = practice_until(page, questions, 'part')
    button().click()
    page.wait_for_timeout(700)
    ok('write instead: the pad comes up, not the keyboard', kind(page) == 'write' and page.locator('canvas').count() == 1)
    ok('write instead: the choice on this device stays', saved() == 'type')
    draw(page, '一')
    check(page)
    ok('write instead: a wrong one can be written again', feedback(page) == 'wrong')
    page.wait_for_timeout(700)
    page.get_by_role('button', name='Write it again').click()
    page.wait_for_timeout(400)
    ok('write instead: written again on the pad', kind(page) == 'write')
    draw(page, question['correctAnswer'])
    check(page)
    ok('write instead: graded as handwriting', feedback(page) == 'correct')
    go_on(page)
    ok('write instead: at the end it asks for the part again', kind(page) == 'part')
    button().click()
    page.wait_for_timeout(700)
    page.get_by_role('button', name='Type instead').click()
    ok('write instead: Type instead still works on that question', wait_until(page, lambda: kind(page) == 'type', 3000))
    solve(page, question)
    go_on(page)
    page.locator('[data-summary]').wait_for(timeout=15000)
    # 混合复习：补部件的「请」改手写，平时手写的「学生」照本机记的打字
    open_practice(page, guest, '学生')
    practice(page, questions)
    days_pass(page, guest, 5)
    page.goto(BASE + '/review')
    first = review_until(page, lambda q: q['type'] == 'fill_word')
    seen = []
    while first:
        if first.get('part'):
            button().click()
            page.wait_for_timeout(700)
        seen.append((bool(first.get('part')), kind(page)))
        solve(page, first)
        go_on(page)
        first = review_until(page, lambda q: q['type'] == 'fill_word')
    ok(f'write instead: the same in a review, and only for that question {seen}', sorted(seen) == [(False, 'type'), (True, 'write')] and saved() == 'type')
    ctx.close()


def t_strokes_slow(browser):
    """笔画还没到：看得出在等，不能选、不能交、数字键不收；几秒还没到就改成手写，说一声；到得晚一点的照常出题"""
    fills = lambda guest: rows("SELECT COUNT(*) FROM exercise_record e JOIN learning_session s USING (session_id) WHERE s.user_id = ? AND e.question_type = 'fill_word'", guest)[0][0]
    held = []

    def waiting(page, name):
        # 数字键、点按都不收，Check 是灰的，画板里看得出在加载
        boxes = page.locator('button[aria-pressed]')
        for i in range(boxes.count()):
            boxes.nth(i).click(force=True)
        page.keyboard.press('1')
        page.wait_for_timeout(200)
        page.keyboard.press('Enter')
        page.wait_for_timeout(300)
        ok(f'{name}: nothing can be picked or handed in while the parts are loading',
           kind(page) == 'part' and page.locator('button[aria-pressed="true"]').count() == 0 and page.get_by_role('button', name='Check', exact=True).is_disabled()
           and page.locator('[data-feedback]').count() == 0 and page.get_by_text(re.compile('^Not quite')).count() == 0)
        ok(f'{name}: it says the question is loading', page.locator('main [role="status"]').filter(has_text='Loading').count() > 0)

    ctx, page, guest = fresh(browser)
    questions = watch_questions(page)
    page.route('**/hanzi-data/**', lambda route: held.append(route))
    open_practice(page, guest, '请')
    practice_until(page, questions, 'part')
    # 取题时已经开始取笔画了，前面几道题的时间也在等：到这一题才开始数几秒
    waiting(page, 'strokes slow')
    shot(page, 'strokes-loading')
    ok('strokes slow: after a few seconds it becomes writing', wait_until(page, lambda: kind(page) == 'write', 8000))
    ok('strokes slow: and says why', page.get_by_text('The parts didn’t load, so write it instead.').count() == 1)
    shot(page, 'strokes-write')
    ok('strokes slow: no answer was recorded for the blank question', fills(guest) == 0)
    ctx.close()

    ctx, page, guest = fresh(browser)
    questions = watch_questions(page)
    held.clear()
    page.route('**/hanzi-data/**', lambda route: held.append(route))
    open_practice(page, guest, '请')
    question = practice_until(page, questions, 'part')
    page.wait_for_timeout(1500)
    for route in held:
        route.continue_()
    page.unroute('**/hanzi-data/**')
    ok('strokes late: the parts show up and can be answered', wait_until(page, lambda: options(page).count() == 4, 5000) and solve(page, question) == 'correct')
    ctx.close()

    # 混合复习里停在补部件这道刷新：这时没有预先取笔画
    ctx, page, guest = fresh(browser)
    questions = watch_questions(page)
    open_practice(page, guest, '请')
    practice(page, questions)
    days_pass(page, guest, 5)
    page.goto(BASE + '/review')
    review_until(page, lambda q: bool(q.get('part')))
    before = fills(guest)
    page.route('**/hanzi-data/**', lambda route: held.append(route))
    page.reload()
    rounds.reach(page, 'question')
    page.wait_for_timeout(700)
    waiting(page, 'strokes slow in a review')
    ok('strokes slow in a review: becomes writing, saying why', wait_until(page, lambda: kind(page) == 'write', 8000)
       and page.get_by_text('The parts didn’t load, so write it instead.').count() == 1)
    ok('strokes slow in a review: no answer was recorded for the blank question', fills(guest) == before)
    ctx.close()


def t_last_listening(browser):
    """最后只剩重考的听音题：说听不了、录音放不出来，都是收尾。没存上要说、能再试，收尾慢时看得出在等"""
    RECORD = '**/api/learning/exercise/record'

    def at_the_end(page, guest, questions):
        """听音答错、别的都对，最后一道的作答存不上，停在重考的听音题上"""
        open_practice(page, guest, '学生')
        for i, question in enumerate(list(questions)):
            if i == len(questions) - 1:
                page.route(RECORD, lambda route: route.fulfill(status=500, content_type='application/json', body='{"success": false}'))
            solve(page, question, question['type'] != 'listen')
            go_on(page)

    cannot = lambda page: page.get_by_role('button', name='I can’t listen right now')
    alert = lambda page: page.get_by_role('alert').filter(has_text='Couldn’t save your answers').count() == 1
    ctx, page, guest = fresh(browser)
    questions = watch_questions(page)
    at_the_end(page, guest, questions)
    ok('last listening: only the missed one is left', kind(page) == 'listen')
    page.wait_for_timeout(700)
    cannot(page).click()
    ok('last listening: says the answers are not saved', wait_until(page, lambda: alert(page), 8000))
    shot(page, 'last-listening-unsaved')
    page.wait_for_timeout(700)
    # 也可以把这道答完：选了就是 Check
    option(page, '学生').click()
    ok('last listening: it can still be answered', page.get_by_role('button', name='Check', exact=True).is_enabled())
    page.get_by_role('button', name='Check', exact=True).click()
    ok('last listening: and Continue says it again', feedback(page) == 'correct')
    page.wait_for_timeout(700)
    page.locator('[data-feedback-continue]').click()
    ok('last listening: under the result as before', wait_until(page, lambda: page.locator('[data-feedback] [data-save-error]').count() == 1, 8000))
    ctx.close()

    ctx, page, guest = fresh(browser)
    questions = watch_questions(page)
    at_the_end(page, guest, questions)
    page.wait_for_timeout(700)
    cannot(page).click()
    wait_until(page, lambda: alert(page), 8000)
    page.unroute(RECORD)
    slow = []
    page.route('**/api/confusable/for-word/*', lambda route: slow.append(route))
    page.wait_for_timeout(700)
    page.get_by_role('button', name='Try again', exact=True).click()
    ok('last listening: shows it is finishing', wait_until(page, lambda: slow and page.locator('button[aria-busy="true"]').count() == 1, 5000))
    ok('last listening: cannot be asked to skip twice meanwhile', cannot(page).is_disabled())
    shot(page, 'last-listening-finishing')
    for route in slow:
        route.continue_()
    ok('last listening: Try again gets to the summary', wait_until(page, lambda: page.locator('[data-summary]').count() == 1, 15000))
    saved = rows("SELECT COUNT(*) FROM exercise_record e JOIN learning_session s USING (session_id) WHERE s.user_id = ? AND e.question_type = 'fill_word'", guest)[0][0]
    ok('last listening: with every answer saved', saved == 1)
    ctx.close()

    # 录音这时也放不出来：不用点就在收尾，一样要说
    ctx, page, guest = fresh(browser)
    questions = watch_questions(page)
    open_practice(page, guest, '学生')
    for i, question in enumerate(list(questions)):
        if i == len(questions) - 1:
            page.route(RECORD, lambda route: route.fulfill(status=500, content_type='application/json', body='{"success": false}'))
            rounds.serve_audio(page, 'missing')
        solve(page, question, question['type'] != 'listen')
        go_on(page)
    ok('last listening: says so when the recording fails too', wait_until(page, lambda: alert(page), 10000))
    ctx.close()


def t_away_while_ordering(browser):
    """连词成句排到一半切到后台，另一台设备学了别的词：回来还在原处，排好的也在（和选好一项还没交时一样）"""
    ctx, page, guest = fresh(browser, init=[SHIFT])
    questions = watch_questions(page)
    # 位置来自服务器：另一台设备保存的才会并进来
    put_state(page, guest, IDS['吗'], '吗', 'exercise')
    page.evaluate("(guest) => localStorage.removeItem('learningSession:' + guest)", guest)
    page.goto(BASE + '/exercise')
    page.wait_for_selector('[data-round-progress]', timeout=15000)
    page.wait_for_timeout(1500)
    question = practice_until(page, questions, 'order')
    put(page, question['order']['tiles'][:-1])
    page.wait_for_timeout(1500)
    page.evaluate(HIDE)
    page.evaluate('() => { window.__off += 45000; }')
    put_state(page, guest, IDS['学生'], '学生', 'word')
    page.wait_for_timeout(500)
    page.evaluate(SHOW)
    page.wait_for_timeout(5000)
    ok('away: the half-made sentence is still there', '/exercise' in page.url and kind(page) == 'order' and page.locator('[data-line] button').count() == len(question['order']['tiles']) - 1)
    ctx.close()


def t_spoken_sentence(browser):
    """叠字词的填字题：读屏器听到的是整句，空位念 blank，后半截不丢"""
    ctx, page, guest = fresh(browser)
    questions = watch_questions(page)
    for word, rest in (('爸爸', '在做饭，妈妈在看书。'), ('妈妈', '是老师。')):
        open_practice(page, guest, word)
        practice_until(page, questions, 'write')
        spoken = page.locator('[data-stem] .sr-only').first.text_content()
        ok(f'spoken: {spoken}', spoken.rstrip().endswith(rest) and '(blank)' in spoken and word not in spoken)
    ctx.close()


def t_order_focus(browser):
    """连词成句第一次排错以后：每动一块，焦点不再跳回「Not quite」那句、页面也不跟着滚；
    只用键盘放上最后一块，焦点到 Check"""
    ctx, page, guest = fresh(browser)
    questions = watch_questions(page)
    open_practice(page, guest, '吗')
    question = practice_until(page, questions, 'order')
    respond(page, question, False)
    check(page)
    page.get_by_text(re.compile('^Not quite')).first.wait_for()
    page.wait_for_timeout(500)
    on_note = "() => Boolean(document.activeElement?.innerText?.startsWith('Not quite'))"
    ok('order focus: the note is read out once', page.evaluate(on_note))
    page.evaluate('() => document.activeElement.blur()')
    page.locator('[data-line] button').last.click()
    page.wait_for_timeout(300)
    ok('order focus: moving a word does not go back to the note', not page.evaluate(on_note))
    ctx.close()

    ctx, page, guest = fresh(browser, viewport={'width': 1280, 'height': 900}, is_mobile=False, has_touch=False)
    questions = watch_questions(page)
    open_practice(page, guest, '吗')
    question = practice_until(page, questions, 'order')
    for tile in question['order']['tiles']:
        bank_tile(page, tile).focus()
        page.keyboard.press('Enter')
        page.wait_for_timeout(150)
    ok('order focus: the last word placed with the keyboard leads to Check', page.evaluate('() => document.activeElement?.innerText?.trim()') == 'Check')
    page.keyboard.press('Enter')
    ok('order focus: Enter hands it in', feedback(page) == 'correct')
    ctx.close()


def t_double_tap_to_pad(browser):
    """连点两下「Write it instead」：第二下不在刚出来的手写格里点出墨点"""
    ctx, page, guest = fresh(browser)
    questions = watch_questions(page)
    open_practice(page, guest, '请')
    question = practice_until(page, questions, 'part')
    box = page.get_by_role('button', name='Write it instead').bounding_box()
    at = (box['x'] + box['width'] / 2, box['y'] + box['height'] / 2)
    page.mouse.click(*at)
    page.wait_for_timeout(120)
    inside = page.locator('canvas').bounding_box()
    ok('double tap: the second tap lands on the pad', inside['x'] < at[0] < inside['x'] + inside['width'] and inside['y'] < at[1] < inside['y'] + inside['height'])
    page.mouse.click(at[0] + 3, at[1] - 4)
    page.wait_for_timeout(300)
    ok('double tap: no ink on the new pad', page.get_by_role('button', name='Undo').is_disabled() and page.get_by_role('button', name='Check', exact=True).is_disabled())
    page.wait_for_timeout(600)
    draw(page, question['correctAnswer'])
    check(page)
    ok('double tap: writing works right after', feedback(page) == 'correct')
    ctx.close()


def t_quiet(browser):
    """说过「现在不方便听」：这次打开期间练习、复习都不再出听音题，取题时告诉后端"""
    ctx, page, guest = fresh(browser)
    questions = watch_questions(page)
    urls = fetched(page)
    open_practice(page, guest, '学生')
    ok('quiet: not asked for before', kind(page) == 'listen' and 'quiet' not in urls[-1])
    page.get_by_role('button', name='I can’t listen right now').click()
    page.wait_for_timeout(700)
    practice(page, [q for q in questions if q['type'] != 'listen'])
    # 站内跳转，不刷新：下一个词直接练习
    page.wait_for_timeout(700)
    page.get_by_role('button', name='Next word').click()
    page.locator('[data-target-word]').wait_for(timeout=15000)
    page.wait_for_timeout(900)
    word = page.locator('[data-target-word]').inner_text().replace('\n', '')
    page.get_by_text('I can use it in a sentence.').click()
    for _ in range(4):
        page.get_by_role('button', name=re.compile('^(Continue|Start practice)$')).click()
        page.wait_for_timeout(1200)
        if '/exercise' in page.url:
            break
    page.wait_for_url('**/exercise', timeout=15000)
    page.wait_for_selector('[data-round-progress]')
    page.wait_for_timeout(700)
    ok(f'quiet: the next word ({word}) does not start with listening', kind(page) != 'listen')
    ok('quiet: the server is told', 'quiet=1' in urls[-1])
    practice(page, [q for q in questions if q['type'] != 'listen'])
    days_pass(page, guest, 5)
    page.evaluate("() => window.next.router.push('/review')")
    page.wait_for_url('**/review', timeout=15000)
    asked = []
    while True:
        question = review_until(page, lambda q: q['type'] not in asked)
        if question is None:
            break
        asked.append(question['type'])
    ok(f'quiet: a review leaves listening out too {asked}', 'listen' not in asked and len(asked) > 2)
    ok('quiet: the server is told in a review', any('/round?' in url and 'quiet=1' in url for url in urls))
    ctx.close()


def t_quiet_order(browser):
    """说了听不了：连词成句第一次排错不放整句、没有喇叭，答对以后也不自己出声"""
    ctx, page, guest = fresh(browser)
    questions = watch_questions(page)
    open_practice(page, guest, '我')
    page.get_by_role('button', name='I can’t listen right now').click()
    page.wait_for_timeout(700)
    left = [q for q in questions if q['type'] != 'listen']
    question = practice_until(page, left, 'order')
    played = []
    page.on('request', lambda request: played.append(request.url) if '/api/audio/' in request.url else None)
    respond(page, question, False)
    check(page)
    page.get_by_text(re.compile('^Not quite')).first.wait_for()
    page.wait_for_timeout(900)
    ok(f'quiet order: nothing plays after a wrong try {played}', not played and page.get_by_role('button', name='Play the sentence').count() == 0)
    respond(page, question)
    check(page)
    page.wait_for_timeout(900)
    ok(f'quiet order: nor after the right one {played}', page.locator('[data-feedback="correct"]').count() == 1 and not played)
    ctx.close()


def t_no_second_play(browser):
    """听音题答完点 Continue：录音不会又放一次"""
    ctx, page, guest = fresh(browser, init=[COUNT_PLAYS])
    questions = watch_questions(page)
    open_practice(page, guest, '学生')
    solve(page, questions[0])
    page.wait_for_timeout(700)
    before = page.evaluate('() => window.__plays')
    page.locator('[data-feedback-continue]').click()
    page.wait_for_timeout(700)
    ok('no second play: Continue does not start the recording again', before > 0 and page.evaluate('() => window.__plays') == before)
    ctx.close()


def t_word_not_found(browser):
    """词条接口出错：补部件题用练习接口给的拼音；后端还没给的时候照样能答"""
    ctx, page, guest = fresh(browser)
    questions = watch_questions(page)
    page.route(re.compile(r'/word/\d+$'), lambda route: route.fulfill(status=500, content_type='application/json', body='{}'))
    give(page, '请', lambda data: data.update(pinyin='qǐng'))
    open_practice(page, guest, '请')
    question = practice_until(page, questions, 'part')
    ok('no word entry: the part question still has its pinyin', 'qǐng' in page.locator('[data-stem]').inner_text())
    ok('no word entry: and can be answered', solve(page, question) == 'correct')
    page.unroute('**/api/learning/word/*/exercises*')
    give(page, '请', lambda data: data.pop('pinyin', None))
    open_practice(page, guest, '电影院')
    question = practice_until(page, questions, 'part')
    ok('no word entry: without it the question works as before', solve(page, question) == 'correct')
    ctx.close()


def t_one_session(browser):
    for away in (False, True):
        ctx, page, guest = fresh(browser)
        questions = watch_questions(page)
        paths = []
        page.on('request', lambda r: paths.append(r.url) if r.method == 'POST' else None)
        open_practice(page, guest, '学生')
        if away:
            page.get_by_role('button', name='I can’t listen right now').click()
            page.wait_for_timeout(700)
            # 会话看 hidden，单题时钟看 visibilityState，模拟切后台时两者要同步。
            page.evaluate("""() => {
                Object.defineProperty(document, 'hidden', { get: () => document.visibilityState === 'hidden', configurable: true });
            }""")
            page.evaluate(HIDE)
            page.wait_for_timeout(3200)
            page.evaluate(SHOW)
        practice(page, [q for q in questions if not away or q['type'] != 'listen'])
        page.wait_for_timeout(1500)
        sessions = rows("SELECT completed, initial_level, end_time, duration_seconds, active_time_seconds, "
                        "(SELECT COUNT(*) FROM exercise_record e WHERE e.session_id = s.session_id) "
                        "FROM learning_session s WHERE user_id = ? AND module_type = 'exercise'", guest)
        case = '跳过听音题、切到后台再回来' if away else '正常学完一个词'
        completed, level, ended, duration, active, answers = sessions[0] if len(sessions) == 1 else (None,) * 6
        ok(f'{case}，只建一节练习，保存档位、时长和作答，不上报操作',
           not any('/api/learning/events/batch' in url for url in paths)
           and sum(url.endswith('/api/learning/session/start') for url in paths) == 1
           and any(url.endswith('/api/learning/exercise/record') for url in paths)
           and completed == 1 and level == 'B' and ended is not None and answers > 0
           and duration is not None and active is not None and 0 < active <= duration - (2 if away else 0))
        ctx.close()


def t_changed_choice(browser):
    """交卷前改选过几次要存下来（排复习用），练习页和混合复习都是"""
    stored = "SELECT question_type, hesitation_count FROM exercise_record e JOIN learning_session s USING (session_id) WHERE s.user_id = ? AND e.question_id = ? ORDER BY e.id DESC LIMIT 1"
    ctx, page, guest = fresh(browser)
    questions = watch_questions(page)
    open_practice(page, guest, '学生')
    for question in list(questions):
        if question['type'] == 'definition':
            break
        solve(page, question)
        go_on(page)
    for right in (False, True, False, True):
        respond(page, question, right)
    check(page)
    feedback(page)
    ok('changed choice: practice stores three changes', wait_until(page, lambda: [r[1] for r in rows(stored, guest, str(question['id']))] == [3]))
    ctx.close()
    ctx, page, guest, _ = rounds.reviewer(browser, 1)
    page.goto(BASE + '/review')
    while rounds.reach(page, 'question', 'material') == 'material' or rounds.state(page)['question']['type'] not in ('definition', 'collocation'):
        if rounds.state(page)['step']['kind'] == 'material':
            page.wait_for_timeout(600)
            page.get_by_role('button', name='Continue').click()
            page.wait_for_timeout(300)
        else:
            rounds.solve(page)
            rounds.go_on(page)
    asked = str(rounds.state(page)['question']['id'])
    for right in (False, True, False, True):
        rounds.fill_in(page, right)
    rounds.check(page)
    rounds.reach(page, 'result')
    ok('changed choice: review stores three changes', wait_until(page, lambda: [r[1] for r in rows(stored, guest, asked)] == [3]))
    ctx.close()


def t_part_tiles(browser):
    """汉字页的部件块：窄屏上不伸出卡片，字不出块；彳、犭 不压住后面的标点，刂 前面不空一大块"""
    ctx, page, guest = fresh(browser)
    OUT = """() => [...document.querySelectorAll('[aria-label="Parts"]')].flatMap(list => { const box = list.getBoundingClientRect();
      return [...list.querySelectorAll('li')].flatMap(li => { const r = li.getBoundingClientRect(), texts = [...li.querySelectorAll('p span:not(.sr-only)')].map(s => s.getBoundingClientRect());
        return [Math.max(r.right - box.right, ...texts.map(t => t.right - r.right)), li.innerText.replace(/\\s+/g, ' ')]; }); })"""
    from helpers import seed

    def page_of(word):
        seed(page, guest, IDS[word], word, 'character', when='2031-01-01T00:00:00.000Z', extra={'entryModule': 'character'})
        page.goto(BASE + '/character-learning')
        page.locator('main:not([aria-busy])').wait_for()
        page.wait_for_timeout(500)
    bad = {}
    for word in ('不要', '喜欢', '现在', '这个', '哥哥', '运动', '进去'):
        page_of(word)
        for width, height in ((390, 844), (375, 667), (360, 640), (320, 568)):
            page.set_viewport_size({'width': width, 'height': height})
            page.wait_for_timeout(120)
            found = page.evaluate(OUT)
            worst = max(found[::2], default=0)
            if worst > 1:
                bad[f'{word}@{width}'] = round(worst)
            if word in ('不要', '哥哥'):
                shot(page, f'parts-{width}-{word}', 100)
    ok(f'part tiles: inside the card on every width {bad}', not bad)
    page.set_viewport_size({'width': 390, 'height': 844})
    room = lambda part, side: page.evaluate(f"""(part) => {{ const el = [...document.querySelectorAll('main [lang="zh-CN"]')].find(e => e.textContent === part && !e.closest('.sr-only') && !e.closest('[aria-label="Parts"]') && !e.closest('svg'));
        return el && parseFloat(getComputedStyle(el).margin{side}) / parseFloat(getComputedStyle(el).fontSize); }}""", part)
    page_of('往')
    ok(f"part tiles: 彳 keeps clear of what comes after it ({room('彳', 'Right')})", room('彳', 'Right') is not None and room('彳', 'Right') > -0.3)
    shot(page, 'parts-往', 100)
    page_of('猫')
    ok(f"part tiles: 犭 too ({room('犭', 'Right')})", room('犭', 'Right') is not None and room('犭', 'Right') > -0.3)
    page_of('别')
    ok(f"part tiles: 刂 does not start with a gap ({room('刂', 'Left')})", room('刂', 'Left') is not None and room('刂', 'Left') < -0.2)
    shot(page, 'parts-别', 100)
    page_of('你')
    ok(f"part tiles: 亻 as before ({room('亻', 'Right')})", room('亻', 'Right') == -0.4)
    ctx.close()


def t_listening_pinyin(browser):
    """听音题选错：提示和结果面板都写上选的那个词的拼音，只差声调也看得出错在哪；后端没给拼音时照旧"""
    choices = ['买', '卖', '是', '他']

    def with_pinyin(data, pinyin):
        for question in data['questions']:
            if question['type'] == 'listen':
                question.update(options=choices, optionMeaning={'买': 'to buy', '是': 'to be (am, is, are)', '他': 'he; him'})
                question.pop('optionPinyin', None)
                if pinyin:
                    question['optionPinyin'] = {'买': 'mǎi', '卖': 'mài', '是': 'shì', '他': 'tā'}
    for size in ('390x844', '320x568'):
        width, height = SIZES[size]
        ctx, page, guest = fresh(browser, viewport={'width': width, 'height': height})
        give(page, '卖', lambda data: with_pinyin(data, True))
        open_practice(page, guest, '卖')
        option(page, '买').click()
        check(page)
        note = page.locator('[data-wrong-option]')
        note.wait_for()
        ok(f'listening pinyin {size}: next to the word that was picked', note.inner_text().replace('\u00a0', ' ') == '买 mǎi: to buy')
        shot(page, f'listen-pinyin-{size}-1', 500)
        page.wait_for_timeout(600)
        option(page, '是').click()
        check(page)
        feedback(page)
        page.wait_for_timeout(800)
        # 最矮的屏幕上放不下，选错的这一行照旧收起（AnswerSheet 的 fitSheet）
        if size != '320x568':
            ok(f'listening pinyin {size}: in the result too', '是 shì: to be (am, is, are)' in page.locator('[data-feedback]').inner_text().replace('\u00a0', ' '))
        shot(page, f'listen-pinyin-{size}-2', 300)
        ctx.close()
    ctx, page, guest = fresh(browser)
    give(page, '卖', lambda data: with_pinyin(data, False))
    open_practice(page, guest, '卖')
    option(page, '买').click()
    check(page)
    page.locator('[data-wrong-option]').wait_for()
    ok('listening pinyin: without it the line is as before', page.locator('[data-wrong-option]').inner_text() == '买: to buy')
    ctx.close()

    # 混合复习，三、四级：选项里带 pinyin
    ctx, page, guest = rounds.reviewer(browser, 4)[:3]
    rounds.serve_audio(page)

    def add(route, _request=None):
        body = route.fetch().json()
        for item in body['data']:
            for entry in ((item.get('extra') or {}).get('listen') or {}).get('options', []):
                entry['pinyin'] = 'cèshì'
        route.fulfill(status=200, content_type='application/json', body=json.dumps(body))
    page.route('**/api/review/user/*/round?*', add)
    page.goto(BASE + '/review')
    question = review_until(page, lambda q: q['type'] == 'listen')
    ok('listening pinyin: got to a listening question in a review', question is not None)
    wrong = other_option(page, question['correctAnswer'])
    wrong.click()
    check(page)
    page.locator('[data-wrong-option]').wait_for()
    ok('listening pinyin: the same in a review of HSK 3 and 4 words', ' cèshì: ' in page.locator('[data-wrong-option]').inner_text().replace('\u00a0', ' '))
    ctx.close()


TESTS = {'title': t_title, 'write instead': t_write_instead, 'strokes slow': t_strokes_slow, 'last listening': t_last_listening, 'away while ordering': t_away_while_ordering,
         'spoken sentence': t_spoken_sentence, 'order focus': t_order_focus, 'double tap to pad': t_double_tap_to_pad, 'quiet': t_quiet, 'silent order': t_quiet_order, 'no second play': t_no_second_play,
         'word not found': t_word_not_found, 'one session': t_one_session, 'changed choice': t_changed_choice, 'part tiles': t_part_tiles, 'listening pinyin': t_listening_pinyin}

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
