#!/usr/bin/env python3
"""没注册的人在网页上删掉自己的学习数据：断网和服务器出错时什么都不动、焦点还在按钮上；删好以后焦点移到结果、标签页标题跟着换，
服务器和本机都没有了，别的标签页有提示，返回时看不到上一个访客的数据；删账号同样。

前置同 tests/README.md「网页浏览器回归」。前端地址取 WEB_BASE（默认 http://127.0.0.1:3100），数据库副本取 WEB_DB（默认 /tmp/webtests.db）。
  python3 tests/web/delete_data.py            全部
  python3 tests/web/delete_data.py back       只跑名字里含 back 的
"""
import http.server
import os
import sqlite3
import sys
import threading
import time
import traceback

from playwright.sync_api import sync_playwright

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from helpers import BASE, MOBILE, PASSWORD, new_user, ok, register, results  # noqa: E402

DB = os.environ.get('WEB_DB', '/tmp/webtests.db')
FOCUSED = "() => { const e = document.activeElement; return e === document.body ? 'body' : (e.innerText || e.tagName).trim().split('\\n')[0]; }"


def rows(user_id):
    conn = sqlite3.connect(f'file:{DB}?mode=ro', uri=True)
    try:
        total = 0
        for (table,) in conn.execute("SELECT name FROM sqlite_master WHERE type = 'table'").fetchall():
            if 'user_id' in {row[1] for row in conn.execute(f'PRAGMA table_info({table})')}:
                total += conn.execute(f'SELECT COUNT(*) FROM {table} WHERE user_id = ?', (user_id,)).fetchone()[0]
        return total
    finally:
        conn.close()


def studied_guest(browser):
    """学过几个词的访客，停在设置页"""
    ctx = browser.new_context(**MOBILE)
    page = ctx.new_page()
    page.goto(BASE + '/settings')
    page.get_by_role('button', name='Delete my learning data').wait_for()
    guest = page.evaluate("localStorage.getItem('learningSystem.guestId')")
    page.evaluate("localStorage.setItem('learningSystem.onboardingSeen', '1')")
    conn = sqlite3.connect(DB, timeout=30)
    words = [row[0] for row in conn.execute('SELECT id FROM word WHERE hsk_level = 4 ORDER BY id LIMIT 3')]
    conn.executemany("INSERT INTO user_progress (user_id, word_id, mastery_level, review_count, total_study_time_seconds, total_sessions,"
                     " last_studied, first_studied) VALUES (?, ?, 0.5, 1, 600, 1, datetime('now'), datetime('now'))",
                     [(guest, word) for word in words])
    conn.commit()
    conn.close()
    return ctx, page, guest


def open_confirm(page):
    page.goto(BASE + '/delete-data')
    button = page.get_by_role('button', name='Delete permanently')
    button.wait_for()
    page.wait_for_timeout(700)   # 刚出现的半秒里不收点击
    return button


def failure_keeps_everything(browser):
    ctx, page, guest = studied_guest(browser)
    before = rows(guest)
    button = open_confirm(page)
    for name, block in (('offline', lambda r: r.abort()),
                        ('server busy', lambda r: r.fulfill(status=503, content_type='application/json', body='{"success": false}'))):
        page.route('**/api/guest/delete', block)
        button.focus()
        page.keyboard.press('Enter')
        page.get_by_role('alert').filter(has_text='try again').wait_for()
        page.wait_for_timeout(200)
        ok(f'{name}: the button has the focus again', page.evaluate(FOCUSED) == 'Delete permanently')
        ok(f'{name}: nothing was deleted', rows(guest) == before and page.evaluate("localStorage.getItem('learningSystem.guestId')") == guest)
        page.unroute('**/api/guest/delete')
    page.keyboard.press('Enter')
    page.get_by_role('heading', name='Learning data deleted').wait_for()
    ok('pressing again from there deletes it', rows(guest) == 0)
    ctx.close()


def success_is_announced(browser):
    ctx, page, guest = studied_guest(browser)
    other = ctx.new_page()
    other.goto(BASE + '/settings')
    other.get_by_role('button', name='Delete my learning data').wait_for()
    page.bring_to_front()
    button = open_confirm(page)
    button.focus()
    page.keyboard.press('Enter')
    page.get_by_role('heading', name='Learning data deleted').wait_for()
    page.wait_for_timeout(300)
    ok('the focus is on the result', page.evaluate(FOCUSED) == 'Learning data deleted')
    ok('the tab says so too', page.title() == 'Learning data deleted · Zici')
    ok('nothing is left on the server', rows(guest) == 0)
    ok('nothing is left in this browser', guest not in page.evaluate('JSON.stringify([...Object.entries(localStorage), ...Object.entries(sessionStorage)])'))
    ok('the other tab is told', other.get_by_text('Learning data deleted in another tab').count() == 1)
    ctx.close()


class SlowImage(http.server.BaseHTTPRequestHandler):
    """两秒才回的图片：页面的 load 等着它"""
    def do_GET(self):
        time.sleep(2)
        self.send_response(204)
        self.end_headers()

    def log_message(self, *args):
        pass


def going_back_shows_nothing_old(playwright):
    """返回时页面从头加载、还没加载完接口就发出去了：浏览器会拿历史里留着的响应。网址都是 /me/，留着的是上一个访客的。
    往返缓存关掉（代替隔久了被清掉），每页塞一张慢的图片（代替网慢）；不用 page.route，拦了请求浏览器就不用缓存了"""
    slow = http.server.ThreadingHTTPServer(('127.0.0.1', 0), SlowImage)
    threading.Thread(target=slow.serve_forever, daemon=True).start()
    browser = playwright.chromium.launch(channel='chrome', args=['--disable-features=BackForwardCache'])
    try:
        ctx, page, guest = studied_guest(browser)
        page.add_init_script("""new MutationObserver((_, o) => { if (document.body) { o.disconnect(); const i = new Image();
            i.src = 'http://127.0.0.1:%d/' + Math.random(); document.body.appendChild(i); } }).observe(document, { childList: true, subtree: true })"""
                             % slow.server_port)
        page.goto(BASE + '/learning-dashboard')
        page.wait_for_timeout(500)
        words = "() => fetch('/api/analytics/user/me/dashboard', { headers: { 'X-Guest-Id': localStorage.getItem('learningSystem.guestId') } }).then(r => r.json()).then(b => b.data.overallProgress.studiedWords)"
        ok('(before) the guest has studied words', page.evaluate(words) == 3)
        page.goto(BASE + '/settings')
        open_confirm(page).click()
        page.get_by_role('heading', name='Learning data deleted').wait_for()
        # 在页面里读响应：往回走两页，前一页的响应到这里已经被浏览器丢掉，从外面读会报错
        page.add_init_script("""window.__shown = []; const real = window.fetch;
            window.fetch = async (...args) => { const r = await real(...args); if (r.url.includes('/dashboard?')) r.clone().json().then(b => window.__shown.push(b.data.overallProgress.studiedWords)); return r; };""")
        page.go_back(), page.go_back()
        page.wait_for_url('**/learning-dashboard')
        page.wait_for_timeout(3500)
        shown = page.evaluate('() => window.__shown')
        ok('back on the dashboard: it answers for the new guest', len(shown) > 0 and not any(shown))
        if any(shown):
            print('  shown:', shown)
        ctx.close()
    finally:
        browser.close()
        slow.shutdown()


def account(browser):
    ctx = browser.new_context(**MOBILE)
    page = ctx.new_page()
    user = new_user()
    register(page, user)
    login = page.request.post(BASE + '/api/auth/login', data={'username': user, 'password': PASSWORD}).json()['data']
    page.goto(BASE + '/privacy')
    page.evaluate("d => ['session_token', 'user_id', 'username'].forEach(k => localStorage.setItem(k, d[k]))", login)
    page.goto(BASE + '/delete-data')
    page.get_by_role('heading', name='You’re signed in').wait_for()
    ok('signed in: the guest page sends to the account', page.get_by_role('button', name='Delete permanently').count() == 0)
    page.goto(BASE + '/login#delete-account')
    button = page.get_by_role('button', name='Delete permanently')
    button.wait_for()
    page.wait_for_timeout(700)
    page.route('**/api/auth/account/delete', lambda r: r.abort())
    button.focus()
    page.keyboard.press('Enter')
    page.get_by_role('alert').filter(has_text='connect').wait_for()
    page.wait_for_timeout(200)
    ok('account, offline: the button has the focus again', page.evaluate(FOCUSED) == 'Delete permanently')
    page.unroute('**/api/auth/account/delete')
    page.keyboard.press('Enter')
    page.get_by_role('heading', name='Account deleted').wait_for()
    page.wait_for_timeout(300)
    ok('account: the focus is on the result', page.evaluate(FOCUSED) == 'Account deleted')
    ok('account: nothing is left on the server', rows(login['user_id']) == 0)
    ctx.close()


def main():
    wanted = sys.argv[1:]
    scenarios = [failure_keeps_everything, success_is_announced, account, going_back_shows_nothing_old]
    with sync_playwright() as p:
        browser = p.chromium.launch(channel='chrome')
        for scenario in scenarios:
            if wanted and not any(w in scenario.__name__ for w in wanted):
                continue
            print('==', scenario.__name__, flush=True)
            try:
                scenario(p if scenario is going_back_shows_nothing_old else browser)
            except Exception:
                traceback.print_exc()
                ok(f'{scenario.__name__}: finished without an error', False)
        browser.close()
    passed = sum(1 for _, good in results if good)
    print(f'\n{passed}/{len(results)} passed')
    sys.exit(0 if passed == len(results) else 1)


if __name__ == '__main__':
    main()
