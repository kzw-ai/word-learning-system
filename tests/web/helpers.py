"""网页浏览器回归测试的公用函数（playwright，系统 Chrome 无头）。用法、前置准备见 tests/README.md「网页浏览器回归」。

前端地址取环境变量 WEB_BASE，默认 http://127.0.0.1:3100。"""
import json
import os
import random
import string
import time

BASE = os.environ.get('WEB_BASE', 'http://127.0.0.1:3100').rstrip('/')
PASSWORD = 'Passw0rd!x'
MOBILE = dict(viewport={'width': 390, 'height': 844}, is_mobile=True, has_touch=True)
STATE = '**/api/users/*/learning-state'
GUEST_KEY = 'learningSystem.guestId'

# 页面切到后台、回到前台（无头浏览器不会自己发 visibilitychange）
HIDE = """() => { Object.defineProperty(document, 'visibilityState', { get: () => 'hidden', configurable: true });
                  document.dispatchEvent(new Event('visibilitychange')); }"""
SHOW = """() => { Object.defineProperty(document, 'visibilityState', { get: () => 'visible', configurable: true });
                  document.dispatchEvent(new Event('visibilitychange')); }"""

results = []


def ok(name, cond):
    results.append((name, bool(cond)))
    print(('PASS ' if cond else 'FAIL ') + name, flush=True)
    return bool(cond)


def wait_until(page, cond, limit=15000):
    end = time.time() + limit / 1000
    while time.time() < end:
        if cond():
            return True
        page.wait_for_timeout(200)
    return cond()


def skip_intro(page):
    page.wait_for_timeout(1200)
    if page.get_by_role('button', name='Skip').is_visible():
        page.get_by_role('button', name='Skip').click()
        page.wait_for_timeout(400)


def new_user():
    return 'qa_' + ''.join(random.choices(string.ascii_lowercase + string.digits, k=8))


def register(page, user):
    r = page.request.post(BASE + '/api/auth/register',
                          data={'username': user, 'password': PASSWORD})
    assert r.ok, r.text()


def open_sign_in_form(page):
    """登录页上露出登录表单：已经登录着的人看到的是账号页，要点一下"""
    form = page.locator('#username')
    other = page.get_by_role('button', name='Sign in to a different account')
    form.or_(other).first.wait_for()
    page.wait_for_timeout(300)
    if other.count():
        other.click()
        page.wait_for_timeout(600)   # 离上一次点按不到半秒、这之后才出现的按钮不收点击（防连点两下），脚本按得比人快


def sign_out(page):
    """在账号页退出：回到注册、登录之前的那个访客"""
    page.goto(BASE + '/login')
    page.get_by_role('button', name='Sign out').click()
    page.locator('#username').wait_for(timeout=15000)


def login(page, user, remember):
    page.goto(BASE + '/login')
    open_sign_in_form(page)
    page.fill('#username', user)
    page.fill('#password', PASSWORD)
    if remember:
        page.locator('#remember').check()
    page.get_by_role('button', name='Sign in', exact=True).last.click()
    page.wait_for_url(lambda u: not u.endswith('/login'), timeout=15000)


def sign_up_in_page(page, user):
    """在注册页填表注册（访客的学习记录会并进新账号，注册完就登录着新账号）"""
    page.fill('#username', user)
    page.fill('#password', PASSWORD)
    page.fill('#confirmPassword', PASSWORD)
    page.locator('button[type="submit"]').click()


def account_button(page, user):
    return page.get_by_role('button', name=f'Account: {user}')


def current_identity(page):
    return page.evaluate("localStorage.getItem('session_token') ? localStorage.getItem('user_id')"
                         " : localStorage.getItem('learningSystem.guestId')")


def session_token(page):
    return page.evaluate("localStorage.getItem('session_token') || sessionStorage.getItem('session_token')")


def guest_page(browser):
    """新的访客：手机尺寸的新浏览器环境，打开首页、跳过新手引导"""
    ctx = browser.new_context(**MOBILE)
    page = ctx.new_page()
    page.goto(BASE + '/')
    skip_intro(page)
    return ctx, page, current_identity(page)


# ---------- 学习位置 ----------

def seed(page, owner, word_id, word, module, when='2020-01-01T00:00:00.000Z', extra=None):
    """直接写本机的学习位置（learningSession:<身份>）。
    先等当前页面自己那次读取回来（写进本机的位置带 version）：不然它晚一步到，会把这里写的盖掉"""
    if current_identity(page) == owner:
        wait_until(page, lambda: (local(page, owner) or {}).get('version') is not None, 3000)
    data = {'wordId': word_id, 'word': word, 'module': module, 'lastUpdated': when, **(extra or {})}
    page.evaluate("(a) => localStorage.setItem('learningSession:' + a[0], JSON.stringify(a[1]))", [owner, data])


def local(page, owner):
    v = page.evaluate("(g) => localStorage.getItem('learningSession:' + g)", owner)
    return json.loads(v) if v else None


def put_state(page, owner, word_id, word, module):
    """模拟另一台设备（访客身份）直接向服务器保存学习位置"""
    r = page.request.put(BASE + f'/api/users/{owner}/learning-state', headers={'X-Guest-Id': owner},
                         data={'wordId': word_id, 'word': word, 'module': module, 'vksLevel': None, 'recommendationId': None})
    return r.ok


def server_state(page, owner, headers):
    r = page.request.get(BASE + f'/api/users/{owner}/learning-state', headers=headers).json()
    return r.get('data') or {}


def guest_state(page, guest):
    return server_state(page, guest, {'X-Guest-Id': guest})


def unsent(page, owner):
    """本机还没传上去的保存（learningStateUnsynced:<身份>:<来源>:<序号>）"""
    return page.evaluate("""(o) => Object.keys(localStorage).filter(k => k.startsWith('learningStateUnsynced:' + o + ':'))
                              .map(k => ({ key: k, value: JSON.parse(localStorage.getItem(k)) }))""", owner)


def put_log(ctx):
    """记下之后每个学习位置保存的请求体、状态码和回复"""
    log = []

    def on_response(resp):
        req = resp.request
        if req.method == 'PUT' and '/learning-state' in req.url:
            try:
                body = resp.json()
            except Exception:
                body = None
            log.append({'body': json.loads(req.post_data or '{}'), 'status': resp.status, 'resp': body})
    ctx.on('response', on_response)
    return log


def word_ready(page):
    page.get_by_role('button', name='Phrases', exact=False).first.wait_for(timeout=15000)


def open_word_page(browser, ctx=None):
    """访客在词 1（发生）的词学习页上，页面已经读完服务器位置"""
    if ctx is None:
        ctx, page, guest = guest_page(browser)
    else:
        page = ctx.new_page()
        page.goto(BASE + '/')
        skip_intro(page)
        guest = current_identity(page)
    seed(page, guest, 1, '发生', 'word')
    page.goto(BASE + '/word-learning')
    word_ready(page)
    page.wait_for_timeout(2500)
    return ctx, page, guest


def to_phrases(page):
    page.get_by_role('button', name='Phrases', exact=False).first.click()
    page.wait_for_url('**/collocation-learning', timeout=15000)


def other_identity(guest):
    """和 guest 只差最后一个字符的访客身份（模拟另一个标签页换了这个浏览器的身份）"""
    return guest[:-1] + ('A' if guest[-1] != 'A' else 'B')
