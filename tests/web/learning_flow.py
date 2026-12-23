"""学习流程的浏览器回归（从 App 移植的几条修复）：字页不退回自评页、学习会话没建成时重建、Continue 连点、
弱网下作答不逐条重试、收尾跨午夜不记成今天已复习。用法、前置准备见 tests/README.md「网页浏览器回归」。

T1 (B12) character page: no step back to self-check; top-left button leaves to Home.
T2 (C2) first session/start fails: the page rebuilds the session within 30 s, events get through.
T2b (C2) first session/start fails, the learner leaves within a few seconds: the session is rebuilt and ended.
T2c (C2) self-check session/start fails, the learner picks A at once: the rebuilt session stays 'entrance'.
T2d (C2) first session/start still pending when the learner leaves, then fails: rebuilt once, ended, events saved.
T2e (C2) first session/start reaches the server but the response is lost after leaving: one session, ended.
T3 (A2) double-clicking Continue after the last base question does not skip the repeat round.
T3b (A2) Continue clicked again in the next microtask, task and frame: advances one question only.
T3c (A2) "Type it again" clicked while Continue is moving to the repeat: the repeat does not show the answer.
T4 (R4) after a failed save, answers within 15 s are queued without retrying; the final Continue saves all.
T4c (A2) the round is finished but the page after it never loads: "Type it again" cannot reopen the answer.
T5 (R5) finishing a review after midnight does not mark it as reviewed today.
T5b (R5) last base answer yesterday, repeat-round answer after midnight: not marked reviewed today.
T7 (B12) browser Back from the character page goes to the page before self-check, not to self-check.
T7a (B12) Dashboard clicked while self-check is ending and its code is slow; Continue again on the way out: ignored,
    and one completion event (also after the full page load that follows).
T7b (B12) Dashboard clicked (and loads normally) while self-check is ending: Back skips self-check.
T7c (B12) the list of due reviews arrives after self-check was submitted: "review first" does not replace it.
T7d (B12) Dashboard clicked (twice; its code is slow), then Continue: self-check is not submitted on the way out.
T7e (B12) something else on the page heads elsewhere (its code is slow), then Continue: not submitted on the way out.
T7f (B12) that other navigation is called off: Continue works again (submitted once).
T7g (B12) an older navigation's completion arrives after a newer one started (route events sent directly, in the order
    Next sends them when the older one is being rendered): Continue stays off.
T7h (B12) browser Back to a page whose code fails (route events sent directly; the address bar already shows the target,
    Next's route is still self-check, so Next falls back to a full page load): Continue is off meanwhile.
T7i (B12) an older navigation (route events sent directly) is overtaken by Dashboard (its code is slow), which a
    hash-only navigation then calls off: Continue works again (submitted once).
T7k (B12) Review and Dashboard start in the same go (both codes slow; Next cannot call off the first); a hash-only
    navigation calls off Dashboard: while Review is still on its way, Continue stays off (then Review opens).
T7l (B12) as T7k, but both are navigations to Review from elsewhere: calling off one leaves the other one's lock.
T8 (B12) the character page's code does not load in time (Next falls back to a full page load): Back skips self-check.
T8a (B12) that full page load is stopped by the learner: self-check unlocks again.
T8b (B12) that full page load is just very slow: after 15 s self-check unlocks and the old load is called off;
    the session end, which timed out while waiting, is sent again.
T8c (B12) calling off that load also cuts off the events upload in flight (the session end was already confirmed):
    the events are sent again.
T8d (B12) the learner goes to the dashboard while that load is pending: it is called off, and the session end and
    events upload it cuts off are sent again.
T8e (B12) as T8d, but the session was not created at first and its second try (sent at Continue) is what gets cut off:
    it is created after all, ended, with its events.
T8f (B12) as T8d, but what gets cut off is what an earlier self-check left behind when the learner left it
    (that one was not submitted: ended as not completed).
T8g (B12) as T8e, but creating the session again takes 12 s and the first events upload after it fails: a later
    round sends the events.
T9 a word without phrases: rating C starts at Sentences, the Phrases step cannot be opened, Continue skips it.

  python3 tests/web/learning_flow.py            # 全部（约 18 分钟），最后一行应为 98/98 passed
  python3 tests/web/learning_flow.py T2b T5b    # 只跑这几项

前端地址取 WEB_BASE（默认 http://127.0.0.1:3100），后端取 WEB_API（默认 http://127.0.0.1:5004），
后端用的数据库副本取 WEB_DB（默认 /tmp/webtests.db，同 README 里启动后端的 WORDS_DB_PATH）：几项检查直接读库核对。
"""
import json
import os
import re
import sqlite3
import sys
import time
import uuid
import urllib.request
from datetime import datetime, timedelta, timezone
from playwright.sync_api import sync_playwright

BASE = os.environ.get('WEB_BASE', 'http://127.0.0.1:3100').rstrip('/')
API = os.environ.get('WEB_API', 'http://127.0.0.1:5004').rstrip('/')
DB = os.environ.get('WEB_DB', '/tmp/webtests.db')
ONLY = set(sys.argv[1:])
results = []


def check(name, ok, detail=''):
    results.append((name, ok))
    print(('PASS ' if ok else 'FAIL ') + name + (f'  [{detail}]' if detail else ''))


def new_guest():
    return 'guest_flow' + uuid.uuid4().hex[:20]


def context(browser, guest, **options):
    api('PUT', f'/api/users/{guest}/hsk-level', guest, {'level': 4})
    ctx = browser.new_context(viewport={'width': 390, 'height': 844}, locale='en-US', **options)
    ctx.add_cookies([{'name': 'guest_id', 'value': guest, 'url': BASE}])
    ctx.add_init_script(f"window.localStorage.setItem('learningSystem.guestId', '{guest}');")
    return ctx


def api(method, path, guest, body=None):
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(API + path, data=data, method=method,
                                 headers={'Content-Type': 'application/json', 'X-Guest-Id': guest})
    with urllib.request.urlopen(req) as resp:
        return json.load(resp)


def learn_now(guest, word_id):
    """Mark a word as learned through the API (self-check + one practice, now)."""
    now = datetime.now(timezone.utc)
    iso = lambda d: d.strftime('%Y-%m-%dT%H:%M:%S.000Z')
    for module, kind in (('entrance', 'learning'), ('exercise', 'exercise')):
        sid = str(uuid.uuid4())
        api('POST', '/api/learning/session/start', guest, {'sessionId': sid, 'userId': guest, 'wordId': word_id,
            'sessionType': kind, 'moduleType': module, 'initialLevel': 'D', 'startTime': iso(now)})
        if module == 'exercise':
            for q in api('GET', f'/api/learning/word/{word_id}/exercises', guest)['data']['questions']:
                api('POST', '/api/learning/exercise/record', guest, {'sessionId': sid, 'attemptId': str(uuid.uuid4()),
                    'questionId': q['id'], 'questionType': q['type'], 'userAnswer': q['correctAnswer'],
                    'correctAnswer': q['correctAnswer'], 'isCorrect': True, 'startTime': iso(now),
                    'endTime': iso(now), 'sentAt': iso(now)})
        api('POST', '/api/learning/session/end', guest, {'sessionId': sid, 'endTime': iso(now), 'durationSeconds': 60})


def make_due(guest, word_id=1):
    """One word answered 3 days ago (late upload), so it is due for review today."""
    now = datetime.now(timezone.utc)
    iso = lambda d: d.strftime('%Y-%m-%dT%H:%M:%S.000Z')
    sid = str(uuid.uuid4())
    past = now - timedelta(days=3)
    api('POST', '/api/learning/session/start', guest, {'sessionId': sid, 'userId': guest, 'wordId': word_id,
        'sessionType': 'exercise', 'moduleType': 'exercise', 'initialLevel': 'A', 'startTime': iso(past)})
    for k, q in enumerate(api('GET', f'/api/learning/word/{word_id}/exercises', guest)['data']['questions']):
        t = past + timedelta(seconds=20 * k)
        api('POST', '/api/learning/exercise/record', guest, {'sessionId': sid, 'attemptId': str(uuid.uuid4()),
            'questionId': q['id'], 'questionType': q['type'], 'userAnswer': q['correctAnswer'],
            'correctAnswer': q['correctAnswer'], 'isCorrect': True, 'startTime': iso(t),
            'endTime': iso(t + timedelta(seconds=10)), 'sentAt': iso(now)})
    api('POST', '/api/learning/session/end', guest, {'sessionId': sid, 'endTime': iso(past + timedelta(minutes=3)),
        'durationSeconds': 180})
    return [d['word_id'] for d in api('GET', f'/api/review/user/{guest}/due', guest)['data']]


def prepare_multichar(guest):
    """Learn single-character recommendations until the next new word has two or more characters."""
    import urllib.parse
    ctx = urllib.parse.quote(json.dumps({'new_only': True}))
    for _ in range(15):
        rec = api('GET', f'/api/adaptive/recommendation/{guest}?context={ctx}', guest)['data']
        if len(rec.get('word') or '') >= 2:
            return rec['word']
        learn_now(guest, rec['word_id'])
    raise SystemExit('no multi-character word recommended')


def start_new_word(page):
    """Home -> self-check -> rate 'never seen' -> character page. Returns the word id from the URL session."""
    page.goto(BASE + '/word-learning-entrance', wait_until='networkidle')
    if page.get_by_role('button', name='Learn a new word').count():
        page.get_by_role('button', name='Learn a new word').click()
    page.get_by_text('I have never seen this word.').click()
    page.get_by_role('button', name='Continue').click()
    page.wait_for_url(re.compile(r'/(character|word)-learning$'))
    page.wait_for_load_state('networkidle')


def go_to_exercise(page):
    for _ in range(6):
        if '/exercise' in page.url:
            break
        page.get_by_role('button', name='Continue', exact=True).click()
        page.wait_for_load_state('networkidle')
        page.wait_for_timeout(500)
    page.wait_for_selector('[data-round-progress]')


def answer(page, q, correct=True):
    """Answer the question on screen. Multiple choice by option text; fill-in by typing."""
    if q['type'] == 'fill_word':
        if page.get_by_role('button', name='Type instead').count():
            page.get_by_role('button', name='Type instead').click()
        page.locator('[data-fill-input]').fill(q['correctAnswer'] if correct else '错')
    else:
        options = q['options'] if isinstance(q['options'], list) else json.loads(q['options'] or '[]')
        choice = q['correctAnswer'] if correct else next(o for o in options if o != q['correctAnswer'])
        page.get_by_role('button', name=re.compile(r'^[A-D]\.\s*' + re.escape(choice) + r'(\s*✓)?$')).first.click()
    page.get_by_role('button', name='Check', exact=True).click()
    # Continue ignores clicks for the first half second (a double click on Check must not skip the feedback)
    page.wait_for_selector('[data-feedback-continue]:not([aria-disabled="true"])')


def session_row(sid):
    con = sqlite3.connect(DB)
    row = con.execute('select module_type, end_time, duration_seconds from learning_session where session_id = ?',
                      (sid,)).fetchone()
    events = con.execute('select count(*) from learning_event where session_id = ?', (sid,)).fetchone()[0]
    con.close()
    return row, events


def session_end_state(sid):
    con = sqlite3.connect(DB)
    row = con.execute('select end_time, completed from learning_session where session_id = ?', (sid,)).fetchone()
    con.close()
    return row


def watch_ends(page):
    """The session/end requests the page sends. A request sent while the page is being unloaded can get lost when the
    test intercepts requests (never without interception), so what the page sent is checked instead of the database."""
    sent = []
    page.on('request', lambda r: sent.append(r.post_data_json or {})
            if r.url.endswith('/api/learning/session/end') and r.method == 'POST' else None)
    return sent


def ended_as(sent, sid):
    """'completed' of the session/end requests sent for this session, e.g. [False]."""
    return sorted({body.get('completed') for body in sent if body.get('sessionId') == sid})


def session_events(sid):
    con = sqlite3.connect(DB)
    rows = con.execute('select event_type, page_url from learning_event where session_id = ? order by id', (sid,)).fetchall()
    count = con.execute('select count(*) from learning_session where session_id = ?', (sid,)).fetchone()[0]
    con.close()
    return rows, count


def hold_first_start(page, module):
    """Hold (do not answer) the first session/start of the given module; count start requests per sessionId."""
    state = {'sid': None, 'route': None, 'starts': {}}

    def route_start(route, request):
        body = request.post_data_json or {}
        sid = body.get('sessionId')
        state['starts'][sid] = state['starts'].get(sid, 0) + 1
        if body.get('moduleType') == module and state['sid'] is None:
            state['sid'] = sid
            state['route'] = route
            return
        route.continue_()
    page.route('**/api/learning/session/start', route_start)
    return state


def abort_first_start(page, module):
    """Abort the first session/start of the given module; returns a dict that records its sessionId."""
    state = {'sid': None}

    def route_start(route, request):
        body = request.post_data_json or {}
        if body.get('moduleType') == module and state['sid'] is None:
            state['sid'] = body.get('sessionId')
            route.abort()
            return
        route.continue_()
    page.route('**/api/learning/session/start', route_start)
    return state


def hold_page_code(page, *pages):
    """Hold the code of these pages (as if the network were stuck) until a full page load of one of them starts.
    A client-side navigation to them waits, and after Next's 3.8 s limit it falls back to a full page load."""
    state = {'held': [], 'on': True, 'names': set(), 'loads': []}
    pattern = re.compile(r'/_next/static/chunks/pages/(' + '|'.join(map(re.escape, pages)) + r')-[^/]*\.js')

    def route_code(route, request):
        if state['on']:
            state['held'].append(route)
            state['names'].add(pattern.search(request.url).group(1))
            return
        route.continue_()

    def on_request(request):
        if request.is_navigation_request() and request.frame == page.main_frame \
                and request.url.split('?')[0].rstrip('/').rsplit('/', 1)[-1] in pages:
            state['loads'].append(request.url)
        if state['on'] and request.is_navigation_request() and request.frame == page.main_frame \
                and request.url.split('?')[0].rstrip('/').rsplit('/', 1)[-1] in pages:
            state['on'] = False
            for route in state['held']:
                try:
                    route.continue_()
                except Exception:
                    pass
    page.route(pattern, route_code)
    page.on('request', on_request)
    return state


def stall_pages(page, *pages):
    """The code of these pages never loads, and neither does a full page load of them: Next's client-side navigation
    times out and falls back to a full page load, which stays pending. state['loads'] lists the full page loads started;
    call release(state) before closing the context."""
    state = {'loads': [], 'held': [], 'open': False}
    code = re.compile(r'/_next/static/chunks/pages/(' + '|'.join(map(re.escape, pages)) + r')-[^/]*\.js')

    def route_code(route, request):
        if state['open']:
            route.continue_()
            return
        state['held'].append(route)
    page.route(code, route_code)

    def route_doc(route, request):
        if not state['open'] and request.is_navigation_request() and request.frame == page.main_frame:
            state['loads'].append(request.url)
            state['held'].append(route)
            return
        route.continue_()
    page.route(re.compile(re.escape(BASE) + r'/(' + '|'.join(map(re.escape, pages)) + r')(\?.*)?$'), route_doc)
    return state


def let_through(state):
    """The held page loads arrive after all (if the browser still wants them); nothing is held from now on."""
    state['open'] = True
    for route in state['held']:
        try:
            route.continue_()
        except Exception:
            pass


def release(state):
    for route in state['held']:
        try:
            route.abort()
        except Exception:
            pass


def page_free(page, timeout=3000):
    """Whether the page answers within the timeout: while a full page load is pending, Playwright waits for it."""
    try:
        page.wait_for_function('() => true', timeout=timeout)
        return True
    except Exception:
        return False


def stop_loading(page):
    """What the browser's Stop button does (page.evaluate would wait for the pending page load)."""
    page.context.new_cdp_session(page).send('Page.stopLoading')


def open_self_check(page):
    """Open self-check as a new page load (the code of some pages may be held, so no networkidle)."""
    page.goto(BASE + '/word-learning-entrance', wait_until='load')
    page.wait_for_timeout(2500)
    if page.get_by_role('button', name='Learn a new word').count():
        page.get_by_role('button', name='Learn a new word').click()
        page.wait_for_timeout(2000)


def capture_questions(page):
    box = []

    def on_response(resp):
        if re.search(r'/api/learning/word/\d+/exercises', resp.url) and resp.ok:
            try:
                box[:] = resp.json()['data']['questions']
            except Exception:
                pass
    page.on('response', on_response)
    return box


with sync_playwright() as p:
    browser = p.chromium.launch(channel='chrome')

    if not ONLY or 'T1' in ONLY:
        guest = new_guest()
        page = context(browser, guest).new_page()
        start_new_word(page)
        # 新访客的第一个推荐目前是单字词（得）：推荐变了这一项会失败，提醒改用别的办法造单字词
        check('T1 first recommendation is a single-character word (precondition)', '/word-learning' in page.url, page.url)
        if '/word-learning' in page.url:
            page.wait_for_selector('text=Meaning')
            page.wait_for_timeout(800)
            left1 = page.locator('button').first.inner_text().strip()
            check('T1 single-character word page: top-left says Home', left1 == 'Home', left1)
            page.keyboard.press('ArrowLeft')
            page.wait_for_timeout(1200)
            check('T1 single-character word page: ArrowLeft does nothing', page.url.endswith('/word-learning'), page.url)
        page.context.close()
        guest = new_guest()
        page = context(browser, guest).new_page()
        print('T1 multi-character word:', prepare_multichar(guest))
        start_new_word(page)
        page.wait_for_selector('text=Characters')
        page.wait_for_timeout(800)
        on_char = '/character-learning' in page.url
        left = page.locator('button').first.inner_text().strip()
        check('T1 lands on the character page', on_char, page.url)
        check('T1 top-left button says Home', left == 'Home', left)
        page.keyboard.press('ArrowLeft')
        page.wait_for_timeout(1200)
        check('T1 ArrowLeft stays on the character page', '/character-learning' in page.url, page.url)
        page.get_by_role('button', name='Back to home').click()
        page.wait_for_url(BASE + '/', timeout=10000)
        check('T1 Home goes to the home page', page.url == BASE + '/', page.url)
        page.context.close()

    if not ONLY or 'T2' in ONLY:
        guest = new_guest()
        ctx = context(browser, guest)
        print('T2 multi-character word:', prepare_multichar(guest))
        page = ctx.new_page()
        state = {'aborted': 0, 'sid': None, 'starts_ok': [], 'batch': [], 'end': []}

        def route_start(route, request):
            body = request.post_data_json or {}
            if body.get('moduleType') == 'character' and state['aborted'] == 0:
                state['aborted'] += 1
                state['sid'] = body.get('sessionId')
                route.abort()
                return
            route.continue_()
        page.route('**/api/learning/session/start', route_start)

        def on_response(resp):
            body = resp.request.post_data_json or {}
            if body.get('sessionId') != state['sid']:
                return
            if '/api/learning/session/start' in resp.url:
                state['starts_ok'].append(resp.status)
            if '/api/learning/events/batch' in resp.url:
                state['batch'].append(resp.status)
            if '/api/learning/session/end' in resp.url:
                state['end'].append(resp.status)
        page.on('response', on_response)
        start_new_word(page)
        page.wait_for_timeout(36000)
        check('T2 first character session/start was aborted', state['aborted'] == 1)
        check('T2 character session rebuilt within 30 s', 200 in state['starts_ok'], str(state['starts_ok']))
        check('T2 events batch accepted', 200 in state['batch'] and 404 not in state['batch'], str(state['batch']))
        page.get_by_role('button', name='Continue', exact=True).click()
        page.wait_for_timeout(3000)
        check('T2 session end accepted after leaving', 200 in state['end'] and 404 not in state['end'], str(state['end']))
        ctx.close()

    if not ONLY or 'T2b' in ONLY:
        guest = new_guest()
        ctx = context(browser, guest)
        print('T2b multi-character word:', prepare_multichar(guest))
        page = ctx.new_page()
        aborted = abort_first_start(page, 'character')
        start_new_word(page)
        page.wait_for_selector('text=Characters')
        page.wait_for_timeout(4000)
        page.get_by_role('button', name='Continue', exact=True).click()
        page.wait_for_url(re.compile(r'/word-learning$'))
        page.wait_for_timeout(4000)
        row, events = session_row(aborted['sid']) if aborted['sid'] else (None, None)
        evs, _ = session_events(aborted['sid']) if aborted['sid'] else ([], 0)
        types = {t: u for t, u in evs}
        check('T2b character session/start was aborted', aborted['sid'] is not None)
        check('T2b character session rebuilt and ended after a short stay',
              row is not None and row[0] == 'character' and row[1] is not None, f'row={row}')
        check('T2b its events were saved (page_enter, session_start, session_end)',
              {'page_enter', 'session_start', 'session_end'} <= set(types), f'events={[t for t, _ in evs]}')
        check('T2b session_start and session_end keep the character page URL',
              types.get('session_start') == '/character-learning' and types.get('session_end') == '/character-learning',
              f'start={types.get("session_start")} end={types.get("session_end")}')
        ctx.close()

    if not ONLY or 'T2c' in ONLY:
        guest = new_guest()
        ctx = context(browser, guest)
        print('T2c multi-character word:', prepare_multichar(guest))
        page = ctx.new_page()
        aborted = abort_first_start(page, 'entrance')
        page.goto(BASE + '/word-learning-entrance', wait_until='networkidle')
        if page.get_by_role('button', name='Learn a new word').count():
            page.get_by_role('button', name='Learn a new word').click()
        page.get_by_text('I have never seen this word.').click()
        page.get_by_role('button', name='Continue').click()
        page.wait_for_url(re.compile(r'/character-learning$'))
        page.wait_for_timeout(3000)
        row, _ = session_row(aborted['sid']) if aborted['sid'] else (None, None)
        check('T2c self-check session/start was aborted', aborted['sid'] is not None)
        check('T2c rebuilt self-check session is still entrance and ended',
              row is not None and row[0] == 'entrance' and row[1] is not None, f'row={row}')
        ctx.close()

    for variant in ('T2d', 'T2e'):
        if ONLY and variant not in ONLY:
            continue
        guest = new_guest()
        ctx = context(browser, guest)
        print(variant, 'multi-character word:', prepare_multichar(guest))
        page = ctx.new_page()
        held = hold_first_start(page, 'character')
        start_new_word(page)
        page.wait_for_selector('text=Characters')
        page.wait_for_timeout(3000)
        page.get_by_role('button', name='Continue', exact=True).click()
        page.wait_for_url(re.compile(r'/word-learning$'))
        page.wait_for_timeout(1500)
        route = held['route']
        reached = None
        if route is not None:
            if variant == 'T2e':
                resp = route.fetch()  # reaches the server: the session is created there
                reached = resp.status == 200 and (resp.json() or {}).get('success') is True \
                    and session_row(held['sid'])[0] is not None
            route.abort()      # but the page sees a failure
        page.wait_for_timeout(5000)
        sid = held['sid']
        row, events = session_row(sid) if sid else (None, None)
        evs, count = session_events(sid) if sid else ([], 0)
        check(f'{variant} first character session/start was held until after leaving', route is not None)
        if variant == 'T2e':
            check('T2e the held first request really created the session on the server', reached is True, f'{reached}')
        check(f'{variant} the session exists once and was ended',
              count == 1 and row is not None and row[0] == 'character' and row[1] is not None, f'row={row} count={count}')
        types = [t for t, _ in evs]
        urls = {t: u for t, u in evs}
        check(f'{variant} session/start sent exactly twice (first + one rebuild)', held['starts'].get(sid) == 2,
              f'starts={held["starts"].get(sid)}')
        check(f'{variant} its events were saved once each, on the character page',
              all(types.count(t) == 1 for t in ('page_enter', 'session_start', 'session_end'))
              and urls.get('session_start') == '/character-learning' and urls.get('session_end') == '/character-learning',
              f'events={types}')
        ctx.close()

    if not ONLY or 'T3' in ONLY:
        guest = new_guest()
        page = context(browser, guest).new_page()
        questions = capture_questions(page)
        start_new_word(page)
        go_to_exercise(page)
        page.wait_for_timeout(800)
        base = list(questions)
        for i, q in enumerate(base):
            answer(page, q, correct=(i < len(base) - 1))
            if i < len(base) - 1:
                page.locator('[data-feedback-continue]').click()
                page.wait_for_timeout(600)
        page.evaluate("() => { const b = document.querySelector('[data-feedback-continue]'); b.click(); b.click(); }")
        page.wait_for_timeout(2500)
        print('T3 base', [(q['type'], q['id']) for q in base], 'text:', page.locator('body').inner_text()[:300].replace('\n', ' | '))
        repeat = page.get_by_text(re.compile(r'Once more')).count()
        check('T3 double Continue shows the repeat question', '/exercise' in page.url and repeat > 0,
              f'url={page.url} repeat_label={repeat}')
        page.context.close()

    if not ONLY or 'T3b' in ONLY:
        guest = new_guest()
        page = context(browser, guest).new_page()
        questions = capture_questions(page)
        start_new_word(page)
        go_to_exercise(page)
        page.wait_for_timeout(800)
        base = list(questions)
        # further clicks in the next microtask, task and frame: at least one more has to land (the Continue button still
        # there); when rendering is so fast that none does, try again on the next question. Every try must advance one question
        tries = []
        for q in base[:2]:
            answer(page, q, correct=True)
            before = page.locator('[aria-label^="Question "]').get_attribute('aria-label')
            clicks = page.evaluate("""async () => {
                const frame = () => new Promise(r => requestAnimationFrame(() => r()));
                const tick = () => new Promise(r => setTimeout(r, 0));
                let n = 0;
                const click = () => { const b = document.querySelector('[data-feedback-continue]'); if (b) { b.click(); n += 1; } };
                click(); await Promise.resolve(); click(); await tick(); click(); await frame(); click(); await tick(); click();
                await frame(); click();
                return n;
            }""")
            page.wait_for_timeout(1500)
            after = page.locator('[aria-label^="Question "]').get_attribute('aria-label')
            tries.append((int(before.split()[1]), int(after.split()[1]), clicks))
            if clicks >= 2:
                break
        check('T3b Continue clicked again right after (microtask, task, frame) advances one question',
              all(a == b + 1 for b, a, _ in tries) and tries[-1][2] >= 2, f'tries(before, after, clicks_landed)={tries}')
        page.context.close()

    if not ONLY or 'T3c' in ONLY:
        guest = new_guest()
        page = context(browser, guest).new_page()
        questions = capture_questions(page)
        start_new_word(page)
        go_to_exercise(page)
        page.wait_for_timeout(800)
        base = list(questions)
        for i, q in enumerate(base):
            answer(page, q, correct=(i < len(base) - 1))
            if i < len(base) - 1:
                page.locator('[data-feedback-continue]').click()
                page.wait_for_timeout(600)
        has_copy = page.locator('[data-copy-again]').count() > 0
        clicks = page.evaluate("""async () => {
            const frame = () => new Promise(r => requestAnimationFrame(() => r()));
            const tick = () => new Promise(r => setTimeout(r, 0));
            let n = 0;
            const copy = () => { const b = document.querySelector('[data-copy-again]'); if (b) { b.click(); n += 1; } };
            document.querySelector('[data-feedback-continue]').click();
            copy(); await Promise.resolve(); copy(); await tick(); copy(); await frame(); copy(); await tick(); copy();
            return n;
        }""")
        page.wait_for_timeout(1500)
        repeat = page.get_by_text(re.compile(r'Once more')).count() > 0
        shows_answer = page.get_by_text(re.compile(r'(Copy|Type) this character:')).count() > 0
        check('T3c last base question is fill-in with "again" button', has_copy and base[-1]['type'] == 'fill_word',
              base[-1]['type'])
        check('T3c "again" clicked during Continue does not reveal the answer in the repeat',
              repeat and not shows_answer and clicks >= 1, f'repeat={repeat} shows_answer={shows_answer} clicks={clicks}')
        page.context.close()

    if not ONLY or 'T4' in ONLY:
        guest = new_guest()
        ctx = context(browser, guest)
        page = ctx.new_page()
        questions = capture_questions(page)
        start_new_word(page)
        go_to_exercise(page)
        page.wait_for_timeout(800)
        base = list(questions)
        mode = {'fail': True, 'requests': 0}

        def route_record(route, request):
            mode['requests'] += 1
            if mode['fail']:
                route.abort()
            else:
                route.continue_()
        page.route('**/api/learning/exercise/record', route_record)
        started = time.time()
        for i, q in enumerate(base):
            answer(page, q, correct=True)
            page.wait_for_timeout(300)
            if i < len(base) - 1:
                page.locator('[data-feedback-continue]').click()
                page.wait_for_timeout(300)
        elapsed = time.time() - started
        requests_while_failing = mode['requests']
        check('T4 answers within 15 s of a failure are not retried one by one',
              elapsed < 14 and requests_while_failing == 1, f'requests={requests_while_failing} elapsed={elapsed:.1f}s')
        mode['fail'] = False
        page.locator('[data-feedback-continue]').click()
        page.wait_for_timeout(6000)
        con = sqlite3.connect(DB)
        rows = con.execute(
            "select er.question_id from exercise_record er join learning_session ls on ls.session_id = er.session_id "
            "where ls.user_id = ? order by er.id", (guest,)).fetchall()
        con.close()
        check('T4 final Continue saves every answer in order', [r[0] for r in rows] == [q['id'] for q in base],
              f'saved={[r[0] for r in rows]} left_page={"/exercise" not in page.url}')
        ctx.close()

    if not ONLY or 'T4c' in ONLY:
        guest = new_guest()
        ctx = context(browser, guest, service_workers='block')
        page = ctx.new_page()
        questions = capture_questions(page)
        # the word has an easily confused pair: finishing goes on to that page (without one, the summary shows instead)
        page.route('**/api/confusable/for-word/*', lambda r: r.fulfill(
            status=200, content_type='application/json', body='{"success": true, "pair_id": 1, "attempted": false}'))
        stalled = stall_pages(page, 'confusable-words')
        loads = stalled['loads']
        records = []
        page.on('request', lambda r: records.append(r.url) if '/api/learning/exercise/record' in r.url else None)
        starts = {}
        page.on('request', lambda r: starts.setdefault((r.post_data_json or {}).get('moduleType'),
                                                       (r.post_data_json or {}).get('sessionId'))
                if r.url.endswith('/api/learning/session/start') and r.method == 'POST' else None)
        start_new_word(page)
        go_to_exercise(page)
        page.wait_for_timeout(800)
        base = list(questions)
        fill = [q for q in base if q['type'] == 'fill_word']
        check('T4c the practice has a fill-in question (precondition)', bool(fill), str([q['type'] for q in base]))
        if fill:
            # every base question right except the fill-in one; the repeat round is that one, answered wrong again
            for q in base:
                answer(page, q, correct=q is not fill[0])
                page.locator('[data-feedback-continue]').click()
                page.wait_for_timeout(700)
            answer(page, fill[0], correct=False)
            page.locator('[data-feedback-continue]').click()   # finishes the round; the page after it never loads
            for _ in range(40):
                if loads:
                    break
                page.wait_for_timeout(500)
            stop_loading(page)
            page.wait_for_timeout(2000)
            saved = len(records)
            again = page.locator('[data-copy-again]')
            stayed = '/exercise' in page.url and again.count() > 0
            row, _ = session_row(starts['exercise']) if starts.get('exercise') else (None, None)
            go_on = page.locator('[data-feedback-continue]')
            check('T4c the round finished (session ended), the next page never loaded and the learner stopped it (precondition)',
                  bool(loads) and stayed and row is not None and row[1] is not None,
                  f'loads={loads} url={page.url} session={row}')
            check('T4c Continue still works there (to try leaving again)', go_on.count() > 0 and go_on.first.is_enabled())
            if stayed:
                check('T4c "Type it again" is off once the round is finished', again.first.is_disabled())
                again.first.click(force=True)
                page.wait_for_timeout(800)
                reopened = page.get_by_role('button', name='Check', exact=True).count() > 0
                check('T4c clicking it anyway does not reopen the answer or save anything',
                      not reopened and len(records) == saved, f'reopened={reopened} records={saved}->{len(records)}')
        release(stalled)
        ctx.close()

    if not ONLY or 'T5' in ONLY:
        guest = new_guest()
        # one word answered 3 days ago (late upload), so it is due for review today
        now = datetime.now(timezone.utc)
        iso = lambda d: d.strftime('%Y-%m-%dT%H:%M:%S.000Z')
        api('PUT', f'/api/users/{guest}/hsk-level', guest, {'level': 4})
        sid = str(uuid.uuid4())
        past = now - timedelta(days=3)
        api('POST', '/api/learning/session/start', guest, {'sessionId': sid, 'userId': guest, 'wordId': 1,
            'sessionType': 'exercise', 'moduleType': 'exercise', 'initialLevel': 'A', 'startTime': iso(past)})
        qs = api('GET', '/api/learning/word/1/exercises', guest)['data']['questions']
        for k, q in enumerate(qs):
            t = past + timedelta(seconds=20 * k)
            api('POST', '/api/learning/exercise/record', guest, {'sessionId': sid, 'attemptId': str(uuid.uuid4()),
                'questionId': q['id'], 'questionType': q['type'], 'userAnswer': q['correctAnswer'],
                'correctAnswer': q['correctAnswer'], 'isCorrect': True, 'startTime': iso(t),
                'endTime': iso(t + timedelta(seconds=10)), 'sentAt': iso(datetime.now(timezone.utc))})
        api('POST', '/api/learning/session/end', guest, {'sessionId': sid, 'endTime': iso(past + timedelta(minutes=3)),
            'durationSeconds': 180})
        due = [d['word_id'] for d in api('GET', f'/api/review/user/{guest}/due', guest)['data']]
        ctx = context(browser, guest)
        page = ctx.new_page()
        page.clock.install()
        questions = capture_questions(page)
        page.goto(BASE + '/today-review', wait_until='networkidle')
        page.get_by_role('button', name='Review').first.click()
        page.wait_for_load_state('networkidle')
        page.wait_for_timeout(1500)
        print('T5 after Review:', page.url, [b.strip() for b in page.locator('button').all_inner_texts()][:12])
        go_to_exercise(page)
        page.wait_for_timeout(800)
        qlist = list(questions)
        for i, q in enumerate(qlist):
            answer(page, q, correct=True)
            if i < len(qlist) - 1:
                page.locator('[data-feedback-continue]').click()
                page.wait_for_timeout(500)
        # the learner leaves the last feedback open past midnight
        tomorrow = datetime.now().astimezone() + timedelta(days=1)
        page.clock.set_system_time(tomorrow)
        page.locator('[data-feedback-continue]').click()
        page.wait_for_timeout(5000)
        stored = page.evaluate(f"() => localStorage.getItem('learningSession:{guest}')")
        session = json.loads(stored or '{}')
        reviewed = session.get('reviewedWordIds') or []
        check('T5 word 1 was due before the review', 1 in due, str(due))
        check('T5 finishing after midnight does not mark it reviewed today', 1 not in reviewed,
              f'reviewed={reviewed} reviewDate={session.get("reviewDate")} url={page.url}')
        check('T5 finishing shows the summary', page.locator('[data-summary]').count() == 1, page.url)
        ctx.close()

    if not ONLY or 'T5b' in ONLY:
        guest = new_guest()
        now = datetime.now(timezone.utc)
        iso = lambda d: d.strftime('%Y-%m-%dT%H:%M:%S.000Z')
        api('PUT', f'/api/users/{guest}/hsk-level', guest, {'level': 4})
        sid = str(uuid.uuid4())
        past = now - timedelta(days=3)
        api('POST', '/api/learning/session/start', guest, {'sessionId': sid, 'userId': guest, 'wordId': 1,
            'sessionType': 'exercise', 'moduleType': 'exercise', 'initialLevel': 'A', 'startTime': iso(past)})
        qs = api('GET', '/api/learning/word/1/exercises', guest)['data']['questions']
        for k, q in enumerate(qs):
            t = past + timedelta(seconds=20 * k)
            api('POST', '/api/learning/exercise/record', guest, {'sessionId': sid, 'attemptId': str(uuid.uuid4()),
                'questionId': q['id'], 'questionType': q['type'], 'userAnswer': q['correctAnswer'],
                'correctAnswer': q['correctAnswer'], 'isCorrect': True, 'startTime': iso(t),
                'endTime': iso(t + timedelta(seconds=10)), 'sentAt': iso(datetime.now(timezone.utc))})
        api('POST', '/api/learning/session/end', guest, {'sessionId': sid, 'endTime': iso(past + timedelta(minutes=3)),
            'durationSeconds': 180})
        ctx = context(browser, guest)
        page = ctx.new_page()
        page.clock.install()
        questions = capture_questions(page)
        page.goto(BASE + '/today-review', wait_until='networkidle')
        page.get_by_role('button', name='Review').first.click()
        page.wait_for_load_state('networkidle')
        page.wait_for_timeout(1500)
        go_to_exercise(page)
        page.wait_for_timeout(800)
        qlist = list(questions)
        last = qlist[-1]
        for i, q in enumerate(qlist):
            answer(page, q, correct=(i < len(qlist) - 1))
            page.locator('[data-feedback-continue]').click()
            page.wait_for_timeout(600)
        repeat_shown = page.get_by_text(re.compile(r'Once more')).count() > 0
        # the repeat round is answered after midnight
        tomorrow = datetime.now().astimezone() + timedelta(days=1)
        page.clock.set_system_time(tomorrow)
        answer(page, last, correct=True)
        page.locator('[data-feedback-continue]').click()
        page.wait_for_timeout(6000)
        session = json.loads(page.evaluate(f"() => localStorage.getItem('learningSession:{guest}')") or '{}')
        reviewed = session.get('reviewedWordIds') or []
        check('T5b repeat round shown (last base answer wrong)', repeat_shown, f'last={last["type"]}')
        check('T5b repeat answered after midnight does not mark it reviewed today', 1 not in reviewed,
              f'reviewed={reviewed} reviewDate={session.get("reviewDate")} url={page.url}')
        check('T5b finishing shows the summary', page.locator('[data-summary]').count() == 1, page.url)
        ctx.close()

    if not ONLY or 'T7' in ONLY:
        guest = new_guest()
        ctx = context(browser, guest)
        print('T7 multi-character word:', prepare_multichar(guest))
        page = ctx.new_page()
        page.goto(BASE + '/', wait_until='networkidle')
        start_new_word(page)
        page.wait_for_selector('text=Characters')
        page.go_back()
        page.wait_for_timeout(2000)
        check('T7 browser Back from the character page goes to the home page, not self-check',
              page.url == BASE + '/', page.url)
        ctx.close()

    if not ONLY or 'T7a' in ONLY:
        guest = new_guest()
        # no service worker: it would answer the held page code from its cache, past the test's interception
        ctx = context(browser, guest, service_workers='block')
        print('T7a multi-character word:', prepare_multichar(guest))
        page = ctx.new_page()
        held = hold_page_code(page, 'learning-dashboard', 'exercise')
        starts = {}
        page.on('request', lambda r: starts.setdefault((r.post_data_json or {}).get('moduleType'),
                                                       (r.post_data_json or {}).get('sessionId'))
                if r.url.endswith('/api/learning/session/start') and r.method == 'POST' else None)
        end = {'route': None}

        def route_end(route, request):
            if end['route'] is None:
                end['route'] = route
                return
            route.continue_()
        page.route('**/api/learning/session/end', route_end)
        open_self_check(page)
        page.get_by_text('I have never seen this word.').click()
        page.get_by_role('button', name='Continue').click()
        for _ in range(50):
            if end['route'] is not None:
                break
            page.wait_for_timeout(100)
        # ending the self-check session is slow; meanwhile the learner taps Dashboard, whose code does not load
        page.get_by_role('button', name='Dashboard').click()
        page.wait_for_timeout(300)
        if end['route'] is not None:
            end['route'].continue_()
        unlocked = True
        try:
            # the first submission is over (no longer busy), the page is still there, on its way to the dashboard
            # (the label stays in the page while the button is busy, so wait for the busy mark to go)
            page.wait_for_selector('button:has-text("Continue"):not([aria-busy="true"])', timeout=2500)
        except Exception:
            unlocked = False
        go_on = page.get_by_role('button', name='Continue')
        check('T7a the page is still there, on its way out; Continue is off (precondition)',
              unlocked and go_on.count() > 0 and go_on.first.is_disabled(),
              f'end held={end["route"] is not None} code held={len(held["held"])} url={page.url}')
        resubmitted = False
        if unlocked:
            page.get_by_text('I can use it in a sentence.').click(force=True)
            go_on.first.click(force=True)
            page.wait_for_timeout(300)
            resubmitted = page.locator('button[aria-busy="true"]').count() > 0
        # the dashboard's code does not load: Next falls back to a full page load (pagehide sends what is queued)
        for _ in range(40):
            page.wait_for_timeout(500)
            if page.url.endswith('/learning-dashboard'):
                break
        page.wait_for_timeout(3000)
        check('T7a the first session end and the dashboard\'s code were held, then a full page load to the dashboard (precondition)',
              end['route'] is not None and 'learning-dashboard' in held['names']
              and any(u.split('?')[0].endswith('/learning-dashboard') for u in held['loads'])
              and page.url.endswith('/learning-dashboard'),
              f'held={sorted(held["names"])} loads={held["loads"]} url={page.url}')
        check('T7a Continue on the way out does not submit again', unlocked and not resubmitted)
        sid = starts.get('entrance')
        evs, _ = session_events(sid) if sid else ([], 0)
        types = [t for t, _ in evs]
        check('T7a the self-check session recorded its completion once', types.count('vks_test_complete') == 1,
              f'sid={sid} vks={types.count("vks_test_complete")} url={page.url}')
        ctx.close()

    if not ONLY or 'T7b' in ONLY:
        guest = new_guest()
        ctx = context(browser, guest)
        print('T7b multi-character word:', prepare_multichar(guest))
        page = ctx.new_page()
        end_b = {'route': None}

        def route_end_b(route, request):
            if end_b['route'] is None:
                end_b['route'] = route
                return
            route.continue_()
        page.route('**/api/learning/session/end', route_end_b)
        page.goto(BASE + '/', wait_until='networkidle')
        open_self_check(page)
        page.get_by_text('I have never seen this word.').click()
        page.get_by_role('button', name='Continue').click()
        for _ in range(50):
            if end_b['route'] is not None:
                break
            page.wait_for_timeout(100)
        # self-check is submitted and still ending; the learner goes to the dashboard (it loads normally)
        page.get_by_role('button', name='Dashboard').click()
        page.wait_for_url(re.compile(r'/learning-dashboard$'))
        if end_b['route'] is not None:
            end_b['route'].continue_()
        page.wait_for_timeout(1500)
        page.go_back()
        page.wait_for_timeout(2500)
        check('T7b submitted self-check, then Dashboard: Back goes to the home page, not self-check',
              end_b['route'] is not None and page.url == BASE + '/', page.url)
        ctx.close()

    if not ONLY or 'T8a' in ONLY:
        guest = new_guest()
        ctx = context(browser, guest, service_workers='block')
        print('T8a multi-character word:', prepare_multichar(guest))
        page = ctx.new_page()
        stalled = stall_pages(page, 'character-learning')
        loads = stalled['loads']
        page.goto(BASE + '/', wait_until='load')
        page.wait_for_timeout(1500)
        open_self_check(page)
        page.get_by_text('I have never seen this word.').click()
        page.get_by_role('button', name='Continue').click()
        for _ in range(40):
            if loads:
                break
            page.wait_for_timeout(500)
        # the full page load is slow and the learner stops it: the self-check page is still there
        stop_loading(page)
        page.wait_for_timeout(2000)
        locked = page.locator('button[aria-busy="true"]').count() > 0
        page.wait_for_timeout(15000)
        unlocked = page.locator('button:has-text("Continue"):not([disabled])').count() > 0
        check('T8a the full page load started and was stopped; self-check stayed (precondition)',
              bool(loads) and page.url.endswith('/word-learning-entrance') and locked,
              f'loads={loads} url={page.url} locked={locked}')
        check('T8a Continue unlocks again with a message', unlocked
              and page.get_by_text('Couldn’t open the next page').count() > 0)
        release(stalled)
        ctx.close()

    if not ONLY or 'T7c' in ONLY:
        guest = new_guest()
        ctx = context(browser, guest)
        due_words = make_due(guest)
        print('T7c multi-character word:', prepare_multichar(guest), 'due:', due_words)
        page = ctx.new_page()
        due_held = {'route': None}
        end_c = {'route': None}

        def route_due(route, request):
            if due_held['route'] is None:
                due_held['route'] = route
                return
            route.continue_()

        def route_end_c(route, request):
            if end_c['route'] is None:
                end_c['route'] = route
                return
            route.continue_()
        page.goto(BASE + '/', wait_until='networkidle')
        # from here on (the home page has its own due list): the self-check page's due list is slow
        page.route('**/api/review/user/*/due*', route_due)
        page.route('**/api/learning/session/end', route_end_c)
        page.goto(BASE + '/word-learning-entrance', wait_until='load')
        page.wait_for_timeout(2500)
        page.get_by_text('I have never seen this word.').click()
        page.get_by_role('button', name='Continue').click()
        for _ in range(50):
            if end_c['route'] is not None:
                break
            page.wait_for_timeout(100)
        # the due list arrives now, after self-check was submitted
        if due_held['route'] is not None:
            due_held['route'].continue_()
        page.wait_for_timeout(1500)
        card = page.locator('[data-review-first]').count()
        check('T7c the due list came late (precondition)', bool(due_words) and due_held['route'] is not None
              and end_c['route'] is not None, f'due={due_words}')
        check('T7c submitted self-check is not replaced by "review first"', card == 0
              and page.locator('button[aria-busy="true"]').count() > 0, f'card={card}')
        if end_c['route'] is not None:
            end_c['route'].continue_()
        try:
            page.wait_for_url(re.compile(r'/character-learning$'), timeout=15000)
        except Exception:
            pass
        page.wait_for_timeout(1000)
        page.go_back()
        page.wait_for_timeout(2500)
        check('T7c then on to the character page; Back skips self-check', page.url == BASE + '/', page.url)
        ctx.close()

    if not ONLY or 'T7d' in ONLY:
        guest = new_guest()
        ctx = context(browser, guest, service_workers='block')
        print('T7d multi-character word:', prepare_multichar(guest))
        page = ctx.new_page()
        ends = watch_ends(page)
        held = hold_page_code(page, 'learning-dashboard')
        starts = {}
        page.on('request', lambda r: starts.setdefault((r.post_data_json or {}).get('moduleType'),
                                                       (r.post_data_json or {}).get('sessionId'))
                if r.url.endswith('/api/learning/session/start') and r.method == 'POST' else None)
        open_self_check(page)
        page.get_by_text('I have never seen this word.').click()
        # the learner heads to the dashboard (its code is slow), taps it once more, then changes their mind and taps Continue
        page.get_by_role('button', name='Dashboard').click()
        page.wait_for_timeout(300)
        page.get_by_role('button', name='Dashboard').click()
        page.wait_for_timeout(500)
        go_on = page.get_by_role('button', name='Continue')
        off = go_on.count() > 0 and go_on.first.is_disabled()
        go_on.first.click(force=True)
        page.wait_for_timeout(500)
        submitting = page.locator('button[aria-busy="true"]').count() > 0
        for _ in range(40):
            page.wait_for_timeout(500)
            if page.url.endswith('/learning-dashboard'):
                break
        page.wait_for_timeout(3000)
        sid = starts.get('entrance')
        evs, _ = session_events(sid) if sid else ([], 0)
        types = [t for t, _ in evs]
        check('T7d the dashboard opened after all (precondition)', page.url.endswith('/learning-dashboard')
              and 'learning-dashboard' in held['names'], f'url={page.url} held={sorted(held["names"])}')
        check('T7d Continue on the way out is off and does not submit self-check (ended as not completed)',
              off and not submitting and types.count('vks_test_complete') == 0 and ended_as(ends, sid) == [False],
              f'off={off} submitting={submitting} ended={ended_as(ends, sid)} events={types}')
        ctx.close()

    for variant in ('T7e', 'T7f'):
        if ONLY and variant not in ONLY:
            continue
        guest = new_guest()
        ctx = context(browser, guest, service_workers='block')
        print(variant, 'multi-character word:', prepare_multichar(guest))
        page = ctx.new_page()
        ends = watch_ends(page)
        held = hold_page_code(page, 'learning-dashboard')
        starts = {}
        page.on('request', lambda r: starts.setdefault((r.post_data_json or {}).get('moduleType'),
                                                       (r.post_data_json or {}).get('sessionId'))
                if r.url.endswith('/api/learning/session/start') and r.method == 'POST' else None)
        open_self_check(page)
        page.get_by_text('I have never seen this word.').click()
        # not the page's own buttons: something else takes the learner away (like browser Back, a link, or the learning
        # position from another device); the next page's code is slow
        page.evaluate("() => { window.next.router.push('/learning-dashboard'); }")
        page.wait_for_timeout(500)
        go_on = page.get_by_role('button', name='Continue')
        if variant == 'T7e':
            off = go_on.count() > 0 and go_on.first.is_disabled()
            go_on.first.click(force=True)
            page.wait_for_timeout(500)
            submitting = page.locator('button[aria-busy="true"]').count() > 0
            for _ in range(40):
                page.wait_for_timeout(500)
                if page.url.endswith('/learning-dashboard'):
                    break
            page.wait_for_timeout(3000)
            sid = starts.get('entrance')
            evs, _ = session_events(sid) if sid else ([], 0)
            types = [t for t, _ in evs]
            check('T7e the dashboard opened after all (precondition)', page.url.endswith('/learning-dashboard')
                  and 'learning-dashboard' in held['names'], f'url={page.url} held={sorted(held["names"])}')
            check('T7e Continue on the way out is off and does not submit self-check (ended as not completed)',
                  off and not submitting and types.count('vks_test_complete') == 0 and ended_as(ends, sid) == [False],
                  f'off={off} submitting={submitting} ended={ended_as(ends, sid)} events={types}')
        else:
            off = go_on.count() > 0 and go_on.first.is_disabled()
            # that navigation is called off by another one that stays on this page (only the address changes)
            page.evaluate("() => { const r = window.next.router; r.replace(r.asPath, undefined, { shallow: true }); }")
            page.wait_for_timeout(1000)
            back_on = go_on.count() > 0 and not go_on.first.is_disabled()
            if back_on:
                go_on.first.click()
            for _ in range(30):
                page.wait_for_timeout(500)
                if '/character-learning' in page.url:
                    break
            page.wait_for_timeout(2500)
            sid = starts.get('entrance')
            evs, _ = session_events(sid) if sid else ([], 0)
            types = [t for t, _ in evs]
            check('T7f Continue was off while the other navigation was on its way (precondition)', off)
            check('T7f once it is called off, Continue works again and self-check is recorded once',
                  back_on and '/character-learning' in page.url and types.count('vks_test_complete') == 1,
                  f'back_on={back_on} url={page.url} vks={types.count("vks_test_complete")}')
        ctx.close()

    for variant in ('T7g', 'T7h'):
        if ONLY and variant not in ONLY:
            continue
        guest = new_guest()
        ctx = context(browser, guest, service_workers='block')
        print(variant, 'multi-character word:', prepare_multichar(guest))
        page = ctx.new_page()
        open_self_check(page)
        page.get_by_text('I have never seen this word.').click()
        go_on = page.get_by_role('button', name='Continue')
        on_before = go_on.count() > 0 and not go_on.first.is_disabled()
        if variant == 'T7g':
            # router.js: while a navigation is being rendered it can no longer be called off; a newer one starting then
            # does not cancel it, and its routeChangeComplete (same routeProps object as its start) comes afterwards
            page.evaluate("""() => {
                const e = window.next.router.events, older = { shallow: true }, newer = { shallow: false };
                e.emit('routeChangeStart', location.pathname + location.search, older);
                e.emit('routeChangeStart', '/learning-dashboard', newer);
                e.emit('routeChangeComplete', location.pathname + location.search, older);
            }""")
            page.wait_for_timeout(500)
            off = go_on.count() > 0 and go_on.first.is_disabled()
            check('T7g the older completion does not unlock Continue while the newer navigation is on its way',
                  on_before and off, f'on_before={on_before} off={off}')
        else:
            # router.js handleHardNavigation compares with its own route (router.asPath), not with the address bar
            page.evaluate("""() => {
                const e = window.next.router.events, props = { shallow: false };
                history.replaceState(history.state, '', '/learning-dashboard');
                e.emit('routeChangeStart', '/learning-dashboard', props);
                e.emit('routeChangeError', new Error('Failed to load script'), '/learning-dashboard', props);
            }""")
            page.wait_for_timeout(500)
            off = go_on.count() > 0 and go_on.first.is_disabled()
            check('T7h Continue is off while Next falls back to a full page load to where Back goes',
                  on_before and off, f'on_before={on_before} off={off}')
        ctx.close()

    if not ONLY or 'T7i' in ONLY:
        guest = new_guest()
        ctx = context(browser, guest, service_workers='block')
        print('T7i multi-character word:', prepare_multichar(guest))
        page = ctx.new_page()
        held = hold_page_code(page, 'learning-dashboard')
        starts = {}
        page.on('request', lambda r: starts.setdefault((r.post_data_json or {}).get('moduleType'),
                                                       (r.post_data_json or {}).get('sessionId'))
                if r.url.endswith('/api/learning/session/start') and r.method == 'POST' else None)
        open_self_check(page)
        page.get_by_text('I have never seen this word.').click()
        # an older navigation (staying on this page) starts; the learner taps Dashboard (its code is slow) before the
        # older one completes; its completion then comes, overtaken
        page.evaluate("""() => {
            window.__older = { shallow: true };
            window.next.router.events.emit('routeChangeStart', location.pathname + location.search, window.__older);
        }""")
        page.get_by_role('button', name='Dashboard').click()
        page.wait_for_timeout(500)
        page.evaluate("""() => {
            window.next.router.events.emit('routeChangeComplete', location.pathname + location.search, window.__older);
        }""")
        # a hash-only navigation calls Dashboard off (Next sends no routeChangeComplete for it)
        page.evaluate("() => { window.next.router.push(location.pathname + location.search + '#top'); }")
        # Dashboard's navigation settles once its code times out (3.8 s)
        page.wait_for_timeout(6000)
        go_on = page.get_by_role('button', name='Continue')
        back_on = go_on.count() > 0 and not go_on.first.is_disabled()
        if back_on:
            go_on.first.click()
        for _ in range(30):
            page.wait_for_timeout(500)
            if '/character-learning' in page.url:
                break
        page.wait_for_timeout(2500)
        sid = starts.get('entrance')
        evs, _ = session_events(sid) if sid else ([], 0)
        types = [t for t, _ in evs]
        check('T7i Dashboard was called off by the hash-only navigation (precondition)',
              'learning-dashboard' in held['names'] and not page.url.endswith('/learning-dashboard'),
              f'held={sorted(held["names"])} url={page.url}')
        check('T7i Continue works again and self-check is recorded once',
              back_on and '/character-learning' in page.url and types.count('vks_test_complete') == 1,
              f'back_on={back_on} url={page.url} vks={types.count("vks_test_complete")}')
        ctx.close()

    if not ONLY or 'T7k' in ONLY:
        guest = new_guest()
        ctx = context(browser, guest, service_workers='block')
        print('T7k multi-character word:', prepare_multichar(guest))
        page = ctx.new_page()
        holds = {'today-review': [], 'learning-dashboard': []}
        code = re.compile(r'/_next/static/chunks/pages/(today-review|learning-dashboard)-[^/]*\.js')
        page.route(code, lambda route, request: holds[code.search(request.url).group(1)].append(route))
        open_self_check(page)
        page.get_by_text('I have never seen this word.').click()
        # in one go: something else heads to Review, and the learner's tap on Dashboard. Next checks for a navigation it
        # can call off before either has started loading, so the later one does not call off the earlier one
        page.evaluate("""() => {
            window.next.router.push('/today-review');
            Array.from(document.querySelectorAll('button')).find(b => b.textContent.includes('Dashboard')).click();
        }""")
        page.wait_for_timeout(300)
        # a hash-only navigation calls off the one Next can call off (Dashboard); then Dashboard's code arrives,
        # so its navigation settles; Review's code is still on its way
        page.evaluate("() => { window.next.router.push(location.pathname + location.search + '#top'); }")
        page.wait_for_timeout(200)
        for route in holds['learning-dashboard']:
            route.continue_()
        page.wait_for_timeout(800)
        go_on = page.get_by_role('button', name='Continue')
        off = go_on.count() > 0 and go_on.first.is_disabled()
        check('T7k both navigations started and Review is still on its way (precondition)',
              bool(holds['today-review']) and bool(holds['learning-dashboard'])
              and '/word-learning-entrance' in page.url, f'held={[k for k, v in holds.items() if v]} url={page.url}')
        # Review's code arrives: the navigation nobody called off opens Review
        for route in holds['today-review']:
            route.continue_()
        for _ in range(20):
            page.wait_for_timeout(500)
            if page.url.endswith('/today-review'):
                break
        check('T7k Continue stays off while Review is still on its way (and Review then opens)',
              off and page.url.endswith('/today-review'), f'off={off} url={page.url}')
        ctx.close()

    if not ONLY or 'T7l' in ONLY:
        guest = new_guest()
        ctx = context(browser, guest, service_workers='block')
        print('T7l multi-character word:', prepare_multichar(guest))
        page = ctx.new_page()
        held_review = []
        page.route(re.compile(r'/_next/static/chunks/pages/today-review-[^/]*\.js'),
                   lambda route, request: held_review.append(route))
        open_self_check(page)
        page.get_by_text('I have never seen this word.').click()
        # two navigations to Review in the same go (its code is slow); a hash-only navigation calls off one of them
        page.evaluate("""() => {
            const r = window.next.router;
            window.__navs = [r.push('/today-review'), r.push('/today-review')].map(p => p.then(v => v, () => 'error'));
        }""")
        page.wait_for_timeout(300)
        page.evaluate("() => { window.next.router.push(location.pathname + location.search + '#top'); }")
        page.wait_for_timeout(800)
        go_on = page.get_by_role('button', name='Continue')
        off = go_on.count() > 0 and go_on.first.is_disabled()
        still_here = '/word-learning-entrance' in page.url and '#top' in page.url
        for route in held_review:
            route.continue_()
        for _ in range(20):
            page.wait_for_timeout(500)
            if page.url.endswith('/today-review'):
                break
        nav_results = page.evaluate('() => Promise.all(window.__navs)') if page.url.endswith('/today-review') else None
        check('T7l Review\'s code was held; the hash-only navigation called off exactly one of the two (precondition)',
              bool(held_review) and still_here and nav_results is not None
              and sorted(map(str, nav_results)) == ['False', 'True'],
              f'held={len(held_review)} still_here={still_here} results={nav_results}')
        check('T7l Continue stays off while the other navigation to Review is on its way (and Review then opens)',
              off and page.url.endswith('/today-review'), f'off={off} url={page.url}')
        ctx.close()

    if not ONLY or 'T8b' in ONLY:
        guest = new_guest()
        ctx = context(browser, guest, service_workers='block')
        print('T8b multi-character word:', prepare_multichar(guest))
        page = ctx.new_page()
        stalled = stall_pages(page, 'character-learning')
        starts_b = {}
        page.on('request', lambda r: starts_b.setdefault((r.post_data_json or {}).get('moduleType'),
                                                         (r.post_data_json or {}).get('sessionId'))
                if r.url.endswith('/api/learning/session/start') and r.method == 'POST' else None)
        # the self-check session end gets no answer: it times out (20 s) while the page waits for the full page load
        end_hold = {'route': None, 'posts': 0, 'failed': []}

        def route_end(route, request):
            if (request.post_data_json or {}).get('sessionId') == starts_b.get('entrance'):
                end_hold['posts'] += 1
                if end_hold['route'] is None:
                    end_hold['route'] = route
                    return
            route.continue_()
        page.route('**/api/learning/session/end', route_end)
        page.on('requestfailed', lambda r: end_hold['failed'].append(r.failure)
                if r.url.endswith('/api/learning/session/end') else None)
        page.goto(BASE + '/', wait_until='load')
        page.wait_for_timeout(1500)
        open_self_check(page)
        page.get_by_text('I have never seen this word.').click()
        page.get_by_role('button', name='Continue').click()
        for _ in range(60):
            if stalled['loads']:
                break
            page.wait_for_timeout(500)
        # the full page load is very slow; the learner just waits
        page.wait_for_timeout(17000)
        # still pending after 15 s (not called off): Playwright cannot read the page; stop it so the test can go on
        called_off = page_free(page)
        check('T8b the full page load started (precondition)', bool(stalled['loads']), f'loads={stalled["loads"]}')
        check('T8b after 15 s the pending page load is called off', called_off)
        if not called_off:
            stop_loading(page)
            page.wait_for_timeout(1000)
        unlocked = page.locator('button:has-text("Continue"):not([disabled])').count() > 0
        check('T8b after 15 s self-check unlocks with a message', unlocked
              and page.get_by_text('Couldn’t open the next page').count() > 0)
        # checked while the first end request is still held: only a second one can have ended the session
        page.wait_for_timeout(2000)
        sid = starts_b.get('entrance')
        state = session_end_state(sid) if sid else None
        check('T8b the self-check session is ended (as completed) by a second end request, the first one having timed out '
              'while the page waited',
              end_hold['route'] is not None and end_hold['posts'] >= 2 and state is not None and state[0] is not None
              and state[1] == 1, f'posts={end_hold["posts"]} failed={end_hold["failed"]} state={state}')
        try:
            end_hold['route'].abort()
        except Exception:
            pass
        # the slow page finally arrives: it was called off, the learner stays where they are
        let_through(stalled)
        page.wait_for_timeout(4000)
        check('T8b the old page load, arriving late, does not take the learner away',
              page.url.endswith('/word-learning-entrance'), page.url)
        # the learner tries again with another choice: on to practice, and self-check is still recorded once
        page.get_by_text('I can use it in a sentence.').click()
        page.get_by_role('button', name='Continue').click()
        try:
            page.wait_for_url(re.compile(r'/exercise$'), timeout=15000)
        except Exception:
            pass
        page.wait_for_timeout(2500)
        sid = starts_b.get('entrance')
        evs, _ = session_events(sid) if sid else ([], 0)
        types = [t for t, _ in evs]
        check('T8b trying again goes on to practice; self-check completion recorded once',
              page.url.endswith('/exercise') and types.count('vks_test_complete') == 1,
              f'url={page.url} vks={types.count("vks_test_complete")}')
        release(stalled)
        ctx.close()

    if not ONLY or 'T8c' in ONLY:
        guest = new_guest()
        ctx = context(browser, guest, service_workers='block')
        print('T8c multi-character word:', prepare_multichar(guest))
        page = ctx.new_page()
        stalled = stall_pages(page, 'character-learning')
        net = {'sid': None, 'starts': 0, 'start': None, 'batch': None, 'sent': None, 'failed': None, 'end_ok': None}

        # the self-check session is not created at first, and the second try (at Continue) answers 10 s later:
        # the session end and the events upload go out then, and are still within their 20 s limit at the 15 s stop
        def route_start(route, request):
            body = request.post_data_json or {}
            if body.get('moduleType') != 'entrance':
                route.continue_()
                return
            net['sid'] = body.get('sessionId')
            net['starts'] += 1
            if net['starts'] == 1:
                route.abort()
            elif net['starts'] == 2:
                net['start'] = route
            else:
                route.continue_()

        def route_batch(route, request):
            body = request.post_data_json or {}
            if net['sid'] and body.get('sessionId') == net['sid'] and net['batch'] is None \
                    and any(e.get('type') == 'vks_test_complete' for e in body.get('events', [])):
                net['batch'] = route
                net['sent'] = time.time()
                return
            route.continue_()

        def on_failed(request):
            if request.url.endswith('/api/learning/events/batch') and net['sent'] and net['failed'] is None:
                net['failed'] = time.time()
        page.route('**/api/learning/session/start', route_start)
        page.route('**/api/learning/events/batch', route_batch)
        page.on('requestfailed', on_failed)
        page.on('response', lambda r: net.__setitem__('end_ok', time.time())
                if r.url.endswith('/api/learning/session/end') and r.ok and net['end_ok'] is None else None)
        page.goto(BASE + '/', wait_until='load')
        page.wait_for_timeout(1500)
        open_self_check(page)
        page.get_by_text('I have never seen this word.').click()
        page.get_by_role('button', name='Continue').click()
        page.wait_for_timeout(10000)
        if net['start']:
            net['start'].continue_()
        # Continue gave up waiting for the end at 8 s; the character page's code times out, then the full page load
        # stalls; 15 s later the page calls it off
        page.wait_for_timeout(19000)
        if not page_free(page):
            stop_loading(page)
            page.wait_for_timeout(1000)
        page.wait_for_timeout(3000)
        sid = net['sid']
        state = session_end_state(sid) if sid else None
        evs, _ = session_events(sid) if sid else ([], 0)
        types = [t for t, _ in evs]
        cut = net['failed'] - net['sent'] if net['failed'] and net['sent'] else None
        check('T8c the session end was confirmed (as completed) before the events upload was cut off by the page '
              'calling off the load, not by its own 20 s limit (precondition)',
              bool(stalled['loads']) and state is not None and state[0] is not None and state[1] == 1
              and cut is not None and cut < 19 and net['end_ok'] is not None and net['end_ok'] < net['failed'],
              f'loads={len(stalled["loads"])} state={state} cut_after={cut}')
        check('T8c the events cut off are sent again (self-check completion recorded once)',
              types.count('vks_test_complete') == 1, f'events={types}')
        release(stalled)
        ctx.close()

    if not ONLY or 'T8d' in ONLY:
        guest = new_guest()
        ctx = context(browser, guest, service_workers='block')
        print('T8d multi-character word:', prepare_multichar(guest))
        page = ctx.new_page()
        stalled = stall_pages(page, 'character-learning')
        hold = {'sid': None, 'end': None, 'batch': None, 'ends': 0, 'sent': None, 'failed': []}

        def note_start(request):
            body = (request.post_data_json or {}) if request.method == 'POST' else {}
            if request.url.endswith('/api/learning/session/start') and body.get('moduleType') == 'entrance' \
                    and hold['sid'] is None:
                hold['sid'] = body.get('sessionId')
        page.on('request', note_start)

        # the session end and the events upload sent at Continue get no answer (until they are cut off)
        def route_end(route, request):
            if hold['sid'] and (request.post_data_json or {}).get('sessionId') == hold['sid']:
                hold['ends'] += 1
                if hold['end'] is None:
                    hold['end'] = route
                    hold['sent'] = time.time()
                    return
            route.continue_()

        def route_batch(route, request):
            body = request.post_data_json or {}
            if hold['sid'] and body.get('sessionId') == hold['sid'] and hold['batch'] is None \
                    and any(e.get('type') == 'vks_test_complete' for e in body.get('events', [])):
                hold['batch'] = route
                return
            route.continue_()
        page.route('**/api/learning/session/end', route_end)
        page.route('**/api/learning/events/batch', route_batch)
        page.on('requestfailed', lambda r: hold['failed'].append((r.url.rsplit('/', 1)[-1], round(time.time() - hold['sent'], 1)))
                if hold['sent'] and '/api/learning/' in r.url else None)
        page.goto(BASE + '/', wait_until='load')
        page.wait_for_timeout(1500)
        open_self_check(page)
        page.get_by_text('I have never seen this word.').click()
        # where the Dashboard button is: while a full page load is pending, locators wait for it, the mouse does not
        box = page.get_by_role('button', name='Dashboard').bounding_box()
        page.get_by_role('button', name='Continue').click()
        for _ in range(60):
            if stalled['loads']:
                break
            page.wait_for_timeout(500)
        page.wait_for_timeout(1500)
        # while self-check waits for the slow full page load, the learner goes to the dashboard (its code loads fine)
        page.mouse.click(box['x'] + box['width'] / 2, box['y'] + box['height'] / 2)
        for _ in range(20):
            page.wait_for_timeout(500)
            if page.url.endswith('/learning-dashboard'):
                break
        page.wait_for_timeout(3000)
        # the slow page would arrive now: it was called off, the learner stays on the dashboard
        let_through(stalled)
        page.wait_for_timeout(4000)
        sid = hold['sid']
        state = session_end_state(sid) if sid else None
        evs, _ = session_events(sid) if sid else ([], 0)
        types = [t for t, _ in evs]
        cut = [f for f in hold['failed'] if f[0] in ('end', 'batch')]
        check('T8d a full page load was pending; the held session end and events upload (one each) were cut off when the '
              'learner left, within their 20 s limit (precondition)',
              bool(stalled['loads']) and hold['end'] is not None and hold['batch'] is not None
              and sorted(n for n, _ in cut) == ['batch', 'end'] and all(t < 19 for _, t in cut),
              f'loads={len(stalled["loads"])} failed={hold["failed"]}')
        check('T8d the learner stays on the dashboard (the old page load was called off)',
              page.url.endswith('/learning-dashboard'), page.url)
        check('T8d the cut-off session end (as completed) and events are sent again',
              state is not None and state[0] is not None and state[1] == 1 and types.count('vks_test_complete') == 1,
              f'ends={hold["ends"]} state={state} events={types}')
        release(stalled)
        ctx.close()

    if not ONLY or 'T8e' in ONLY:
        guest = new_guest()
        ctx = context(browser, guest, service_workers='block')
        print('T8e multi-character word:', prepare_multichar(guest))
        page = ctx.new_page()
        stalled = stall_pages(page, 'character-learning')
        e8 = {'sid': None, 'sids': [], 'starts': 0, 'held': None, 'sent': None, 'failed': None}

        # the self-check session is not created at first; the second try (sent at Continue) gets no answer
        def route_start(route, request):
            body = request.post_data_json or {}
            if body.get('moduleType') != 'entrance':
                route.continue_()
                return
            if e8['sid'] is None:
                e8['sid'] = body.get('sessionId')
            e8['sids'].append(body.get('sessionId'))
            e8['starts'] += 1
            if e8['starts'] == 1:
                route.abort()
            elif e8['starts'] == 2:
                e8['held'] = route
                e8['sent'] = time.time()
            else:
                route.continue_()

        def on_failed(request):
            if request.url.endswith('/api/learning/session/start') and e8['sent'] and e8['failed'] is None:
                e8['failed'] = time.time()
        page.route('**/api/learning/session/start', route_start)
        page.on('requestfailed', on_failed)
        page.goto(BASE + '/', wait_until='load')
        page.wait_for_timeout(1500)
        open_self_check(page)
        page.get_by_text('I have never seen this word.').click()
        box = page.get_by_role('button', name='Dashboard').bounding_box()
        page.get_by_role('button', name='Continue').click()
        for _ in range(60):
            if stalled['loads']:
                break
            page.wait_for_timeout(500)
        page.wait_for_timeout(1500)
        # while self-check waits for the slow full page load, the learner goes to the dashboard
        page.mouse.click(box['x'] + box['width'] / 2, box['y'] + box['height'] / 2)
        for _ in range(20):
            page.wait_for_timeout(500)
            if page.url.endswith('/learning-dashboard'):
                break
        page.wait_for_timeout(3000)
        let_through(stalled)
        page.wait_for_timeout(3000)
        sid = e8['sid']
        state = session_end_state(sid) if sid else None
        evs, _ = session_events(sid) if sid else ([], 0)
        types = [t for t, _ in evs]
        cut = e8['failed'] - e8['sent'] if e8['failed'] and e8['sent'] else None
        check('T8e the second try to create the session was cut off when the learner left, within its 20 s limit '
              '(precondition)', bool(stalled['loads']) and e8['held'] is not None and cut is not None and cut < 19,
              f'loads={len(stalled["loads"])} starts={e8["starts"]} cut_after={cut}')
        check('T8e the learner stays on the dashboard (the old page load was called off)',
              page.url.endswith('/learning-dashboard'), page.url)
        check('T8e the same session is created after all (a third try), ended as completed, with the completion event',
              e8['starts'] >= 3 and len(set(e8['sids'])) == 1 and state is not None and state[0] is not None
              and state[1] == 1 and types.count('vks_test_complete') == 1,
              f'starts={e8["starts"]} same_id={len(set(e8["sids"])) == 1} state={state} events={types}')
        release(stalled)
        ctx.close()

    if not ONLY or 'T8f' in ONLY:
        guest = new_guest()
        ctx = context(browser, guest, service_workers='block')
        print('T8f multi-character word:', prepare_multichar(guest))
        page = ctx.new_page()
        stalled = stall_pages(page, 'today-review')
        f8 = {'sids': [], 'end': None, 'batch': None, 'sent': None, 'failed': []}

        def note_entrance(request):
            body = (request.post_data_json or {}) if request.method == 'POST' else {}
            if request.url.endswith('/api/learning/session/start') and body.get('moduleType') == 'entrance' \
                    and body.get('sessionId') not in f8['sids']:
                f8['sids'].append(body.get('sessionId'))
        page.on('request', note_entrance)

        # the first self-check's session end and events upload (sent when the learner leaves it) get no answer
        def route_end(route, request):
            if f8['sids'] and (request.post_data_json or {}).get('sessionId') == f8['sids'][0] and f8['end'] is None:
                f8['end'] = route
                f8['sent'] = time.time()
                return
            route.continue_()

        def route_batch(route, request):
            if f8['sids'] and (request.post_data_json or {}).get('sessionId') == f8['sids'][0] and f8['batch'] is None:
                f8['batch'] = route
                return
            route.continue_()
        page.route('**/api/learning/session/end', route_end)
        page.route('**/api/learning/events/batch', route_batch)
        page.on('requestfailed', lambda r: f8['failed'].append((r.url.rsplit('/', 1)[-1], round(time.time() - f8['sent'], 1)))
                if f8['sent'] and '/api/learning/' in r.url else None)
        open_self_check(page)
        page.get_by_text('I have never seen this word.').click()
        # leave the first self-check for the dashboard, then come back to self-check in the same page
        page.get_by_role('button', name='Dashboard').click()
        page.wait_for_url(re.compile(r'/learning-dashboard$'), timeout=15000)
        page.wait_for_timeout(1000)
        page.evaluate("() => { window.next.router.push('/word-learning-entrance'); }")
        page.wait_for_url(re.compile(r'/word-learning-entrance'), timeout=15000)
        page.wait_for_timeout(2500)
        if page.get_by_role('button', name='Learn a new word').count():
            page.get_by_role('button', name='Learn a new word').click()
            page.wait_for_timeout(2000)
        box = page.get_by_role('button', name='Dashboard').bounding_box()
        # the second self-check: Review, whose code is slow (Next falls back to a full page load, which stalls);
        # meanwhile the learner goes to the dashboard
        page.get_by_role('button', name='Review', exact=True).click()
        for _ in range(30):
            if stalled['loads']:
                break
            page.wait_for_timeout(500)
        page.wait_for_timeout(1000)
        page.mouse.click(box['x'] + box['width'] / 2, box['y'] + box['height'] / 2)
        for _ in range(20):
            page.wait_for_timeout(500)
            if page.url.endswith('/learning-dashboard'):
                break
        page.wait_for_timeout(3000)
        let_through(stalled)
        page.wait_for_timeout(3000)
        first = f8['sids'][0] if f8['sids'] else None
        state = session_end_state(first) if first else None
        evs, _ = session_events(first) if first else ([], 0)
        types = [t for t, _ in evs]
        cut = [f for f in f8['failed'] if f[0] in ('end', 'batch')]
        check('T8f the first self-check\'s session end and events upload were cut off when the second self-check was '
              'left, within their 20 s limit (precondition)',
              bool(stalled['loads']) and len(f8['sids']) >= 2 and sorted(n for n, _ in cut) == ['batch', 'end']
              and all(t < 19 for _, t in cut), f'loads={len(stalled["loads"])} sids={len(f8["sids"])} failed={f8["failed"]}')
        check('T8f the learner stays on the dashboard (the old page load was called off)',
              page.url.endswith('/learning-dashboard'), page.url)
        second = session_end_state(f8['sids'][1]) if len(f8['sids']) >= 2 else None
        check('T8f the first self-check\'s session end (as not completed: it was not submitted) and events are sent '
              'again; the second one (not submitted either) is ended as not completed',
              state is not None and state[0] is not None and state[1] == 0 and 'page_enter' in types
              and 'selection_change' in types and 'vks_test_complete' not in types
              and second is not None and second[0] is not None and second[1] == 0,
              f'state={state} second={second} events={types}')
        release(stalled)
        ctx.close()

    if not ONLY or 'T8g' in ONLY:
        guest = new_guest()
        ctx = context(browser, guest, service_workers='block')
        print('T8g multi-character word:', prepare_multichar(guest))
        page = ctx.new_page()
        stalled = stall_pages(page, 'character-learning')
        g8 = {'sid': None, 'sids': [], 'starts': 0, 'held': [], 'third': None, 'third_at': None, 'bad': 0, 'posts': 0,
              'cut': None, 'sent': None}

        # as T8e; then the third try (after the learner left) is held 12 s, and the first events upload after it fails
        def route_start(route, request):
            body = request.post_data_json or {}
            if body.get('moduleType') != 'entrance':
                route.continue_()
                return
            if g8['sid'] is None:
                g8['sid'] = body.get('sessionId')
            g8['sids'].append(body.get('sessionId'))
            g8['starts'] += 1
            if g8['starts'] == 1:
                route.abort()
            elif g8['starts'] == 2:
                g8['held'].append(route)
                g8['sent'] = time.monotonic()
            elif g8['starts'] == 3:
                g8['third'] = route
                g8['third_at'] = time.monotonic()
            else:
                route.continue_()

        def route_batch(route, request):
            if (request.post_data_json or {}).get('sessionId') == g8['sid'] and g8['third_at']:
                g8['posts'] += 1
                if g8['bad'] == 0:
                    g8['bad'] += 1
                    route.fulfill(status=502, body='Bad Gateway')
                    return
            route.continue_()

        def on_failed(request):
            if g8['held'] and request == g8['held'][0].request and g8['cut'] is None:
                g8['cut'] = time.monotonic()
        page.route('**/api/learning/session/start', route_start)
        page.route('**/api/learning/events/batch', route_batch)
        page.on('requestfailed', on_failed)
        page.goto(BASE + '/', wait_until='load')
        page.wait_for_timeout(1500)
        open_self_check(page)
        page.get_by_text('I have never seen this word.').click()
        box = page.get_by_role('button', name='Dashboard').bounding_box()
        page.get_by_role('button', name='Continue').click()
        for _ in range(60):
            if stalled['loads']:
                break
            page.wait_for_timeout(500)
        page.wait_for_timeout(1500)
        page.mouse.click(box['x'] + box['width'] / 2, box['y'] + box['height'] / 2)
        for _ in range(20):
            page.wait_for_timeout(500)
            if g8['third']:
                break
        page.wait_for_timeout(12000)
        if g8['third']:
            g8['third'].continue_()
        # the end goes through; the events upload right after it fails; the next round (3 s later) sends them
        page.wait_for_timeout(8000)
        let_through(stalled)
        page.wait_for_timeout(2000)
        sid = g8['sid']
        state = session_end_state(sid) if sid else None
        evs, _ = session_events(sid) if sid else ([], 0)
        types = [t for t, _ in evs]
        check('T8g the second try was cut off when the learner left; the same session was created again (third try) '
              '12 s later, and the first events upload after it failed (precondition)',
              bool(stalled['loads']) and g8['cut'] is not None and g8['sent'] is not None and g8['cut'] - g8['sent'] < 19
              and g8['third'] is not None and g8['third_at'] > g8['cut'] and g8['starts'] == 3
              and len(set(g8['sids'])) == 1 and g8['bad'] == 1 and g8['posts'] >= 2,
              f'loads={len(stalled["loads"])} cut_after={round(g8["cut"] - g8["sent"], 1) if g8["cut"] and g8["sent"] else None} '
              f'starts={g8["starts"]} same_id={len(set(g8["sids"])) == 1} posts={g8["posts"]}')
        check('T8g the session is ended as completed and its events are sent by a later round',
              page.url.endswith('/learning-dashboard') and state is not None and state[0] is not None and state[1] == 1
              and types.count('vks_test_complete') == 1, f'url={page.url} state={state} events={types}')
        for route in g8['held']:
            try:
                route.abort()
            except Exception:
                pass
        release(stalled)
        ctx.close()

    if not ONLY or 'T8' in ONLY:
        guest = new_guest()
        ctx = context(browser, guest, service_workers='block')
        print('T8 multi-character word:', prepare_multichar(guest))
        page = ctx.new_page()
        # held before the home page: it already fetches the character page's code in the background
        held = hold_page_code(page, 'character-learning')
        page.goto(BASE + '/', wait_until='load')
        page.wait_for_timeout(1500)
        open_self_check(page)
        page.get_by_text('I have never seen this word.').click()
        page.get_by_role('button', name='Continue').click()
        # poll instead of wait_for_url: the page replaces Next's full page load with its own, and the first one is aborted
        reached = False
        for _ in range(40):
            page.wait_for_timeout(500)
            if page.url.endswith('/character-learning'):
                try:
                    page.wait_for_selector('text=Characters', timeout=15000)
                    reached = True
                except Exception:
                    pass
                break
        check('T8 the character page opened by a full page load (precondition)',
              reached and len(held['held']) > 0 and not held['on'], f'held={len(held["held"])} url={page.url}')
        page.go_back()
        page.wait_for_timeout(2500)
        check('T8 browser Back from the character page goes to the home page, not self-check',
              page.url == BASE + '/', page.url)
        ctx.close()

    if not ONLY or 'T9' in ONLY:
        # 没有搭配的词（多字词，这样步骤条上只有 Phrases 一格是空的），和有搭配的词对照
        db = sqlite3.connect(f'file:{DB}?mode=ro', uri=True)
        pick = lambda has: db.execute(f"""SELECT w.id, (SELECT group_concat(character, '') FROM character c WHERE c.word_id = w.id)
            FROM word w WHERE {'' if has else 'NOT '}EXISTS (SELECT 1 FROM collocation c WHERE c.word_id = w.id)
            AND EXISTS (SELECT 1 FROM example e WHERE e.word_id = w.id)
            AND (SELECT COUNT(*) FROM character c WHERE c.word_id = w.id) = 2 ORDER BY w.id LIMIT 1""").fetchone()
        without, having = pick(False), pick(True)
        db.close()
        guest = new_guest()
        ctx = context(browser, guest)
        page = ctx.new_page()
        steps = lambda: page.locator('ol[aria-label="Learning steps"]')
        ask = {}

        def recommend(route):
            """The recommended new word, replaced by the one this check needs."""
            resp = route.fetch()
            body = resp.json()
            body['data'].update(word_id=ask['id'], word=ask['word'])
            route.fulfill(response=resp, json=body)
        page.route('**/api/adaptive/recommendation/**', recommend)

        def rate_c(word):
            ask.update(id=word[0], word=word[1])
            page.goto(f'{BASE}/word-learning-entrance', wait_until='networkidle')
            page.get_by_text('I know what it means, but not which words go with it.').click()
            page.wait_for_timeout(700)
            page.get_by_role('button', name='Continue').click()
            page.wait_for_url(re.compile(r'/(collocation|sentence)-learning$'))
            page.wait_for_load_state('networkidle')
            page.wait_for_timeout(1200)

        rate_c(having)
        check('T9 rating C on a word with phrases starts at Phrases', page.url.endswith('/collocation-learning'), page.url)
        rate_c(without)
        check('T9 rating C on a word without phrases starts at Sentences',
              page.url.endswith('/sentence-learning') and page.get_by_text('No phrases for this word.').count() == 0, page.url)
        phrases = steps().get_by_label('Phrases: skipped', exact=True)
        check('T9 Phrases is shown as skipped and cannot be opened; Chars and Word still can',
              phrases.count() == 1 and steps().get_by_role('button', name=re.compile('^Phrases')).count() == 0
              and steps().get_by_role('button', name=re.compile('^(Chars|Word): skipped')).count() == 2)
        page.wait_for_timeout(1500)
        state = page.evaluate("JSON.stringify(Object.entries(localStorage).filter(([k]) => k.includes('ession')))")
        check('T9 the round is recorded as starting at Sentences, not Phrases',
              'entryModule' in state and 'collocation' not in state, state[:300])
        page.keyboard.press('ArrowLeft')
        page.wait_for_url(re.compile(r'/word-learning$'))
        page.wait_for_timeout(1200)
        check('T9 stepping back from Sentences goes to Word', page.url.endswith('/word-learning'), page.url)
        page.get_by_role('button', name='Continue', exact=True).click()
        page.wait_for_url(re.compile(r'/(collocation|sentence)-learning$'))
        page.wait_for_timeout(1200)
        check('T9 Continue on the word page goes straight to Sentences', page.url.endswith('/sentence-learning'), page.url)
        saved = []
        page.on('request', lambda r: saved.append(r.post_data_json or {}) if '/learning-state' in r.url and r.method != 'GET' else None)
        page.goto(BASE + '/collocation-learning', wait_until='networkidle')
        page.wait_for_timeout(2500)
        check('T9 opening Phrases directly lands on Sentences', page.url.endswith('/sentence-learning'), page.url)
        check('T9 Phrases is never saved as the current step on the way',
              'collocation' not in json.dumps(saved), json.dumps(saved)[:200])
        ctx.close()
        db = sqlite3.connect(f'file:{DB}?mode=ro', uri=True)
        modules = [m for (m,) in db.execute('SELECT module_type FROM learning_session WHERE user_id = ? AND word_id = ?', (guest, without[0]))]
        db.close()
        check('T9 no Phrases session is recorded for that word', 'sentence' in modules and 'collocation' not in modules, str(modules))

    print(f"\n{sum(ok for _, ok in results)}/{len(results)} passed", flush=True)
    # nothing ran (a misspelt name on the command line) is not a pass. Exit without waiting for the browser to close:
    # recent Chrome versions sometimes hang there (it goes down together with the driver process)
    os._exit(0 if results and all(ok for _, ok in results) else 1)
