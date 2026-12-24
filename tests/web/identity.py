"""登录与身份的浏览器回归（从 App 移植的几条修复）。用法、前置准备见 tests/README.md「网页浏览器回归」。

W1 sign-in revoked while the page stays open: a rejected request brings up "Your sign-in has expired" at once.
W1b the only rejected request comes within 15 s of the last check: the check runs once the gap is over.
W1c the check after the only rejected request gets no answer (503): it is tried again and the prompt comes.
W3 a sign-in response that arrives after another tab signed in as someone else is discarded.
W3b another tab signs in and then out while the sign-in is loading: the late sign-in is discarded too.
W3c this page drops its own expired sign-in while a new sign-in is loading: the new sign-in goes through.
W2 site storage blocked: a guest sees "Your progress may not be kept"; normal guests do not.
W4 sign-up page opened while signed in, the sign-in expires and is dropped meanwhile: the guest is not merged.
W4b a sign-in without "keep me signed in" is left over after the browser was closed; the sign-up page is opened
    directly: that is a guest signing up, and the guest is merged.
W5 the late sign-in cannot be revoked (sign-out requests fail): it is revoked when the site is opened again.
W6 the browser refuses cookies: a sign-in without "keep me signed in" is refused, the account already signed in stays.
W7 "Sign up" tapped while signed in, the expired sign-in is dropped before the sign-up page shows: no guest merge.
W8 on the sign-in page, a rejected request finds the sign-in expired: it is not silently dropped there.
W9 Settings (where signing out now is): a sign-out the server did not confirm keeps the account and says so; another tab
   signing in as someone else covers the page, and after the reload it is that account that is shown and signed out.

  python3 tests/web/identity.py           # 全部（约 5 分钟），最后一行应为 33/33 passed
  python3 tests/web/identity.py W3        # 只跑这一项

前端地址取 WEB_BASE（默认 http://127.0.0.1:3100），后端取 WEB_API（默认 http://127.0.0.1:5004），
后端用的数据库副本取 WEB_DB（默认 /tmp/webtests.db）：W4 直接读库核对学习记录归谁。
后端要关掉注册登录限流（DISABLE_AUTH_RATE_LIMIT=1，一次要注册好几个账号）。
"""
import json
import os
import re
import sqlite3
import sys
import time
import uuid
import urllib.request
from playwright.sync_api import sync_playwright

BASE = os.environ.get('WEB_BASE', 'http://127.0.0.1:3100').rstrip('/')
API = os.environ.get('WEB_API', 'http://127.0.0.1:5004').rstrip('/')
DB = os.environ.get('WEB_DB', '/tmp/webtests.db')
ONLY = set(sys.argv[1:])
results = []


def check(name, ok, detail=''):
    results.append((name, ok))
    print(('PASS ' if ok else 'FAIL ') + name + (f'  [{detail}]' if detail else ''))


def api(method, path, body=None, headers=None):
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(API + path, data=data, method=method,
                                 headers={'Content-Type': 'application/json', **(headers or {})})
    try:
        with urllib.request.urlopen(req) as resp:
            return json.load(resp)
    except urllib.error.HTTPError as e:
        return json.load(e)


def new_account():
    name = 'idchk_' + uuid.uuid4().hex[:8]
    reg = api('POST', '/api/auth/register', {'username': name, 'password': 'secret123'})
    assert reg.get('success'), reg
    return name


def sign_up(page, name):
    page.locator('#username').fill(name)
    page.locator('#password').fill('secret123')
    page.locator('#confirmPassword').fill('secret123')
    with page.expect_response(lambda r: '/api/auth/register' in r.url) as info:
        page.locator('button[type="submit"]').click()
    return info.value.json()


def open_form(page):
    """someone signed in sees their account on /login; the form is one tap away"""
    page.wait_for_timeout(300)
    other = page.get_by_role('button', name='Sign in to a different account')
    if other.count():
        other.click()
        page.wait_for_timeout(600)   # a button that appeared after the last click ignores clicks for half a second


def sign_in(page, name):
    page.goto(BASE + '/login', wait_until='networkidle')
    open_form(page)
    page.locator('#username').fill(name)
    page.locator('#password').fill('secret123')
    page.locator('button[type="submit"]').click()


with sync_playwright() as p:
    browser = p.chromium.launch(channel='chrome')

    if not ONLY or 'W1' in ONLY:
        name = new_account()
        ctx = browser.new_context(viewport={'width': 390, 'height': 844}, locale='en-US')
        page = ctx.new_page()
        sign_in(page, name)
        page.wait_for_url(BASE + '/', timeout=15000)
        page.wait_for_load_state('networkidle')
        token = page.evaluate("() => localStorage.getItem('session_token')")
        # signed out on another device; the page here stays open past the 15 s gap after its last check
        out = api('POST', '/api/auth/logout', headers={'X-Session-Token': token})
        page.wait_for_timeout(16000)
        # (the home page may already have had a request rejected after the sign-out; then the prompt is up already)
        expired = page.get_by_text('Your sign-in has expired')
        # the learner goes on studying (client-side navigation, no reload, no tab switch)
        page.evaluate("() => window.next.router.push('/word-learning-entrance')")
        try:
            expired.wait_for(timeout=10000)
            shown = True
        except Exception:
            shown = False
        check('W1 revoked sign-in brings up the expired prompt after a rejected request', shown,
              f'logout={out.get("success")} url={page.url}')
        ctx.close()

    if not ONLY or 'W1b' in ONLY:
        name = new_account()
        ctx = browser.new_context(viewport={'width': 390, 'height': 844}, locale='en-US')
        page = ctx.new_page()
        sign_in(page, name)
        page.wait_for_url(BASE + '/', timeout=15000)
        signed_in_at = time.time()
        token = page.evaluate("() => localStorage.getItem('session_token')")
        api('POST', '/api/auth/logout', headers={'X-Session-Token': token})
        # right after signing in (the sign-in counts as a fresh check): one rejected request, then nothing
        page.evaluate("() => window.next.router.push('/word-learning-entrance')")
        shown_after = None
        for _ in range(70):
            page.wait_for_timeout(500)
            if page.get_by_text('Your sign-in has expired').count() > 0:
                shown_after = round(time.time() - signed_in_at, 1)
                break
        check('W1b rejected within 15 s of the last check: the prompt comes once the 15 s are over, not before',
              shown_after is not None and shown_after >= 13, f'shown {shown_after} s after signing in')
        ctx.close()

    if not ONLY or 'W1c' in ONLY:
        name = new_account()
        ctx = browser.new_context(viewport={'width': 390, 'height': 844}, locale='en-US')
        page = ctx.new_page()
        sign_in(page, name)
        page.wait_for_url(BASE + '/', timeout=15000)
        page.wait_for_load_state('networkidle')
        calls = []

        # the sign-in stays valid on the server (no other request is rejected); only the check says otherwise:
        # first no answer (503), then "expired"
        def flaky_validate(route, request):
            calls.append(time.time())
            if len(calls) == 1:
                route.fulfill(status=503, content_type='application/json',
                              body='{"success": false, "error": "busy"}')
                return
            route.fulfill(status=200, content_type='application/json', body='{"success": true, "valid": false}')
        page.route('**/api/auth/validate', flaky_validate)
        page.wait_for_timeout(16000)
        # one rejected request (the event every rejected request sends), then nothing else is rejected
        page.evaluate("() => window.dispatchEvent(new Event('learning:login-check'))")
        try:
            page.get_by_text('Your sign-in has expired').wait_for(timeout=25000)
            shown = True
        except Exception:
            shown = False
        gaps = [round(b - a, 1) for a, b in zip(calls, calls[1:])]
        check('W1c no answer to the check: it is tried again 15 s later and the prompt comes',
              shown and len(calls) >= 2 and gaps[0] >= 14, f'validate calls={len(calls)} gaps={gaps}')
        ctx.close()

    if not ONLY or 'W3' in ONLY:
        first, second = new_account(), new_account()
        ctx = browser.new_context(viewport={'width': 390, 'height': 844}, locale='en-US')
        page1 = ctx.new_page()
        held = {'route': None}
        late = {'token': None}

        def hold(route, request):
            if held['route'] is None:
                held['route'] = route
                return
            route.continue_()
        page1.goto(BASE + '/login', wait_until='networkidle')
        page1.route('**/api/auth/login', hold)

        def on_response(resp):
            if '/api/auth/login' in resp.url:
                try:
                    late['token'] = resp.json()['data']['session_token']
                except Exception:
                    pass
        page1.on('response', on_response)
        page1.locator('#username').fill(first)
        page1.locator('#password').fill('secret123')
        page1.locator('button[type="submit"]').click()
        page1.wait_for_timeout(800)
        # another tab signs in as someone else meanwhile
        page2 = ctx.new_page()
        sign_in(page2, second)
        page2.wait_for_url(BASE + '/', timeout=15000)
        second_id = page2.evaluate("() => localStorage.getItem('user_id')")
        second_token = page2.evaluate("() => localStorage.getItem('session_token')")
        held['route'].continue_()
        page1.wait_for_timeout(4000)
        now_id = page1.evaluate("() => localStorage.getItem('user_id')")
        cookies = {c['name']: c['value'] for c in ctx.cookies(BASE)}
        late_valid = api('GET', '/api/auth/validate', headers={'X-Session-Token': late['token']}).get('valid') \
            if late['token'] else None
        check('W3 late sign-in does not replace the other tab\'s account', now_id == second_id,
              f'now={now_id} second={second_id}')
        # the form says why; on top of it the page shows the other tab's account change (the form sits under it)
        check('W3 page with the late response stays on sign-in and says why',
              page1.url.endswith('/login') and page1.locator('form').get_by_text('while this was loading').count() > 0,
              page1.url)
        dialog = page1.get_by_role('alertdialog')
        check('W3 the other tab\'s account change is what the learner sees on top',
              dialog.count() == 1 and dialog.get_by_text('in another tab').first.is_visible()
              and dialog.get_by_role('button', name='Reload page').is_visible())
        check('W3 the late session is revoked on the server', late_valid is False, f'valid={late_valid}')
        check('W3 the sign-in cookie is the other tab\'s', cookies.get('session_token') == second_token,
              f'cookie={str(cookies.get("session_token"))[:8]} second={str(second_token)[:8]}')
        ctx.close()

    if not ONLY or 'W3b' in ONLY:
        first, second = new_account(), new_account()
        ctx = browser.new_context(viewport={'width': 390, 'height': 844}, locale='en-US')
        page1 = ctx.new_page()
        held = {'route': None}

        def hold_b(route, request):
            if held['route'] is None:
                held['route'] = route
                return
            route.continue_()
        page1.goto(BASE + '/login', wait_until='networkidle')
        page1.route('**/api/auth/login', hold_b)
        page1.locator('#username').fill(first)
        page1.locator('#password').fill('secret123')
        page1.locator('button[type="submit"]').click()
        page1.wait_for_timeout(800)
        page2 = ctx.new_page()
        sign_in(page2, second)
        page2.wait_for_url(BASE + '/', timeout=15000)
        # ... and signs out again: the shared sign-in is back to what it was when page 1 submitted
        page2.evaluate("() => ['session_token', 'user_id', 'username'].forEach(k => localStorage.removeItem(k))")
        page1.wait_for_timeout(500)
        held['route'].continue_()
        page1.wait_for_timeout(4000)
        now_id = page1.evaluate("() => localStorage.getItem('user_id')")
        check('W3b sign-in then sign-out in another tab: the late sign-in is not saved', now_id is None,
              f'now={now_id} url={page1.url}')
        reason = page1.locator('form').get_by_text('while this was loading')
        check('W3b the sign-in form says why (nothing covers it)',
              page1.url.endswith('/login') and reason.count() > 0 and reason.first.is_visible(), page1.url)
        ctx.close()

    if not ONLY or 'W3c' in ONLY:
        stale, fresh = new_account(), new_account()
        ctx = browser.new_context(viewport={'width': 390, 'height': 844}, locale='en-US')
        page = ctx.new_page()
        sign_in(page, stale)
        page.wait_for_url(BASE + '/', timeout=15000)
        old_token = page.evaluate("() => localStorage.getItem('session_token')")
        api('POST', '/api/auth/logout', headers={'X-Session-Token': old_token})
        held = {'validate': None, 'login': None}

        def hold_validate(route, request):
            if held['validate'] is None:
                held['validate'] = route
                return
            route.continue_()

        def hold_login(route, request):
            if held['login'] is None:
                held['login'] = route
                return
            route.continue_()
        ctx.route('**/api/auth/validate', hold_validate)
        ctx.route('**/api/auth/login', hold_login)
        # reload the sign-in page: its check of the (now expired) stored sign-in is slow
        page.goto(BASE + '/login')
        page.get_by_role('button', name='Sign in to a different account').click()
        page.wait_for_selector('button[type="submit"]')
        page.wait_for_timeout(600)
        page.locator('#username').fill(fresh)
        page.locator('#password').fill('secret123')
        page.locator('button[type="submit"]').click()
        page.wait_for_timeout(800)
        held['validate'].continue_()   # the old sign-in is dropped by this page itself
        page.wait_for_timeout(800)
        dropped = page.evaluate("() => localStorage.getItem('session_token')") is None
        held['login'].continue_()
        try:
            page.wait_for_url(BASE + '/', timeout=10000)
        except Exception:
            pass
        page.wait_for_timeout(1000)
        now_name = page.evaluate("() => localStorage.getItem('username')")
        check('W3c this page dropped its own expired sign-in meanwhile', dropped)
        check('W3c the new sign-in goes through', now_name == fresh and page.url == BASE + '/', f'now={now_name} url={page.url}')
        ctx.close()

    if not ONLY or 'W2' in ONLY:
        blocked = """
            Object.defineProperty(window, 'localStorage', {
                configurable: true,
                get() { throw new DOMException('The operation is insecure.', 'SecurityError'); }
            });
        """
        for label, size in (('phone', {'width': 390, 'height': 844}), ('desktop', {'width': 1280, 'height': 800})):
            ctx = browser.new_context(viewport=size, locale='en-US')
            ctx.add_init_script(blocked)
            page = ctx.new_page()
            page.goto(BASE + '/', wait_until='networkidle')
            page.wait_for_timeout(1500)
            warn = page.get_by_text('Your progress may not be kept')
            visible = warn.count() > 0 and warn.first.is_visible()
            check(f'W2 blocked storage shows the warning ({label})', visible)
            if visible:
                page.get_by_role('button', name='OK').click()
                page.wait_for_timeout(300)
                check(f'W2 OK hides the warning ({label})', warn.count() == 0)
            ctx.close()
        ctx = browser.new_context(viewport={'width': 390, 'height': 844}, locale='en-US')
        page = ctx.new_page()
        page.goto(BASE + '/', wait_until='networkidle')
        page.wait_for_timeout(1500)
        check('W2 normal guest sees no warning', page.get_by_text('Your progress may not be kept').count() == 0)
        ctx.close()

    if not ONLY or 'W4' in ONLY:
        name = new_account()
        ctx = browser.new_context(viewport={'width': 390, 'height': 844}, locale='en-US')
        page = ctx.new_page()
        sign_in(page, name)
        page.wait_for_url(BASE + '/', timeout=15000)
        token = page.evaluate("() => localStorage.getItem('session_token')")
        api('POST', '/api/auth/logout', headers={'X-Session-Token': token})
        # signed in, opens the sign-up page; its check finds the sign-in expired and drops it (no prompt on this page)
        page.goto(BASE + '/register', wait_until='networkidle')
        page.wait_for_timeout(1500)
        dropped = page.evaluate("() => localStorage.getItem('session_token')") is None
        reg = sign_up(page, 'idchk_' + uuid.uuid4().hex[:8])
        check('W4 the expired sign-in was dropped on the sign-up page (precondition)', dropped)
        check('W4 sign-up started while signed in does not merge the browser guest',
              reg.get('success') is True and reg['data'].get('guest_merge') == 'skipped', json.dumps(reg.get('data')))
        ctx.close()
        # a guest who has studied and opens the sign-up page is merged as before
        ctx = browser.new_context(viewport={'width': 390, 'height': 844}, locale='en-US')
        page = ctx.new_page()
        page.goto(BASE + '/register', wait_until='networkidle')
        guest = page.evaluate("() => localStorage.getItem('learningSystem.guestId')")
        sid = 'w4-' + uuid.uuid4().hex[:12]
        api('POST', '/api/learning/session/start', {'sessionId': sid, 'wordId': 1, 'sessionType': 'learning',
            'moduleType': 'word', 'startTime': '2026-01-01T10:00:00'}, headers={'X-Guest-Id': guest})
        reg = sign_up(page, 'idchk_' + uuid.uuid4().hex[:8])
        con = sqlite3.connect(DB)
        row = con.execute('select user_id from learning_session where session_id = ?', (sid,)).fetchone()
        con.close()
        check('W4 a guest\'s sign-up still takes the guest\'s learning along',
              reg.get('success') is True and reg['data'].get('guest_merge') == 'done'
              and row is not None and row[0] == reg['data'].get('user_id'),
              f'{json.dumps(reg.get("data"))} owner={row and row[0]}')
        ctx.close()

    if not ONLY or 'W4b' in ONLY:
        name = new_account()
        token = api('POST', '/api/auth/login', {'username': name, 'password': 'secret123'})['data']['session_token']
        ctx = browser.new_context(viewport={'width': 390, 'height': 844}, locale='en-US')
        guest = 'guest_' + uuid.uuid4().hex[:20]
        sid = 'w4b-' + uuid.uuid4().hex[:12]
        api('POST', '/api/learning/session/start', {'sessionId': sid, 'wordId': 1, 'sessionType': 'learning',
            'moduleType': 'word', 'startTime': '2026-01-01T10:00:00'}, headers={'X-Guest-Id': guest})
        # what the browser holds after it was closed: the guest, and a sign-in that was not to be kept (no login_alive)
        ctx.add_cookies([{'name': 'guest_id', 'value': guest, 'url': BASE}])
        ctx.add_init_script(f"""if (!sessionStorage.getItem('w4b-seeded')) {{
            sessionStorage.setItem('w4b-seeded', '1');
            localStorage.setItem('learningSystem.guestId', '{guest}');
            localStorage.setItem('session_token', '{token}');
            localStorage.setItem('user_id', 'someone');
            localStorage.setItem('username', '{name}');
            localStorage.setItem('login_remember', '0');
        }}""")
        page = ctx.new_page()
        page.goto(BASE + '/register', wait_until='networkidle')
        page.wait_for_timeout(1000)
        cleared = page.evaluate("() => localStorage.getItem('session_token')") is None
        reg = sign_up(page, 'idchk_' + uuid.uuid4().hex[:8])
        con = sqlite3.connect(DB)
        row = con.execute('select user_id from learning_session where session_id = ?', (sid,)).fetchone()
        con.close()
        check('W4b the left-over sign-in was cleared on opening (precondition)', cleared)
        check('W4b opened straight after the browser was closed: the guest is merged',
              reg.get('success') is True and reg['data'].get('guest_merge') == 'done'
              and row is not None and row[0] == reg['data'].get('user_id'),
              f'{json.dumps(reg.get("data"))} owner={row and row[0]}')
        ctx.close()

    if not ONLY or 'W5' in ONLY:
        first, second = new_account(), new_account()
        ctx = browser.new_context(viewport={'width': 390, 'height': 844}, locale='en-US')
        page1 = ctx.new_page()
        held = {'route': None}
        late = {'token': None}

        def hold_w5(route, request):
            if held['route'] is None:
                held['route'] = route
                return
            route.continue_()

        def on_response_w5(resp):
            if '/api/auth/login' in resp.url:
                try:
                    late['token'] = resp.json()['data']['session_token']
                except Exception:
                    pass
        page1.goto(BASE + '/login', wait_until='networkidle')
        page1.route('**/api/auth/login', hold_w5)
        page1.on('response', on_response_w5)
        page1.locator('#username').fill(first)
        page1.locator('#password').fill('secret123')
        page1.locator('button[type="submit"]').click()
        page1.wait_for_timeout(800)
        page2 = ctx.new_page()
        sign_in(page2, second)
        page2.wait_for_url(BASE + '/', timeout=15000)
        second_id = page2.evaluate("() => localStorage.getItem('user_id')")
        second_token = page2.evaluate("() => localStorage.getItem('session_token')")
        # every sign-out request fails for now (offline, server busy)
        ctx.route('**/api/auth/logout', lambda route, request: route.abort())
        held['route'].continue_()
        page1.wait_for_timeout(7000)
        key = f"login_revoke_pending:{late['token']}"
        pending = page1.evaluate(f"() => localStorage.getItem({json.dumps(key)})") == '1'
        still_valid = api('GET', '/api/auth/validate', headers={'X-Session-Token': late['token']}).get('valid') \
            if late['token'] else None
        check('W5 the late sign-in could not be revoked yet and is kept as pending (precondition)',
              late['token'] is not None and pending and still_valid is True, f'pending={pending} valid={still_valid}')
        # back online; the site is opened again
        ctx.unroute('**/api/auth/logout')
        page1.reload(wait_until='networkidle')
        page1.wait_for_timeout(2500)
        valid = api('GET', '/api/auth/validate', headers={'X-Session-Token': late['token']}).get('valid') \
            if late['token'] else None
        left = page1.evaluate(f"() => localStorage.getItem({json.dumps(key)})")
        now_id = page1.evaluate("() => localStorage.getItem('user_id')")
        now_token = page1.evaluate("() => localStorage.getItem('session_token')")
        cookie = {c['name']: c['value'] for c in ctx.cookies(BASE)}.get('session_token')
        second_valid = api('GET', '/api/auth/validate', headers={'X-Session-Token': second_token}).get('valid') \
            if second_token else None
        check('W5 opening the site again revokes it and clears the pending mark; the other tab stays signed in',
              valid is False and left is None and now_id == second_id and now_token == second_token
              and cookie == second_token and second_valid is True,
              f'valid={valid} left={left} now={now_id} second={second_id} cookie_is_second={cookie == second_token} '
              f'second_valid={second_valid}')
        ctx.close()

    if not ONLY or 'W6' in ONLY:
        first, second = new_account(), new_account()
        ctx = browser.new_context(viewport={'width': 390, 'height': 844}, locale='en-US')
        page = ctx.new_page()
        page.goto(BASE + '/login', wait_until='networkidle')
        page.locator('#username').fill(first)
        page.locator('#password').fill('secret123')
        page.locator('#remember').check()
        page.locator('button[type="submit"]').click()
        page.wait_for_url(BASE + '/', timeout=15000)
        first_id = page.evaluate("() => localStorage.getItem('user_id')")
        first_token = page.evaluate("() => localStorage.getItem('session_token')")
        # a mark that only clearing this sign-in on this device removes (clearLocalLogin, which also drops the account's
        # unsaved learning position): an old key no current page reads or writes
        page.evaluate("() => localStorage.setItem('currentWordId', 'w6')")
        # from now on the browser silently refuses the session cookie that marks "browser still open"
        ctx.add_init_script("""(() => {
            const desc = Object.getOwnPropertyDescriptor(Document.prototype, 'cookie');
            Object.defineProperty(Document.prototype, 'cookie', {
                configurable: true,
                get() { return desc.get.call(this); },
                set(v) {
                    const text = String(v);
                    if (text.startsWith('login_alive=') && !/Max-Age=0/i.test(text)) return;
                    desc.set.call(this, v);
                }
            });
        })();""")
        late = {'token': None}

        def on_response_w6(resp):
            if '/api/auth/login' in resp.url:
                try:
                    late['token'] = resp.json()['data']['session_token']
                except Exception:
                    pass
        page.on('response', on_response_w6)
        page.goto(BASE + '/login', wait_until='networkidle')
        open_form(page)
        page.locator('#username').fill(second)
        page.locator('#password').fill('secret123')
        page.locator('button[type="submit"]').click()
        page.wait_for_timeout(4000)
        now_id = page.evaluate("() => localStorage.getItem('user_id')")
        now_token = page.evaluate("() => localStorage.getItem('session_token')")
        new_valid = api('GET', '/api/auth/validate', headers={'X-Session-Token': late['token']}).get('valid') \
            if late['token'] else None
        check('W6 cookies refused: the sign-in that would end with the browser is refused and revoked, with a reason',
              page.url.endswith('/login') and page.get_by_text('blocking cookies').count() > 0 and new_valid is False,
              f'url={page.url} new_valid={new_valid}')
        first_valid = api('GET', '/api/auth/validate', headers={'X-Session-Token': first_token}).get('valid')
        not_cleared = page.evaluate("() => localStorage.getItem('currentWordId')") == 'w6'
        check('W6 the account already signed in is left as it was (not cleared on this device, valid on the server)',
              now_id == first_id and now_token == first_token and first_valid is True and not_cleared,
              f'now={now_id} first={first_id} first_valid={first_valid} not_cleared={not_cleared}')
        ctx.close()

    if not ONLY or 'W7' in ONLY:
        name = new_account()
        ctx = browser.new_context(viewport={'width': 390, 'height': 844}, locale='en-US', service_workers='block')
        page = ctx.new_page()
        sign_in(page, name)
        page.wait_for_url(BASE + '/', timeout=15000)
        token = page.evaluate("() => localStorage.getItem('session_token')")
        api('POST', '/api/auth/logout', headers={'X-Session-Token': token})
        held = {'validate': None, 'code': []}

        def hold_validate_w7(route, request):
            if held['validate'] is None:
                held['validate'] = route
                return
            route.continue_()

        def hold_code_w7(route, request):
            held['code'].append(route)
        ctx.route('**/api/auth/validate', hold_validate_w7)
        page.route(re.compile(r'/_next/static/chunks/pages/register-[^/]*\.js'), hold_code_w7)
        # the sign-in page opens with the (now expired) sign-in; its check is slow
        page.goto(BASE + '/login', wait_until='load')
        guest = page.evaluate("() => localStorage.getItem('learningSystem.guestId')")
        sid_w7 = 'w7-' + uuid.uuid4().hex[:12]
        api('POST', '/api/learning/session/start', {'sessionId': sid_w7, 'wordId': 1, 'sessionType': 'learning',
            'moduleType': 'word', 'startTime': '2026-01-01T10:00:00'}, headers={'X-Guest-Id': guest})
        page.wait_for_timeout(800)
        open_form(page)
        page.get_by_text('No account yet? Sign up').click()
        page.wait_for_timeout(500)
        if held['validate'] is not None:
            held['validate'].continue_()       # expired: dropped while the sign-up page is still loading
        page.wait_for_timeout(700)
        dropped = page.evaluate("() => localStorage.getItem('session_token')") is None
        for route in held['code']:
            route.continue_()
        page.unroute(re.compile(r'/_next/static/chunks/pages/register-[^/]*\.js'))
        page.wait_for_selector('#confirmPassword', timeout=15000)
        reg = sign_up(page, 'idchk_' + uuid.uuid4().hex[:8])
        check('W7 the expired sign-in was dropped before the sign-up page showed (precondition)',
              dropped and bool(held['code']) and page.url.endswith('/register'), f'code_held={len(held["code"])} url={page.url}')
        con = sqlite3.connect(DB)
        row = con.execute('select user_id from learning_session where session_id = ?', (sid_w7,)).fetchone()
        con.close()
        check('W7 sign-up started while signed in does not merge the browser guest (its learning stays the guest\'s)',
              reg.get('success') is True and reg['data'].get('guest_merge') == 'skipped'
              and row is not None and row[0] == guest, f'{json.dumps(reg.get("data"))} owner={row and row[0]} guest={guest}')
        ctx.close()

    if not ONLY or 'W8' in ONLY:
        name = new_account()
        ctx = browser.new_context(viewport={'width': 390, 'height': 844}, locale='en-US')
        page = ctx.new_page()
        sign_in(page, name)
        page.wait_for_url(BASE + '/', timeout=15000)
        page.wait_for_load_state('networkidle')
        token = page.evaluate("() => localStorage.getItem('session_token')")
        # on to the sign-in page within the site (no new opening check); the sign-in is then revoked elsewhere
        page.evaluate("() => window.next.router.push('/login')")
        page.wait_for_url(BASE + '/login')
        api('POST', '/api/auth/logout', headers={'X-Session-Token': token})
        page.wait_for_timeout(16000)
        calls = []
        page.on('request', lambda r: calls.append(r.url) if '/api/auth/validate' in r.url else None)
        page.evaluate("() => window.dispatchEvent(new Event('learning:login-check'))")
        page.wait_for_timeout(3000)
        kept = page.evaluate("() => localStorage.getItem('session_token')") == token
        check('W8 a rejected request on the sign-in page: checked, but the sign-in is not silently dropped there',
              len(calls) >= 1 and kept, f'validate calls={len(calls)} kept={kept}')
        ctx.close()

    if not ONLY or 'W9' in ONLY:
        first, second = new_account(), new_account()
        ctx = browser.new_context(viewport={'width': 390, 'height': 844}, locale='en-US')
        page = ctx.new_page()
        sign_in(page, first)
        page.wait_for_url(BASE + '/', timeout=15000)
        page.goto(BASE + '/settings', wait_until='networkidle')
        page.wait_for_timeout(600)
        account = page.get_by_role('region', name='Account')
        sign_out = account.get_by_role('button', name='Sign out', exact=True)
        shown = lambda name: account.locator('p', has_text='Signed in as').get_by_text(name, exact=True).count() == 1
        token = lambda pg: pg.evaluate("() => localStorage.getItem('session_token')")
        valid = lambda value: api('GET', '/api/auth/validate', headers={'X-Session-Token': value}).get('valid')
        first_token = token(page)
        ctx.route('**/api/auth/logout', lambda route, request: route.abort())
        sign_out.click()
        try:
            page.get_by_text('Couldn’t sign out').wait_for(timeout=20000)
            said = True
        except Exception:
            said = False
        check('W9 a sign-out that did not reach the server: says so, the account stays signed in, and it can be tried again',
              said and shown(first) and token(page) == first_token and valid(first_token) is True
              and sign_out.count() == 1 and sign_out.is_enabled(), f'said={said} shown={shown(first)}')
        ctx.unroute('**/api/auth/logout')
        # another tab signs in as someone else while Settings still shows the first account
        page2 = ctx.new_page()
        sign_in(page2, second)
        page2.wait_for_url(BASE + '/', timeout=15000)
        second_token = token(page2)
        dialog = page.get_by_role('alertdialog')
        try:
            dialog.wait_for(timeout=10000)
        except Exception:
            pass
        # the page underneath still shows the first account's "Sign out", which would now sign out the other tab's account
        out_of_reach = page.locator('section[aria-label="Account"] button', has_text='Sign out').evaluate("""row => {
            const box = row.getBoundingClientRect();
            const top = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
            return !row.contains(top) && row.closest('[inert]') !== null;
        }""")
        check('W9 another tab\'s account covers Settings: the old "Sign out" underneath is out of reach',
              dialog.count() == 1 and dialog.get_by_text(second).count() == 1 and out_of_reach
              and token(page) == second_token and valid(second_token) is True, f'dialog={dialog.count()} out_of_reach={out_of_reach}')
        dialog.get_by_role('button', name='Reload page').click()
        page.wait_for_load_state('networkidle')
        page.wait_for_timeout(600)
        check('W9 after the reload Settings shows the other tab\'s account, not the old one', shown(second) and not shown(first))
        sign_out.click()
        account.get_by_role('button', name='Sign in', exact=True).wait_for(timeout=15000)
        cookies = {c['name']: c['value'] for c in ctx.cookies(BASE)}
        check('W9 signing out there signs out that account and shows a guest',
              token(page) is None and valid(second_token) is False and not shown(second) and not cookies.get('session_token')
              and page.evaluate("() => localStorage.getItem('user_id')") is None, f'cookie={bool(cookies.get("session_token"))}')
        ctx.close()

    print(f"\n{sum(ok for _, ok in results)}/{len(results)} passed", flush=True)
    # nothing ran (a misspelt name on the command line) is not a pass. Exit without waiting for the browser to close:
    # recent Chrome versions sometimes hang there (it goes down together with the driver process)
    os._exit(0 if results and all(ok for _, ok in results) else 1)
