"""多设备学习位置的浏览器回归（PR #85）：保存带来源、顺序号和操作时刻，服务器按版本号和操作时刻判先后；
保存失败留在本机补传；第一次读取晚到不打断正在学的页面；注册并号后访客的旧位置不写回；后台补记按切走时刻算。
用法、前置准备见 tests/README.md「网页浏览器回归」。

  python3 tests/web/learning_position.py            # 全部场景（约 4 分钟）
  python3 tests/web/learning_position.py signup     # 只跑名字里含 signup 的场景
  python3 tests/web/learning_position.py --list     # 列出场景
"""
import json
import os
import sys
import time
import traceback

from playwright.sync_api import sync_playwright

from helpers import (BASE, GUEST_KEY, HIDE, MOBILE, PASSWORD, SHOW, STATE, account_button, current_identity,
                     guest_page, guest_state, local, login, new_user, ok, open_settings, open_sign_in_form,
                     open_word_page, other_identity, put_log, put_state, register, results, seed, server_state,
                     session_token, sign_out, sign_up_in_page, signed_in_as, skip_intro, to_phrases, unsent,
                     wait_until, word_ready)

HOUR = 3600_000
NOT_SIGNED_IN = '{"success": false, "error": "Not signed in"}'


def save_protocol(browser):
    """保存带 clientId、seq、actionAt（服务器时钟）；写入后的版本号存在本机，下一次保存（刷新之后也一样）作为 baseVersion 带上"""
    ctx, pg, guest = open_word_page(browser)
    log = put_log(ctx)
    to_phrases(pg)
    wait_until(pg, lambda: any(e['body'].get('module') == 'collocation' for e in log))
    first = next(e for e in log if e['body'].get('module') == 'collocation')
    b, resp = first['body'], first['resp'] or {}
    print('  first save', {k: b.get(k) for k in ('clientId', 'seq', 'actionAt', 'baseVersion')},
          'reply', {k: resp.get(k) for k in ('applied', 'conflict', 'version')})
    ok('carries clientId, seq and actionAt',
       isinstance(b.get('clientId'), str) and isinstance(b.get('seq'), int) and isinstance(b.get('actionAt'), int))
    ok('actionAt is on the server clock (within 5 s)', abs(b.get('actionAt', 0) - (resp.get('serverNow') or 0)) < 5000)
    ok('applied, with a version', resp.get('applied') is True and isinstance(resp.get('version'), int))
    version = resp.get('version')
    pg.wait_for_timeout(500)
    ok('the version is kept locally', (local(pg, guest) or {}).get('version') == version)
    pg.goto(BASE + '/sentence-learning')
    wait_until(pg, lambda: any(e['body'].get('module') == 'sentence' for e in log))
    second = next((e for e in log if e['body'].get('module') == 'sentence'), None)
    ok('the next save (after a reload) carries baseVersion', second is not None and second['body'].get('baseVersion') == version)
    ctx.close()


def slow_save_conflict(browser):
    """慢到的保存晚于另一台设备的新位置：不覆盖（冲突），正在学的页面留在自己的词上"""
    ctx, pg, guest = open_word_page(browser)
    log = put_log(ctx)
    held = []
    ctx.route(STATE, lambda route: held.append(route) if route.request.method == 'PUT' else route.continue_())
    to_phrases(pg)
    ok('the save is held', wait_until(pg, lambda: len(held) == 1))
    pg.wait_for_timeout(300)
    ok('another device writes a later position', put_state(pg, guest, 2, None, 'word'))
    held.pop().continue_()
    ctx.unroute(STATE)
    wait_until(pg, lambda: len(log) >= 1)
    resp = (log[0]['resp'] if log else None) or {}
    ok('not written, conflict', resp.get('applied') is False and resp.get('conflict') is True)
    srv = guest_state(pg, guest)
    ok("the server keeps the other device's word", srv.get('wordId') == 2 and srv.get('module') == 'word')
    pg.wait_for_timeout(800)
    ok('the page that is studying keeps its word and step',
       '/collocation-learning' in pg.url and (local(pg, guest) or {}).get('wordId') == 1)
    ctx.close()


def failed_save_retry(browser):
    """保存失败（网络）留在 localStorage，5 秒后补传"""
    ctx, pg, guest = open_word_page(browser)
    tries = {'n': 0}

    def fail_first(route):
        if route.request.method != 'PUT':
            return route.continue_()
        tries['n'] += 1
        if tries['n'] == 1:
            return route.abort()
        route.continue_()
    ctx.route(STATE, fail_first)
    to_phrases(pg)
    wait_until(pg, lambda: tries['n'] >= 1)
    pg.wait_for_timeout(500)
    kept = unsent(pg, guest)
    ok('kept in localStorage after the failure', len(kept) == 1 and kept[0]['value']['state']['module'] == 'collocation')
    pg.wait_for_timeout(2500)
    ok('not resent before the back-off', tries['n'] == 1)
    ok('resent after 5 s', wait_until(pg, lambda: tries['n'] == 2, 6000))
    pg.wait_for_timeout(800)
    ok('the server has it and the key is gone',
       guest_state(pg, guest).get('module') == 'collocation' and unsent(pg, guest) == [])
    ctx.close()


def resend_after_reload(browser):
    """一直没传上的保存，刷新后原样补传（同一个 clientId、seq、actionAt）"""
    ctx, pg, guest = open_word_page(browser)
    ctx.route(STATE, lambda route: route.abort() if route.request.method == 'PUT' else route.continue_())
    to_phrases(pg)
    pg.wait_for_timeout(2000)
    kept = unsent(pg, guest)
    ok('kept in localStorage', len(kept) == 1)
    origin = kept[0]['value']['origin'] if kept else {}
    ctx.unroute(STATE)
    log = put_log(ctx)
    pg.reload()
    wait_until(pg, lambda: any(e['body'].get('clientId') == origin.get('clientId') for e in log))
    resent = [e for e in log if e['body'].get('clientId') == origin.get('clientId')]
    ok('sent once more with the same clientId, seq and actionAt',
       len(resent) == 1 and resent[0]['body'].get('seq') == origin.get('seq')
       and resent[0]['body'].get('actionAt') == origin.get('actionAt'))
    pg.wait_for_timeout(800)
    ok('the server has it and the key is gone',
       guest_state(pg, guest).get('module') == 'collocation' and unsent(pg, guest) == [])
    ctx.close()


def two_tabs(browser):
    """同一浏览器的两个标签页，没传上的保存各存一个键，都补传"""
    ctx, a, guest = open_word_page(browser)
    ctx.route(STATE, lambda route: route.abort() if route.request.method == 'PUT' else route.continue_())
    b = ctx.new_page()
    b.goto(BASE + '/word-learning')
    word_ready(b)
    b.wait_for_timeout(2000)
    to_phrases(a)
    to_phrases(b)
    a.wait_for_timeout(2000)
    kept = unsent(a, guest)
    ok('one key per tab', len(kept) == 2 and len({k['value']['origin']['clientId'] for k in kept}) == 2)
    ctx.unroute(STATE)
    log = put_log(ctx)
    a.evaluate(HIDE); a.evaluate(SHOW)
    b.evaluate(HIDE); b.evaluate(SHOW)
    wait_until(a, lambda: len({e['body'].get('clientId') for e in log}) == 2, 8000)
    a.wait_for_timeout(800)
    ok('both sent, nothing left', len({e['body'].get('clientId') for e in log}) == 2 and unsent(a, guest) == [])
    ctx.close()


def late_first_fetch(browser):
    """练习页第一次读取晚到：晚 2 秒时等它、只取服务器上较新的词的题；晚 6 秒时先用本机的词，晚到的服务器位置不把页面带走"""
    for delay in (2000, 6000):
        ctx, pg, guest = guest_page(browser)
        seed(pg, guest, 1, '发生', 'exercise')
        put_state(pg, guest, 2, None, 'exercise')  # 另一台设备，更新
        fetched = []
        ctx.on('request', lambda r: fetched.append(r.url) if '/api/learning/word/' in r.url and '/exercises' in r.url else None)
        gets = []
        ctx.route(STATE, lambda route: gets.append(route) if route.request.method == 'GET' else route.continue_())
        pg.goto(BASE + '/exercise')
        wait_until(pg, lambda: len(gets) >= 1)
        pg.wait_for_timeout(delay)
        for r in gets:
            r.continue_()
        ctx.unroute(STATE)
        pg.wait_for_timeout(3000)
        words = [u.split('/api/learning/word/')[1].split('/')[0] for u in fetched]
        print(f'  late by {delay} ms: exercises fetched for words', words, 'local word', (local(pg, guest) or {}).get('wordId'))
        if delay == 2000:
            ok('late by 2 s: waited for the server, only the newer word was fetched', words == ['2'])
        else:
            ok('late by 6 s: went on with the local word, the late server word did not take it away',
               words == ['1'] and (local(pg, guest) or {}).get('wordId') == 1)
        ctx.close()


def save_401(browser):
    """保存回 401：不按定时器重试，页面回到前台时再发"""
    ctx, pg, guest = open_word_page(browser)
    tries = {'n': 0, 'deny': True}

    def deny(route):
        if route.request.method != 'PUT':
            return route.continue_()
        tries['n'] += 1
        if tries['deny']:
            return route.fulfill(status=401, content_type='application/json', body=NOT_SIGNED_IN)
        route.continue_()
    ctx.route(STATE, deny)
    to_phrases(pg)
    wait_until(pg, lambda: tries['n'] >= 1)
    pg.wait_for_timeout(12000)
    ok('not retried by a timer', tries['n'] == 1 and len(unsent(pg, guest)) == 1)
    tries['deny'] = False
    pg.evaluate(HIDE); pg.evaluate(SHOW)
    ok('sent again when back in front', wait_until(pg, lambda: tries['n'] == 2, 5000))
    pg.wait_for_timeout(800)
    ok('then the key is gone', unsent(pg, guest) == [])
    ctx.close()


def sign_out_clears(browser):
    """在设置页退出登录：删掉这个账号在本机没传上的保存，人回到访客"""
    ctx = browser.new_context(**MOBILE)
    pg = ctx.new_page()
    user = new_user()
    register(pg, user)
    login(pg, user, remember=True)
    pg.goto(BASE + '/')
    skip_intro(pg)
    account = current_identity(pg)
    seed(pg, account, 1, '发生', 'word')
    ctx.route(STATE, lambda route: route.abort() if route.request.method == 'PUT' else route.continue_())
    pg.goto(BASE + '/word-learning')
    word_ready(pg)
    pg.wait_for_timeout(2500)
    to_phrases(pg)
    pg.wait_for_timeout(1500)
    ok('the account has an unsent save', len(unsent(pg, account)) == 1)
    pg.goto(BASE + '/')
    skip_intro(pg)
    open_settings(pg)
    ok('settings shows the account, its save is still waiting',
       signed_in_as(pg, user).count() == 1 and len(unsent(pg, account)) == 1)
    account_button(pg, 'Sign out').click()
    account_button(pg, 'Sign in').wait_for(timeout=10000)
    pg.wait_for_timeout(1000)
    ok('removed on sign-out', unsent(pg, account) == [])
    ok('signed out to a guest, the account is not shown any more',
       current_identity(pg).startswith('guest_') and signed_in_as(pg, user).count() == 0 and session_token(pg) is None)
    ctx.close()


def identity_switch_first_fetch(browser):
    """第一次读取回来时另一个标签页换了这个浏览器的身份：先存着（不算读完），3 秒内换回来就采用（页面跟上服务器较新的词）"""
    ctx, pg, guest = guest_page(browser)
    ok('another device has word 2', put_state(pg, guest, 2, None, 'word'))
    seed(pg, guest, 1, '发生', 'word')
    held = []

    def hold_first_get(route):
        if route.request.method == 'GET' and not held:
            held.append(route)
            return
        route.continue_()
    ctx.route(STATE, hold_first_get)
    pg.goto(BASE + '/word-learning')
    ok('the first fetch is held', wait_until(pg, lambda: len(held) == 1))
    other = ctx.new_page()
    other.goto(BASE + '/api/stats')
    other.evaluate("(a) => localStorage.setItem(a[0], a[1])", [GUEST_KEY, other_identity(guest)])
    pg.wait_for_timeout(300)
    held[0].continue_()
    # 在 3 秒兜底之前换回来：页面还没开始用本机的词（过了兜底时间，晚到的第一次读取按设计不再带走正在学的页面）
    pg.wait_for_timeout(800)
    ok('while the identity is someone else, the page stays on the local word', (local(pg, guest) or {}).get('wordId') == 1)
    other.evaluate("(a) => localStorage.setItem(a[0], a[1])", [GUEST_KEY, guest])
    ok("switched back: the server's word is taken", wait_until(pg, lambda: (local(pg, guest) or {}).get('wordId') == 2, 8000))
    ctx.unroute(STATE)
    pg.wait_for_timeout(2000)
    ok('the server keeps word 2', guest_state(pg, guest).get('wordId') == 2)
    ctx.close()


def leftover_save_version(browser):
    """上次留下的保存在记新一步时补传成功：本机位置取它写入后的版本号（新一步来自另一个来源也一样）；新一步失败不把页面带回去"""
    ctx, pg, guest = guest_page(browser)
    ok('the server has word 1 (character step)', put_state(pg, guest, 1, '发生', 'character'))
    v0 = guest_state(pg, guest).get('version')
    last = '2026-12-20T10:00:00.000Z'
    seed(pg, guest, 1, '发生', 'word', when=last, extra={'version': v0})
    recorded = int(time.time() * 1000) - 60_000
    pg.evaluate("""(a) => localStorage.setItem('learningStateUnsynced:' + a[0] + ':last-run:3', JSON.stringify({
        state: { wordId: 1, word: '发生', module: 'word', vksLevel: null, recommendationId: null },
        localUpdated: a[1], origin: { recordedAt: a[2], clientId: 'last-run', seq: 3, baseVersion: a[3] } }))""",
                [guest, last, recorded, v0])
    log = put_log(ctx)
    plan = {'n': 0, 'held': []}

    def puts(route):
        if route.request.method != 'PUT':
            return route.continue_()
        body = json.loads(route.request.post_data or '{}')
        if body.get('clientId') == 'last-run':
            plan['n'] += 1
            # 旧保存失败两次（打开页面时一次，读取回来再发一次），页面随后采用读到的位置并记新的步骤；下一次退避重试先扣住
            if plan['n'] <= 2:
                return route.abort()
            plan['held'].append(route)
            return
        return route.abort()  # 新一步发不出去
    ctx.route(STATE, puts)
    pg.goto(BASE + '/word-learning')
    word_ready(pg)
    ok("the old save's retry is held", wait_until(pg, lambda: len(plan['held']) == 1, 25000))
    to_phrases(pg)
    pg.wait_for_timeout(300)
    plan['held'][0].continue_()
    wait_until(pg, lambda: any(e['body'].get('clientId') == 'last-run' and (e['resp'] or {}).get('applied') for e in log))
    written = next((e for e in log if e['body'].get('clientId') == 'last-run' and (e['resp'] or {}).get('applied')), None)
    v1 = ((written or {}).get('resp') or {}).get('version')
    ok('the old save is written', written is not None and isinstance(v1, int))
    pg.wait_for_timeout(3000)  # 新一步发出去又失败
    loc = local(pg, guest) or {}
    print('  local', {k: loc.get(k) for k in ('wordId', 'module', 'version')}, 'v0', v0, 'v1', v1)
    ok('the local position takes the written version', loc.get('version') == v1)
    ok('the page stays on the new step', loc.get('module') == 'collocation' and '/collocation-learning' in pg.url)
    ctx.unroute(STATE)
    ctx.close()


def fast_clock_leftover(browser):
    """留下的保存还没有操作时刻，页面时钟快一小时：等第一次读取（拿到时钟差）之后才发，操作时刻换算成服务器时钟"""
    ctx, pg, guest = guest_page(browser)
    ok('the server has word 1', put_state(pg, guest, 1, '发生', 'character'))
    real_now = int(time.time() * 1000)
    last = '2026-12-20T10:00:00.000Z'
    seed(pg, guest, 1, '发生', 'word', when=last)
    pg.evaluate("""(a) => localStorage.setItem('learningStateUnsynced:' + a[0] + ':old-tab:2', JSON.stringify({
        state: { wordId: 1, word: '发生', module: 'word', vksLevel: null, recommendationId: null },
        localUpdated: a[1], origin: { recordedAt: a[2], clientId: 'old-tab', seq: 2 } }))""",
                [guest, last, real_now + HOUR - 60_000])
    ctx.add_init_script("(() => { const real = Date.now.bind(Date); Date.now = () => real() + %d; })()" % HOUR)
    methods = []
    held = []

    def route(r):
        methods.append(r.request.method)
        if r.request.method == 'GET' and not held:
            held.append(r)
            return
        r.continue_()
    log = put_log(ctx)
    ctx.route(STATE, route)
    pg.goto(BASE + '/word-learning')
    ok('the first fetch is held', wait_until(pg, lambda: len(held) == 1))
    pg.wait_for_timeout(2000)
    ok('nothing is sent before the clock offset is known', methods.count('PUT') == 0)
    held[0].continue_()
    ok('sent after the fetch', wait_until(pg, lambda: any(e['body'].get('clientId') == 'old-tab' for e in log)))
    sent = next((e for e in log if e['body'].get('clientId') == 'old-tab'), {'body': {}})['body']
    print('  actionAt - (real now - 60 s) =', sent.get('actionAt', 0) - (real_now - 60_000), 'ms')
    ok('its action time is on the server clock', abs(sent.get('actionAt', 0) - (real_now - 60_000)) < 10_000)
    ctx.unroute(STATE)
    ctx.close()


def signup_leftover_save(browser):
    """注册把访客的进度并进新账号：访客之前留下、之后才发出的保存，不把并走的访客位置写回来"""
    ctx, pg, guest = guest_page(browser)
    ok('the guest has a position on the server', put_state(pg, guest, 3, None, 'word'))
    pg.evaluate("""(a) => localStorage.setItem('learningStateUnsynced:' + a + ':old-tab:5', JSON.stringify({
        state: { wordId: 4, word: null, module: 'word', vksLevel: null, recommendationId: null },
        localUpdated: '2026-12-20T10:00:00.000Z', origin: { recordedAt: Date.now() - 60000, clientId: 'old-tab', seq: 5 } }))""",
                guest)
    ctx.route(STATE, lambda r: r.abort() if r.request.method == 'PUT' else r.continue_())  # 留下的保存发不出去
    pg.goto(BASE + '/register')
    pg.wait_for_timeout(2500)
    ok('the leftover save is still waiting', len(unsent(pg, guest)) == 1)
    sign_up_in_page(pg, new_user())
    ok('signed up (the guest position is merged)', wait_until(pg, lambda: guest_state(pg, guest).get('wordId') is None, 15000))
    # 退出账号、网络恢复后（这个访客的页面再打开），留下的保存发出去
    sign_out(pg)
    log = put_log(ctx)  # 先记再放开：放开的那一瞬间就可能发出去
    ctx.unroute(STATE)
    pg.goto(BASE + '/')
    ok('the leftover save is sent', wait_until(pg, lambda: any(e['body'].get('clientId') == 'old-tab' for e in log), 15000))
    pg.wait_for_timeout(1000)
    ok('the merged guest position is not brought back', guest_state(pg, guest).get('wordId') is None)
    ctx.close()


def identity_switch_no_save(browser):
    """另一个标签页换了这个浏览器的身份期间，页面加载完不产生学习位置的保存（否则换回来后会带着新时刻发出去）"""
    ctx, pg, guest = open_word_page(browser)
    log = put_log(ctx)
    other = ctx.new_page()
    other.goto(BASE + '/api/stats')
    other.evaluate("(a) => localStorage.setItem(a[0], a[1])", [GUEST_KEY, other_identity(guest)])
    pg.wait_for_timeout(300)
    # 访客编号换了（别的标签页删掉了访客的数据）：盖上提示，手点不到下面的页面
    told = pg.get_by_text('Learning data deleted in another tab')
    ok('the page says its guest was replaced', told.count() == 1)
    # 短语页在身份是别人的时候加载完、记下这一步：点的那一下和换身份挤在一起时，提示盖上之前就已经点了
    pg.get_by_role('button', name='Phrases', exact=False, include_hidden=True).first.dispatch_event('click')
    pg.wait_for_url('**/collocation-learning*')
    pg.wait_for_timeout(2500)
    other.evaluate("(a) => localStorage.setItem(a[0], a[1])", [GUEST_KEY, guest])
    pg.wait_for_timeout(3000)
    ok('the notice goes away when the guest is back', told.count() == 0)
    sent = [e['body'].get('module') for e in log]
    print('  PUTs after the switch back:', sent)
    ok('no save is created while the identity is someone else', 'collocation' not in sent)
    ok('the server does not get the step recorded behind the switched identity', guest_state(pg, guest).get('module') != 'collocation')
    ctx.close()


def signup_tombstone(browser):
    """访客注册后（位置并进账号，访客名下留一条清空了位置、版本号更新的记录）：访客的页面清掉本机旧位置，不显示、不写回；
    直接打开这个访客的学习页、练习页也一样，回首页，不取默认词的题、不建计时会话"""
    ctx, pg, guest = guest_page(browser)
    ok('the guest has word 3 on the server', put_state(pg, guest, 3, None, 'word'))
    v = guest_state(pg, guest).get('version')
    seed(pg, guest, 3, None, 'word', extra={'version': v})
    log = put_log(ctx)
    pg.goto(BASE + '/register')
    pg.wait_for_timeout(1500)
    sign_up_in_page(pg, new_user())
    ok('signed up (the guest position is merged)', wait_until(pg, lambda: guest_state(pg, guest).get('wordId') is None, 15000))
    tomb = guest_state(pg, guest)
    print('  tombstone version', tomb.get('version'), '> before', v)
    sign_out(pg)
    pg.goto(BASE + '/')
    ok("the guest's local position is cleared", wait_until(pg, lambda: (local(pg, guest) or {}).get('wordId') is None, 8000))
    ok('it now follows the tombstone version', (local(pg, guest) or {}).get('version') == tomb.get('version'))
    pg.wait_for_timeout(1500)
    ok('nothing writes word 3 back', not any(e['body'].get('wordId') == 3 for e in log))
    ok('the server keeps the empty guest position', guest_state(pg, guest).get('wordId') is None)

    # 旧的本机位置又出现（比如另一个标签页写回来），马上打开这个访客的学习页
    seed(pg, guest, 3, None, 'word', extra={'version': v})
    reqs = []
    # 读词本身的数据可以；不该有默认词的题、计时会话
    pg.on('request', lambda r: reqs.append(r.url) if ('/api/learning/word/1/' in r.url
                                                      or '/api/learning/session/start' in r.url) else None)
    pg.goto(BASE + '/word-learning')
    pg.wait_for_timeout(5000)
    ok('word page: no timing session on the way home', reqs == [])
    ok('word page: goes home (no learning word left)', pg.url.rstrip('/') == BASE)
    ok('word page: nothing writes word 3 back', not any(e['body'].get('wordId') == 3 for e in log))
    ok('word page: the server keeps the empty guest position', guest_state(pg, guest).get('wordId') is None)

    seed(pg, guest, 3, None, 'exercise', extra={'version': v})
    reqs.clear()
    pg.goto(BASE + '/exercise')
    pg.wait_for_timeout(5000)
    print('  practice page: url', pg.url, 'requests', reqs)
    ok('practice page: goes home without questions for the default word', pg.url.rstrip('/') == BASE and reqs == [])
    ok('practice page: nothing writes word 3 back', not any(e['body'].get('wordId') == 3 for e in log))
    ctx.close()


def never_written_keeps_local(browser):
    """服务器上从没写过（版本 0）的访客，本机位置保留"""
    ctx, pg, guest = guest_page(browser)
    seed(pg, guest, 5, None, 'word')
    pg.goto(BASE + '/')
    pg.wait_for_timeout(3000)
    st = guest_state(pg, guest)
    print('  server', st.get('wordId'), st.get('version'), 'local', local(pg, guest))
    ok('the local word 5 stays', (local(pg, guest) or {}).get('wordId') == 5)
    ctx.close()


def background_step(browser):
    """页面在后台时才记下的一步（数据在用户切走后才回来）按切走那一刻算，不覆盖用户离开后另一台设备保存的位置"""
    ctx, pg, guest = open_word_page(browser)
    ok('the page is on word 1', (local(pg, guest) or {}).get('wordId') == 1)
    held = []
    ctx.route('**/word/1**', lambda route: held.append(route) if route.request.method == 'GET' else route.continue_())
    log = put_log(ctx)
    to_phrases(pg)
    ok('the phrases page waits for the word data', wait_until(pg, lambda: len(held) >= 1, 8000))
    pg.wait_for_timeout(500)
    pg.evaluate(HIDE)
    pg.wait_for_timeout(2000)
    ok('another device saves word 7 after the user left', put_state(pg, guest, 7, None, 'word'))
    pg.wait_for_timeout(500)
    for r in held:
        r.continue_()
    ctx.unroute('**/word/1**')
    ok('the background step is sent', wait_until(pg, lambda: any(e['body'].get('module') == 'collocation' for e in log), 10000))
    pg.wait_for_timeout(1500)
    ok("the other device's word 7 is kept on the server", guest_state(pg, guest).get('wordId') == 7)
    ctx.close()


def relogin_401(browser):
    """同一个标签页用同一账号重新登录（不刷新，自己写的存储不触发 storage 事件）时有保存在途，回 401 后马上重发：
    (a) 401 到达前新登录已经存好（保存发出时的凭证已变）；(b) 先到 401，再重新登录（登录通知放行被拦下的保存）"""
    def relogin_in_tab(pg, user):
        pg.evaluate("window.next.router.push('/login')")
        pg.wait_for_url('**/login', timeout=15000)
        open_sign_in_form(pg)
        pg.fill('#username', user)
        pg.fill('#password', PASSWORD)
        pg.get_by_role('button', name='Sign in', exact=True).last.click()
        pg.wait_for_url(lambda u: not u.endswith('/login'), timeout=15000)

    for order in ('login-first', '401-first'):
        ctx = browser.new_context(**MOBILE)
        pg = ctx.new_page()
        user = new_user()
        register(pg, user)
        login(pg, user, remember=True)
        account = current_identity(pg)
        seed(pg, account, 1, '发生', 'word')
        pg.goto(BASE + '/word-learning')
        word_ready(pg)
        pg.wait_for_timeout(2500)
        state = {'held': [], 'n': 0}

        def handler(route):
            if route.request.method != 'PUT':
                return route.continue_()
            state['n'] += 1
            if state['n'] == 1:
                state['held'].append(route)
                return
            route.continue_()
        ctx.route(STATE, handler)
        to_phrases(pg)
        ok(f'{order}: the save is in flight', wait_until(pg, lambda: len(state['held']) == 1, 8000))
        token_before = session_token(pg)
        if order == 'login-first':
            relogin_in_tab(pg, user)
            token_after = session_token(pg)
            ok(f'{order}: signed in again (new token)', token_after and token_after != token_before)
            state['held'][0].fulfill(status=401, content_type='application/json', body=NOT_SIGNED_IN)
        else:
            state['held'][0].fulfill(status=401, content_type='application/json', body=NOT_SIGNED_IN)
            pg.wait_for_timeout(1500)
            ok(f'{order}: blocked after the 401 (not retried by a timer)', state['n'] == 1)
            relogin_in_tab(pg, user)
        ok(f'{order}: sent again right away', wait_until(pg, lambda: state['n'] >= 2, 4000))
        pg.wait_for_timeout(1000)
        st = server_state(pg, account, {'X-Session-Token': session_token(pg)})
        ok(f'{order}: the phrases step is on the server', st.get('module') == 'collocation')
        ctx.close()


SCENARIOS = [save_protocol, slow_save_conflict, failed_save_retry, resend_after_reload, two_tabs, late_first_fetch,
             save_401, sign_out_clears, identity_switch_first_fetch, leftover_save_version, fast_clock_leftover,
             signup_leftover_save, identity_switch_no_save, signup_tombstone, never_written_keeps_local,
             background_step, relogin_401]


def main(argv):
    if '--list' in argv:
        for s in SCENARIOS:
            print(f'{s.__name__}: {s.__doc__.splitlines()[0]}')
        return 0
    wanted = [a for a in argv if not a.startswith('-')]
    chosen = [s for s in SCENARIOS if not wanted or any(w in s.__name__ for w in wanted)]
    if not chosen:
        print('no scenario matches', wanted, file=sys.stderr)
        return 2
    errors = []
    with sync_playwright() as p:
        browser = p.chromium.launch(channel='chrome')
        probe = browser.new_page()
        try:
            stats = probe.goto(BASE + '/api/stats', timeout=10000)
            assert stats and stats.ok, stats and stats.status
        except Exception as e:
            print(f'cannot open {BASE}/api/stats: {e!r}. Start the backend and the built frontend first (tests/README.md).',
                  file=sys.stderr)
            return 2
        finally:
            probe.context.close()
        for s in chosen:
            print(f'== {s.__name__}', flush=True)
            try:
                s(browser)
            except Exception:
                errors.append(s.__name__)
                ok(f'{s.__name__}: finished without an error', False)
                traceback.print_exc()
            # 出错时场景里开的浏览器环境没关：关掉，下一个场景从干净的状态开始
            for c in list(browser.contexts):
                c.close()
        failed = [n for n, c in results if not c]
        print(f'\n{len(results) - len(failed)}/{len(results)} passed' + (f'; errors in {errors}' if errors else ''), flush=True)
        # 不等浏览器关完：新版 Chrome 关闭时有时会一直挂着（它随驱动进程一起关）
        os._exit(1 if failed else 0)


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
