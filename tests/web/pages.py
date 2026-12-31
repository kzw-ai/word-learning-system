"""各页面的浏览器回归：首页、今日复习、看板放久和过夜后重取；辨析页离开前提醒、题目更新后重新加载；
同屏只响一个发音；没有学习词时给提示；自评页换地址参数。用法、前置准备见 tests/README.md「网页浏览器回归」。

  python3 tests/web/pages.py                 # 全部，最后一行应为 N/N passed，退出码 0
  python3 tests/web/pages.py --list          # 列出场景
  python3 tests/web/pages.py quiz audio      # 只跑名字里含 quiz 或 audio 的场景

「过夜」用 playwright 的 page.clock 把页面里的时间拨到第二天；到期列表、推荐、统计由脚本拦截后给出，不依赖服务器时间。
"""
import json
import os
import re
import sqlite3
import struct
import sys
import traceback

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from playwright.sync_api import sync_playwright  # noqa: E402

from helpers import BASE, HIDE, SHOW, guest_page, local, ok, results, seed, wait_until  # noqa: E402

DB = os.environ.get('WEB_DB', '/tmp/webtests.db')
DAY = '24:00:00'
OK = {'status': 200, 'content_type': 'application/json'}
# 一秒静音的 WAV（8 kHz，8 位，单声道）
SILENCE = b'RIFF' + struct.pack('<I', 36 + 8000) + b'WAVEfmt ' + struct.pack('<IHHIIHH', 16, 1, 1, 8000, 8000, 1, 8) \
    + b'data' + struct.pack('<I', 8000) + b'\x80' * 8000

# 「今天」清早 4 点才换（同 src/lib/reviewRound/plan.ts 的 studyDay）：半夜跑这些测试也对得上
TODAY = "new Date(new Date().setHours(new Date().getHours() - 4)).toLocaleDateString('sv')"


def review(word_id, word):
    return {'word_id': word_id, 'word': word, 'pinyin': 'x', 'mastery_level': 0.4, 'days_overdue': 0, 'review_count': 1,
            'priority_score': 1, 'recommended_module': 'word', 'reviews_remaining': 1, 'review_types': ['definition']}


def serve(page, pattern, answers):
    """拦下这个地址，按 answers['now'] 回答（dict：200 加这个 JSON；数字：这个状态码），记下请求了几次"""
    answers.setdefault('count', 0)

    def handle(route):
        answers['count'] += 1
        now = answers['now']
        if isinstance(now, int):
            route.fulfill(status=now, content_type='application/json', body='{"success": false, "error": "The service is unavailable"}')
        else:
            route.fulfill(**OK, body=json.dumps(now))
    page.route(pattern, handle)
    return answers


def due(page, items):
    return serve(page, '**/api/review/user/*/due*', {'now': {'success': True, 'data': items}})


def stats(page, studied=3, reviewed=5):
    return serve(page, '**/api/analytics/user/*/dashboard*', {'now': stats_body(studied, reviewed)})


def stats_body(studied=3, reviewed=5):
    return {'success': True, 'data': {
        'overallProgress': {'totalWords': 600, 'hskLevel': 4, 'levels': {'3': {'words': 300, 'studied': 0}, '4': {'words': 600, 'studied': studied}},
                            'studiedWords': studied, 'masteredWords': 0, 'averageMastery': 0.5},
        'todayStats': {'studyTimeMinutes': 1, 'wordsReviewed': reviewed, 'exercisesCompleted': 2, 'averageAccuracy': 1},
        'recommendations': [], 'dueReviews': 0, 'strengths': [], 'weaknesses': []}}


def t_a_different_word(browser):
    """写法、读音都和一级的一样、意思不同的词（会：can 和 meeting）：自评页说清问的不是学过的那个；别的词不说"""
    for word, note in (('会', 'Not “can”'), ('生活', None)):
        ctx, page, guest = ready(browser, clock=False)
        con = sqlite3.connect(DB)
        word_id = con.execute("select w.id from word w where hsk_level = 3 and (select group_concat(character, '') from (select character from character where word_id = w.id order by id)) = ?", (word,)).fetchone()[0]
        con.close()
        serve(page, '**/api/adaptive/recommendation/*', {'now': recommendation(word_id, word)})
        page.goto(BASE + '/word-learning-entrance')
        page.locator('[data-target-word]').wait_for(state='attached')
        page.wait_for_timeout(900)
        said = page.get_by_text('A different word')
        ok(f'self-check: {word} says which word it is not', page.get_by_text(note).is_visible() and said.is_visible() if note else said.count() == 0)
        ctx.close()


def recommendation(word_id, word):
    return {'success': True, 'data': {'type': 'new_learning', 'priority': 'medium', 'word_id': word_id, 'word': word, 'reason': '',
                                      'recommended_module': 'word', 'confidence': 1, 'estimated_time': 300, 'recommendationId': None}}


def serve_word(page, examples):
    """1 号词的内容和录音（一段静音）由脚本给出，不依赖测试用的词库、有没有录音文件"""
    page.route('**/api/audio/*', lambda route: route.fulfill(status=200, content_type='audio/wav', body=SILENCE))
    char = lambda c: {'character': c, 'pinyin': 'x', 'definition': 'x', 'audio': '/api/audio/test0.mp3'}
    page.route(re.compile(r'.*/word/1(\?.*)?$'), lambda route: route.fulfill(**OK, body=json.dumps({
        'id': 1, 'pinyin': 'fāshēng', 'definition': 'x', 'hanzi': '发生', 'audio': '/api/audio/test0.mp3',
        # 要有搭配：没有搭配的词跳过搭配页，查不到那一页
        'collocations': [{'collocation': '发生 变化', 'pinyin': '发生/fāshēng 变化/biànhuà', 'translation': 'x', 'audio': '/api/audio/test0.mp3'}],
        'characters': [char('发'), char('生')], 'examples': examples})))


def ready(browser, clock=True):
    """学过词的访客（手机尺寸），时间可以拨"""
    ctx, page, guest = guest_page(browser)
    page.set_default_timeout(10000)
    if clock:
        page.clock.install()
    seed(page, guest, 1, '发生', 'word')
    return ctx, page, guest


def text(page, value):
    # 中文句子按词分成几段显示（见 components/ZhText.tsx），整页的文字连起来再比
    return page.get_by_text(value, exact=False).count() > 0 or value in page.evaluate("document.body?.textContent ?? ''")


def tab(page, name):
    """点底部标签栏：Learn、Review、Progress、Settings。标签栏不收半秒内的连点，刚换过来的页先等一等"""
    page.wait_for_timeout(600)
    page.get_by_role('navigation', name='Main').get_by_role('link', name=name, exact=True).click()
    page.wait_for_url(BASE + {'Learn': '/', 'Review': '/today-review', 'Progress': '/learning-dashboard', 'Settings': '/settings'}[name], timeout=15000)


def face(page):
    """首页深蓝画板里摆的词（正在学的、下一个新词、示例词）：汉字；没有时为 None。五步学法、按钮上的字不算"""
    return page.evaluate("""() => [...document.querySelectorAll('main span.sr-only[lang="zh-CN"]')].map(e => e.textContent)[0] ?? null""")


def words_today(page):
    """看板「Today」一组里今天学过几个词。还没取到时（数字的位置是灰块）、没取到时为 None：
    占位的时候标签和「Start now」就已经在页面上了，不能拿它们当取到了"""
    found = page.evaluate("document.querySelector('[data-stat=\"Words studied\"] p')?.textContent ?? ''")
    return int(found) if found.isdigit() else None


def startable(page):
    """看板的推荐取到了，能开始"""
    button = page.get_by_role('button', name='Start now')
    return button.count() == 1 and button.is_enabled()


# ---------- 首页 ----------

def t_home_next_day(browser):
    ctx, page, _ = ready(browser)
    answers = due(page, [])
    stats(page)
    page.goto(BASE + '/')
    ok('home: nothing due today', wait_until(page, lambda: text(page, 'No reviews due today.')))
    answers['now'] = {'success': True, 'data': [review(1, '发生'), review(6, '发现')]}
    before = answers['count']
    page.clock.fast_forward(DAY)
    ok('home: left open overnight, the due list is fetched again by itself',
       wait_until(page, lambda: text(page, '2 words to review')) and answers['count'] == before + 1)
    ctx.close()


def t_home_start_after_midnight(browser):
    ctx, page, _ = ready(browser)
    answers = due(page, [])
    stats(page)
    page.goto(BASE + '/')
    wait_until(page, lambda: text(page, 'No reviews due today.'))
    tomorrow = page.evaluate('Date.now()') + 24 * 3600 * 1000
    answers['now'] = {'success': True, 'data': [review(6, '发现')]}
    page.clock.set_system_time(tomorrow)
    page.get_by_role('button', name='Learn a new word').click()
    page.wait_for_url(re.compile(r'/(today-review|word-learning-entrance)'), timeout=15000)
    ok('home: starting with yesterday\'s empty list goes to reviews first', page.url.endswith('/today-review'))
    ok('home: today\'s due word is there', wait_until(page, lambda: text(page, '发现')))
    ctx.close()


def t_home_away(browser):
    ctx, page, _ = ready(browser)
    answers = due(page, [])
    stats(page)
    page.goto(BASE + '/')
    wait_until(page, lambda: text(page, 'No reviews due today.'))
    before = answers['count']
    page.evaluate(HIDE)
    page.clock.fast_forward(20 * 1000)
    page.evaluate(SHOW)
    page.wait_for_timeout(800)
    ok('home: a short look elsewhere does not fetch again', answers['count'] == before)
    answers['now'] = {'success': True, 'data': [review(6, '发现')]}
    page.evaluate(HIDE)
    page.clock.fast_forward(5 * 60 * 1000)
    page.evaluate(SHOW)
    ok('home: back after five minutes, the due list is fetched again',
       wait_until(page, lambda: text(page, '1 word to review')) and answers['count'] == before + 1)
    # 重取失败：下次回来（哪怕只离开一会儿）接着取
    answers['now'] = 503
    page.evaluate(HIDE)
    page.clock.fast_forward(5 * 60 * 1000)
    page.evaluate(SHOW)
    ok('home: a failed fetch says so', wait_until(page, lambda: text(page, 'Couldn’t load your reviews')))
    answers['now'] = {'success': True, 'data': []}
    page.evaluate(HIDE)
    page.clock.fast_forward(5 * 1000)
    page.evaluate(SHOW)
    ok('home: coming back tries again', wait_until(page, lambda: text(page, 'No reviews due today.')))
    ctx.close()


def t_home_reload_is_not_a_new_learner(browser):
    """没有学习位置、但有到期词的人（换了设备）：过夜重取的那一下不能当成新用户弹引导"""
    ctx = browser.new_context(viewport={'width': 390, 'height': 844})
    page = ctx.new_page()
    page.clock.install()
    answers = due(page, [review(1, '发生')])
    stats(page)['now'] = 503
    page.goto(BASE + '/')
    wait_until(page, lambda: text(page, '1 word to review'))
    held = []
    page.unroute('**/api/review/user/*/due*')
    page.route('**/api/review/user/*/due*', lambda route: held.append(route))
    page.clock.fast_forward(DAY)
    wait_until(page, lambda: bool(held))
    page.wait_for_timeout(500)
    ok('home: no intro pops up while the due list is fetched again',
       bool(held) and page.get_by_role('button', name='Skip').count() == 0 and not text(page, 'No reviews due')
       and text(page, 'Welcome back'))
    held[0].fulfill(**OK, body=json.dumps(answers['now']))
    ok('home: the due list comes back', wait_until(page, lambda: text(page, '1 word to review')))
    ctx.close()


def t_home_answer_from_yesterday(browser):
    """午夜前发出的请求，午夜后才回来：昨天的空列表不能当成今天的"""
    ctx, page, _ = ready(browser)
    stats(page)
    held = []
    page.route('**/api/review/user/*/due*', lambda route: held.append(route))
    page.goto(BASE + '/')
    wait_until(page, lambda: len(held) == 1)
    page.clock.set_system_time(page.evaluate('Date.now()') + 24 * 3600 * 1000)
    held[0].fulfill(**OK, body=json.dumps({'success': True, 'data': []}))
    ok('home: an answer asked for before midnight is not used; asked again', wait_until(page, lambda: len(held) == 2) and not text(page, 'No reviews due'))
    held[1].fulfill(**OK, body=json.dumps({'success': True, 'data': [review(6, '发现')]}))
    ok('home: then today\'s list shows', wait_until(page, lambda: text(page, '1 word to review')))
    ctx.close()


def t_home_progress_overnight(browser):
    ctx, page, _ = ready(browser)
    due(page, [])
    numbers = stats(page, studied=3)
    page.goto(BASE + '/')
    wait_until(page, lambda: text(page, '3 of 600'))
    before = numbers['count']
    numbers['now'] = 503
    page.clock.fast_forward(DAY)
    wait_until(page, lambda: numbers['count'] == before + 1)
    for _ in range(3):
        page.clock.fast_forward(2 * 60 * 1000)
        page.wait_for_timeout(200)
    ok('home: progress that cannot be refreshed overnight stays, without trying every minute',
       numbers['count'] == before + 1 and text(page, '3 of 600'))
    numbers['now'] = stats_body(studied=4)
    page.evaluate(HIDE)
    page.clock.fast_forward(5000)
    page.evaluate(SHOW)
    ok('home: coming back fetches the progress again', wait_until(page, lambda: page.get_by_role('button', name=re.compile('4 of 600')).count() == 1))
    ctx.close()


def t_home_level_before_stats(browser):
    """统计还没取回就点了等级：不能因此把学过词的人当成新用户弹引导"""
    ctx = browser.new_context(viewport={'width': 390, 'height': 844})
    page = ctx.new_page()
    page.set_default_timeout(10000)
    due(page, [])
    stats(page)['now'] = 503
    page.goto(BASE + '/')
    page.get_by_role('radio', name=re.compile('HSK 3')).or_(page.get_by_role('button', name=re.compile('HSK 3'))).first.click()
    page.wait_for_timeout(1500)
    ok('home: choosing a level while the numbers are missing does not open the intro', page.get_by_role('button', name='Skip').count() == 0)
    ctx.close()


def t_home_level_unknown_no_last_word(browser):
    """换了设备的学习者：有到期复习、没有上次学的词，统计没取到。画板里是第一个到期的词，不是下一个新词；进度没取到的写在下面"""
    ctx, page, _ = guest_page(browser)
    page.set_default_timeout(10000)
    reviews = due(page, [review(1, '发生'), review(2, '发展'), review(3, '变化')])
    reviews['now'] = dict(reviews['now'], nextWord={'wordId': 6, 'word': '发现'})
    answers = stats(page, studied=37)
    answers['now'] = 503
    page.goto(BASE + '/')
    ok('home: the first word due is shown, not the next new one',
       wait_until(page, lambda: text(page, 'Due today') and text(page, 'and 2 more')) and face(page) == '发生' and not text(page, '发现'))
    # 复习要考的就是拼音和意思，不先露出来
    ok('home: only its characters, not the answers', not text(page, 'fāshēng') and not text(page, 'happen'))
    failed = text(page, 'Couldn’t load your progress')
    answers['now'] = stats_body(37)
    page.get_by_role('button', name='Try again').click()
    ok('home: the progress that couldn’t load comes back on Try again',
       failed and wait_until(page, lambda: page.get_by_role('button', name=re.compile('^Progress: 37 of')).count() == 1) and not text(page, 'Couldn’t load your progress'))
    reviews['now'] = {'success': True, 'data': []}
    answers['now'] = stats_body(0)
    page.reload()
    ok('home: an example from the list when the server names no next word',
       wait_until(page, lambda: text(page, 'A word from HSK\u00a04') and face(page) == '师傅'))
    ctx.close()


def t_home_intro_large_text(browser):
    """浏览器默认字号调大、屏幕又窄：引导里的小图不能把标题和正文撑出屏幕"""
    for width, size in ((390, '200%'), (360, '150%'), (320, '125%')):
        ctx = browser.new_context(viewport={'width': width, 'height': 844})
        page = ctx.new_page()
        due(page, [])
        stats(page, studied=0, reviewed=0)
        page.goto(BASE + '/')
        page.get_by_role('button', name='Skip').wait_for()
        page.evaluate('size => { document.documentElement.style.fontSize = size; }', size)
        page.get_by_role('dialog').get_by_role('radio', name='HSK 1').click()   # 零基础的多一页声调
        inside = []
        for step in range(5):
            page.wait_for_timeout(200)
            box = page.locator('#onboarding-body').bounding_box()
            inside.append(box['x'] >= 0 and box['x'] + box['width'] <= width)
            if step < 4:
                page.get_by_role('button', name='Next').click()
        ok(f'home: the intro stays on a {width}px screen with {size} text', inside == [True] * 5)
        ctx.close()


def t_home_known_learner_new_device(browser):
    """换了设备、到期的都复习完了、没有学习位置：学过词的人不弹新手引导"""
    ctx = browser.new_context(viewport={'width': 390, 'height': 844})
    page = ctx.new_page()
    due(page, [])
    stats(page, studied=12)
    page.goto(BASE + '/')
    ok('home: someone who has studied words is offered a new one, not a first one',
       wait_until(page, lambda: text(page, 'Ready for a new word?')) and page.get_by_role('button', name='Start my first word').count() == 0)
    page.wait_for_timeout(1500)
    ok('home: no intro for them', page.get_by_role('button', name='Skip').count() == 0)
    ctx.close()


# ---------- 今日复习 ----------

def t_review_after_midnight(browser):
    ctx, page, guest = ready(browser)
    answers = due(page, [review(1, '发生')])
    page.goto(BASE + '/today-review')
    wait_until(page, lambda: text(page, '发生'))
    tomorrow = page.evaluate('Date.now()') + 24 * 3600 * 1000
    answers['now'] = {'success': True, 'data': [review(6, '发现')]}
    page.clock.set_system_time(tomorrow)
    page.get_by_role('button', name='Start reviewing').click()
    ok('review: yesterday\'s list is not started; today\'s list shows instead',
       wait_until(page, lambda: text(page, '发现')) and not text(page, '发生') and page.url.endswith('/today-review'))
    page.wait_for_timeout(600)  # 新的按钮刚换上来，离上一次点击不到半秒的不收（连点）
    page.get_by_role('button', name='Start reviewing').click()
    page.wait_for_url('**/word-learning', timeout=15000)
    ok('review: the second tap starts today\'s first word', local(page, guest)['wordId'] == 6)
    ctx.close()


def t_review_left_open_until_due(browser):
    """页面开着过了下一个词到期的时间（多是清早 4 点）：自己重取一次，不用离开再回来"""
    for path, before, after in (('/today-review', 'Nothing to review yet', '发现'), ('/', 'The next one is today at', '1 word to review')):
        ctx, page, _ = ready(browser)
        stats(page)
        answers = due(page, [])
        page.clock.pause_at(page.evaluate("new Date(new Date().getFullYear() + 1, 5, 10, 3, 58).getTime() / 1000"))
        four = page.evaluate("new Date(new Date().setHours(4, 0, 0, 0)).toISOString().slice(0, 19).replace('T', ' ')")
        answers['now'] = {'success': True, 'data': [], 'nextReviewAt': four}
        page.goto(BASE + path)
        page.clock.resume()
        shown = wait_until(page, lambda: text(page, before))
        page.wait_for_timeout(300)
        asked = answers['count']
        page.clock.fast_forward(90 * 1000)
        page.wait_for_timeout(300)
        ok(f'{path}: not asked again before it is due', shown and answers['count'] == asked)
        # 服务器的钟慢，取回来还是没到：同一个时间不再反复取
        page.clock.fast_forward(100 * 1000)
        ok(f'{path}: asked once after it is due', wait_until(page, lambda: answers['count'] == asked + 1))
        if path == '/today-review':
            ok(f'{path}: does not say none are due today and the next one is now', not text(page, 'No reviews due today') and not text(page, 'Your next review is now'))
        # 清早 4 点换天时取一次，过了宽限再为到期的词取一次；之后不再取
        page.clock.fast_forward(3 * 60 * 1000)
        page.wait_for_timeout(300)
        settled = answers['count']
        page.clock.fast_forward(5 * 60 * 1000)
        page.wait_for_timeout(300)
        ok(f'{path}: asked again for the due word, and not over and over', settled == asked + 2 and answers['count'] == settled)
        ctx.close()

        ctx, page, _ = ready(browser)
        stats(page)
        answers = due(page, [])
        page.clock.pause_at(page.evaluate("new Date(new Date().getFullYear() + 1, 5, 10, 3, 58).getTime() / 1000"))
        answers['now'] = {'success': True, 'data': [], 'nextReviewAt': four}
        page.goto(BASE + path)
        page.clock.resume()
        wait_until(page, lambda: text(page, before))
        answers['now'] = {'success': True, 'data': [review(6, '发现')]}
        page.clock.fast_forward(4 * 60 * 1000)
        ok(f'{path}: the word shows up by itself', wait_until(page, lambda: text(page, after)))
        ctx.close()

    # 看板：下面的「1 due」和上面的「Up next」一起换，不能一个还是新词
    ctx, page, _ = ready(browser)
    numbers = stats(page)
    rec = serve(page, '**/api/adaptive/recommendation/*', {'now': recommendation(3, '变化')})
    page.clock.pause_at(page.evaluate("new Date(new Date().getFullYear() + 1, 5, 10, 3, 58).getTime() / 1000"))
    numbers['now']['data']['nextReviewAt'] = four
    page.goto(BASE + '/learning-dashboard')
    page.clock.resume()
    wait_until(page, lambda: words_today(page) == 5 and text(page, '变化'))
    rec['now'] = recommendation(6, '发现')
    numbers['now'] = stats_body()
    numbers['now']['data']['dueReviews'] = 1
    page.clock.fast_forward(4 * 60 * 1000)
    ok('/learning-dashboard: due words and the next word change together', wait_until(page, lambda: text(page, '1 due') and text(page, '发现')))
    ctx.close()


def t_review_quiet(browser):
    ctx, page, _ = ready(browser)
    answers = due(page, [])
    page.goto(BASE + '/today-review')
    ok('review: all done', wait_until(page, lambda: text(page, 'Nothing to review yet')))
    held = []
    page.unroute('**/api/review/user/*/due*')
    page.route('**/api/review/user/*/due*', lambda route: held.append(route))
    page.evaluate(HIDE)
    page.clock.fast_forward(10 * 60 * 1000)
    page.evaluate(SHOW)
    wait_until(page, lambda: bool(held))
    button = page.get_by_role('button', name='Learn a new word')
    ok('review: fetched again quietly; the new-word button waits for it', bool(held) and button.is_visible() and button.is_disabled())
    held[0].fulfill(status=503, content_type='application/json', body='{"success": false, "error": "The service is unavailable"}')
    ok('review: an empty list that could not be refreshed is not called "all done"',
       wait_until(page, lambda: page.get_by_role('button', name='Try again').count() > 0)
       and not text(page, 'Nothing to review yet') and not text(page, 'Reviews done for today'))
    page.unroute('**/api/review/user/*/due*')
    answers['now'] = {'success': True, 'data': [review(6, '发现')]}
    due(page, [review(6, '发现')])
    page.get_by_role('button', name='Try again').click()
    ok('review: Try again shows the list', wait_until(page, lambda: text(page, '发现')))
    ctx.close()


def t_review_done_for_now(browser):
    """今天复习过、都做完了，但今天晚些时候还有一个：不说「今天都复习完了」；学到一半的词接着学"""
    ctx, page, guest = ready(browser, clock=False)
    page.goto(BASE + '/privacy')
    day = page.evaluate(TODAY)
    seed(page, guest, 6, '发现', 'exercise', extra={'reviewDate': day, 'reviewedWordIds': [6]})
    soon = page.evaluate("new Date(new Date().setHours(23, 59, 30, 0)).toISOString().slice(0, 19).replace('T', ' ')")
    answers = due(page, [])
    answers['now'] = {'success': True, 'data': [], 'nextReviewAt': soon, 'current': {'wordId': 6, 'practiced': True},
                      'unfinished': {'wordId': 1, 'word': '发生', 'module': 'collocation', 'entryModule': 'word', 'vksLevel': 'B', 'recommendationId': None}}
    page.goto(BASE + '/today-review')
    ok('review: more later today isn’t called done for today',
       wait_until(page, lambda: text(page, 'Done for now')) and text(page, 'today at') and not text(page, 'Reviews done for today'))
    answers['now'] = dict(answers['now'], nextReviewAt='2031-01-01 08:00:00')
    page.reload()
    ok('review: nothing more today is', wait_until(page, lambda: text(page, 'Reviews done for today')))
    page.wait_for_timeout(600)
    page.get_by_role('button', name='Continue 发生').click()
    page.wait_for_url('**/collocation-learning', timeout=15000)
    ok('review: the word left halfway goes on from its step', wait_until(page, lambda: (local(page, guest) or {}).get('wordId') == 1))
    ctx.close()


def t_review_leave_by_tab(browser):
    """复习到一半点标签栏去别的主页面：这一轮复习结束，之后学的新词不会被带回复习列表。
    今天复习过的词服务器还算到期：今天的列表里没有它，下一次写明天"""
    ctx, page, guest = ready(browser, clock=False)
    stats(page)
    day = page.evaluate(TODAY)
    page.goto(BASE + '/privacy')
    seed(page, guest, 1, '发生', 'exercise', when='2031-01-01T00:00:00.000Z', extra={'reviewMode': True, 'reviewDate': day, 'reviewedWordIds': [1]})
    answers = due(page, [review(1, '发生'), review(6, '发现')])
    page.goto(BASE + '/today-review')
    ok('review: the word just reviewed is not listed again', wait_until(page, lambda: page.locator('[data-review-word]').count() == 1)
       and page.locator('[data-review-word="发现"]').count() == 1 and page.get_by_role('button', name='Start reviewing').count() == 1)
    mode = lambda: (local(page, guest) or {}).get('reviewMode')
    before = mode()
    tab(page, 'Progress')
    ok('review: going to another tab ends this round', before is True and wait_until(page, lambda: not mode(), 3000))
    answers['now'] = {'success': True, 'data': [review(1, '发生')]}
    page.goto(BASE + '/today-review')
    ok('review: with only that word left, the next review is tomorrow',
       wait_until(page, lambda: text(page, 'Reviews done for today') and text(page, 'Your next review is tomorrow.')) and text(page, '1 word reviewed today'))
    ctx.close()


def t_review_starting(browser):
    """/review 带着 ?word= 送回来逐词复习、列表还没到：没有标签栏（它和上一页的主按钮在同一处，连点的第二下会落在上面），
    左上角能退出，退出以后列表才到也不开始复习。平常打开这一页时标签栏照旧"""
    ctx, page, guest = ready(browser, clock=False)
    held = []
    page.route('**/api/review/user/*/due*', lambda route: held.append(route))
    tabs = page.get_by_role('navigation', name='Main')
    page.goto(BASE + '/today-review')
    page.get_by_text('Loading your reviews').wait_for()
    page.wait_for_timeout(300)
    ok('review: the tab bar is there while the list loads', tabs.count() == 1)
    page.goto(BASE + '/today-review?word=6')
    ok('review: not while the first review is about to start',
       wait_until(page, lambda: page.get_by_role('button', name='Back to home').count() == 1) and tabs.count() == 0 and text(page, 'Loading your reviews'))
    wait_until(page, lambda: len(held) > 1)
    waiting = held[-1]
    page.wait_for_timeout(600)
    page.get_by_role('button', name='Back to home').click()
    waiting.fulfill(**OK, body=json.dumps({'success': True, 'data': [review(6, '发现')]}))
    page.wait_for_url(BASE + '/', timeout=15000)
    page.wait_for_timeout(1500)
    ok('review: leaving then goes home, and no review starts', page.url == BASE + '/' and local(page, guest)['wordId'] == 1)
    ctx.close()


def t_review_days_ahead(browser):
    """没有到期的词：写最近三个要复习的日子各有几个词。今天复习过的词服务器还排在今天的算明天；个数取不到就只有日历"""
    ctx, page, guest = ready(browser, clock=False)
    at = lambda days: page.evaluate("days => { const d = new Date(); d.setDate(d.getDate() + days); d.setHours(4, 0, 0, 0);"
                                    " return d.toISOString().slice(0, 19).replace('T', ' '); }", days)
    day = page.evaluate(TODAY)
    page.goto(BASE + '/privacy')
    seed(page, guest, 1, '发生', 'exercise', extra={'reviewDate': day, 'reviewedWordIds': [1]})
    # 日历上的时间不重复：同一天清早的几个词只有一个
    due(page, [])['now'] = {'success': True, 'data': [review(1, '发生')], 'nextReviewAt': at(1), 'calendar': {'studied': [], 'upcoming': [at(n) for n in (1, 3, 4, 5)]}}
    words = serve(page, '**/api/analytics/user/*/progress', {'now': {'success': True, 'data': [
        {'wordId': n, 'nextReview': at(days)} for n, days in enumerate((-1, 1, 1, 3, 4, 4, 5), start=1)]}})
    page.goto(BASE + '/today-review')
    rows = page.locator('main li')
    wait_until(page, lambda: rows.count() == 3)
    counts = [row.rsplit('\n', 1) for row in rows.all_inner_texts()]
    ok('review: the next days with how many words each', [c for _, c in counts] == ['3 words', '1 word', '2 words'] and counts[0][0].strip() == 'Tomorrow')
    words['now'] = 503
    page.reload()
    ok('review: only the calendar when the numbers can’t be loaded',
       wait_until(page, lambda: words['count'] == 2 and page.get_by_role('img', name='Reviews coming up').count() == 1) and rows.count() == 0)
    ctx.close()


def t_home_partway(browser):
    """学习位置被复习盖掉以后，首页仍记得学到一半的词；今天晚些才到期的写几点"""
    ctx, page, guest = ready(browser, clock=False)
    soon = page.evaluate("new Date(new Date().setHours(23, 59, 30, 0)).toISOString().slice(0, 19).replace('T', ' ')")
    answers = due(page, [])
    unfinished = {'wordId': 6, 'word': '发现', 'module': 'sentence', 'entryModule': 'word', 'vksLevel': 'B', 'recommendationId': None}
    answers['now'] = {'success': True, 'data': [], 'nextReviewAt': soon, 'current': {'wordId': 1, 'practiced': True}, 'unfinished': unfinished}
    page.goto(BASE + '/')
    ok('home: the word left halfway is offered, not a new one', wait_until(page, lambda: page.get_by_role('button', name='Continue 发现').count() >= 1)
       and page.get_by_role('button', name='Learn a new word').count() == 0)
    ok('home: a review later today shows the time', text(page, 'The next one is today at') and not text(page, 'No reviews due today'))
    page.wait_for_timeout(600)
    page.get_by_role('button', name='Continue 发现').first.click()
    page.wait_for_url('**/sentence-learning', timeout=15000)
    ok('home: and opens at the step it was left on', wait_until(page, lambda: (local(page, guest) or {}).get('wordId') == 6))
    # 有到期的：先复习，再回到它；它自己也在到期的里面，复习时就练到了，不说「再回到它」
    answers['now'] = dict(answers['now'], data=[review(2, '发展'), review(3, '变化')])
    page.goto(BASE + '/')
    ok('home: with reviews due, it comes after them', wait_until(page, lambda: text(page, 'Reviews first, then back to 发现'))
       and face(page) == '发展' and page.get_by_role('button', name='Continue 发现').count() == 1)
    answers['now'] = dict(answers['now'], data=[review(2, '发展'), review(6, '发现')])
    page.goto(BASE + '/')
    ok('home: a word that is due itself is not promised again after the reviews',
       wait_until(page, lambda: text(page, 'Reviews first, then a new word')) and not text(page, 'then back to'))
    ctx.close()


def t_home_level_change_drops_the_other_level(browser):
    """在设置页换了等级、没等存上就回首页：上一级学到一半的词不再接着学，主按钮换成学新词；等级一存好马上点，也直接去学新词，不绕到复习页"""
    ctx, page, guest = ready(browser, clock=False)
    unfinished = {'wordId': 1, 'word': '发生', 'module': 'word', 'entryModule': 'word', 'vksLevel': 'B', 'recommendationId': None}
    answers = due(page, [])
    answers['now'] = {'success': True, 'data': [], 'nextReviewAt': None, 'current': {'wordId': 1, 'practiced': False}, 'unfinished': unfinished}
    page.goto(BASE + '/')
    ok('home: the word left halfway comes first', wait_until(page, lambda: page.get_by_role('button', name='Continue 发生').count() >= 1))
    new = {'success': True, 'data': [], 'nextReviewAt': None, 'current': {'wordId': 1, 'practiced': True}, 'unfinished': None}
    saving = []
    page.route('**/api/users/*/hsk-level', lambda route: saving.append(route))

    def change(level, first_shown):
        """设置页换等级，扣住保存，点标签栏回首页"""
        tab(page, 'Settings')
        page.get_by_role('radio', name=level).click()
        wait_until(page, lambda: bool(saving))
        tab(page, 'Learn')
        page.get_by_role('button', name=first_shown).first.wait_for()
    change('HSK 3', 'Continue 发生')
    asked, answers['now'] = answers['count'], new
    saving.pop().continue_()
    ok('home: another level, and it is no longer the next step', wait_until(page, lambda: page.get_by_role('button', name='Learn a new word').count() == 1
       and page.get_by_role('button', name='Continue 发生').count() == 0) and answers['count'] == asked + 1)
    # 换回去、重取还没回来时就点：不算「不知道有没有到期」
    change('HSK 4', 'Learn a new word')
    again = []
    page.route('**/api/review/user/*/due*', lambda route: again.append(route))
    saving.pop().continue_()
    wait_until(page, lambda: bool(again))
    page.wait_for_timeout(600)
    page.get_by_role('button', name='Learn a new word').click()
    ok('home: the main button goes straight to a new word', wait_until(page, lambda: '/word-learning-entrance' in page.url))
    ctx.close()


def t_self_check_waits_for_due(browser):
    """推荐回来的是学到一半的词、到期数还没回来：先等，不先给「Continue」再换成「先复习」"""
    ctx, page, guest = ready(browser, clock=False)
    unfinished = {'wordId': 6, 'word': '发现', 'module': 'sentence', 'entryModule': 'word', 'vksLevel': 'B', 'recommendationId': None}
    body = recommendation(6, '发现')
    body['data']['unfinished'] = unfinished
    serve(page, '**/api/adaptive/recommendation/*', {'now': body})
    held = []
    page.route('**/api/review/user/*/due*', lambda route: held.append(route))
    page.goto(BASE + '/word-learning-entrance')
    ok('self-check: waits for what is due before offering to go on', wait_until(page, lambda: text(page, 'Checking what’s due…'))
       and page.get_by_role('button', name='Continue').count() == 0)
    held[0].fulfill(**OK, body=json.dumps({'success': True, 'data': [review(2, '发展')]}))
    ok('self-check: reviews first, the half-learned word second', wait_until(page, lambda: page.get_by_role('button', name='Review first').count() == 1)
       and page.get_by_role('button', name='Continue 发现').count() == 1)
    ctx.close()


def t_review_overnight_after_failure(browser):
    ctx, page, _ = ready(browser)
    answers = due(page, [review(1, '发生')])
    page.goto(BASE + '/today-review')
    wait_until(page, lambda: text(page, '发生'))
    answers['now'] = 503
    asked = answers['count']
    page.evaluate(HIDE)
    page.clock.fast_forward(10 * 60 * 1000)
    page.evaluate(SHOW)
    wait_until(page, lambda: answers['count'] == asked + 1)
    page.wait_for_timeout(500)
    ok('review: a quiet refresh that failed keeps the list', text(page, '发生'))
    answers['now'] = {'success': True, 'data': [review(6, '发现')]}
    page.clock.fast_forward(DAY)
    ok('review: left open overnight after that, the list is fetched again', wait_until(page, lambda: text(page, '发现') and not text(page, '发生')))
    ctx.close()


# ---------- 看板 ----------

def t_dashboard_next_day(browser):
    ctx, page, guest = ready(browser)
    numbers = stats(page, reviewed=5)
    rec = serve(page, '**/api/adaptive/recommendation/*', {'now': recommendation(3, '变化')})
    page.goto(BASE + '/learning-dashboard')
    wait_until(page, lambda: startable(page) and words_today(page) == 5)
    tomorrow = page.evaluate('Date.now()') + 24 * 3600 * 1000
    numbers['now'] = stats_body(reviewed=0)
    rec['now'] = recommendation(6, '发现')
    page.clock.set_system_time(tomorrow)
    page.get_by_role('button', name='Start now').click()
    ok('dashboard: yesterday\'s suggestion is not started; today\'s shows instead',
       wait_until(page, lambda: text(page, '发现')) and page.url.endswith('/learning-dashboard') and local(page, guest)['wordId'] == 1)
    page.wait_for_timeout(600)  # 新的按钮刚换上来，离上一次点击不到半秒的不收（连点）
    page.get_by_role('button', name='Start now').click()
    page.wait_for_url('**/word-learning-entrance?wordId=6', timeout=15000)
    ok('dashboard: the second tap starts today\'s suggestion', local(page, guest)['wordId'] == 6)
    ctx.close()


def t_dashboard_partway(browser):
    """推荐的新词就是学到一半的那个：接着学，回到那一步，不从自评重来（同首页）"""
    ctx, page, guest = ready(browser, clock=False)
    stats(page)
    serve(page, '**/api/adaptive/recommendation/*', {'now': recommendation(1, '发生')})
    page.goto(BASE + '/learning-dashboard')
    ok('dashboard: a word left halfway is picked up, not started again',
       wait_until(page, lambda: text(page, 'Partway through')) and not text(page, 'Start now') and not text(page, 'New word'))
    page.wait_for_timeout(600)
    page.get_by_role('button', name='Continue').click()
    page.wait_for_url('**/word-learning', timeout=15000)
    ok('dashboard: Continue goes back to the step it was left on', local(page, guest)['wordId'] == 1)
    ctx.close()


def t_dashboard_overnight(browser):
    ctx, page, _ = ready(browser)
    numbers = stats(page, reviewed=5)
    rec = serve(page, '**/api/adaptive/recommendation/*', {'now': recommendation(3, '变化')})
    page.goto(BASE + '/learning-dashboard')
    ok('dashboard: today\'s numbers', wait_until(page, lambda: words_today(page) == 5))
    before = (numbers['count'], rec['count'])
    numbers['now'] = 503
    rec['now'] = 503
    page.clock.fast_forward(DAY)
    ok('dashboard: overnight, yesterday\'s numbers and suggestion are gone when today\'s cannot be loaded',
       wait_until(page, lambda: page.get_by_role('button', name='Try again').count() > 0)
       and not text(page, 'words studied') and page.get_by_role('button', name='Start now').count() == 0)
    page.clock.fast_forward(10 * 60 * 1000)
    page.wait_for_timeout(500)
    ok('dashboard: a failure is not retried over and over', (numbers['count'], rec['count']) == (before[0] + 1, before[1] + 1))
    numbers['now'] = stats_body(reviewed=0)
    rec['now'] = recommendation(6, '发现')
    page.get_by_role('button', name='Try again').click()
    ok('dashboard: Try again loads both', wait_until(page, lambda: text(page, '发现') and words_today(page) == 0))
    ctx.close()


def t_dashboard_overnight_after_failure(browser):
    """当天静默重取失败（屏幕上留着今早的数），之后一直开着过夜：昨天的数也要撤掉重取"""
    ctx, page, _ = ready(browser)
    numbers = stats(page, reviewed=5)
    rec = serve(page, '**/api/adaptive/recommendation/*', {'now': recommendation(3, '变化')})
    page.goto(BASE + '/learning-dashboard')
    wait_until(page, lambda: words_today(page) == 5 and startable(page))
    numbers['now'] = 503
    asked = numbers['count']
    page.evaluate(HIDE)
    page.clock.fast_forward(10 * 60 * 1000)
    page.evaluate(SHOW)
    wait_until(page, lambda: numbers['count'] == asked + 1)
    page.wait_for_timeout(500)
    ok('dashboard: a quiet refresh that failed keeps the earlier numbers', words_today(page) == 5 and startable(page))
    numbers['now'] = stats_body(reviewed=0)
    rec['now'] = recommendation(6, '发现')
    page.clock.fast_forward(DAY)
    ok('dashboard: left open overnight after that, both are fetched again', wait_until(page, lambda: text(page, '发现') and words_today(page) == 0))
    ctx.close()


def t_dashboard_stats_keep_failing(browser):
    """统计一直取不到：短暂切出去再回来只补统计，不重新要推荐（每要一次就多记一条推荐）"""
    ctx, page, _ = ready(browser)
    numbers = stats(page)
    numbers['now'] = 503
    asked = []
    page.route('**/api/adaptive/recommendation/*', lambda route: asked.append(route))
    page.goto(BASE + '/learning-dashboard')
    wait_until(page, lambda: len(asked) == 1 and numbers['count'] == 1)
    for _ in range(2):
        page.evaluate(HIDE)
        page.clock.fast_forward(5000)
        page.evaluate(SHOW)
        page.wait_for_timeout(400)
        if len(asked) == 1 and not startable(page):
            asked[0].fulfill(**OK, body=json.dumps(recommendation(3, '变化')))
            wait_until(page, lambda: startable(page))
    ok('dashboard: short looks elsewhere only fetch the numbers again', len(asked) == 1 and numbers['count'] == 3)
    ctx.close()


def t_dashboard_stats_only(browser):
    ctx, page, _ = ready(browser, clock=False)
    numbers = stats(page)
    numbers['now'] = 503
    serve(page, '**/api/adaptive/recommendation/*', {'now': recommendation(3, '变化')})
    page.goto(BASE + '/learning-dashboard')
    ok('dashboard: only the numbers failed: it says so', wait_until(page, lambda: text(page, 'Couldn’t load your numbers') and startable(page)))
    numbers['now'] = stats_body()
    page.get_by_role('button', name='Try again').click()
    ok('dashboard: Try again loads the numbers', wait_until(page, lambda: words_today(page) == 5))
    ctx.close()


# ---------- 辨析页 ----------

# 和真实的讲解一样要滚几屏：小测不在第一屏里
LONG_DIFFERENCE = '\n'.join(f'Point {n}: a few words about how these two are not the same.' for n in range(1, 31))


def pairs(page, difference='x'):
    """三对带辨析题的词（不依赖词库里有没有）；返回请求列表的次数"""
    def pair(i, a, b):
        word = lambda n, h: {'id': n, 'hanzi': h, 'pinyin': 'x', 'definition': 'x', 'audio': None}
        return {'id': i, 'word1': word(i * 10, a), 'word2': word(i * 10 + 1, b), 'reason': 'x', 'difference': difference, 'examples': '',
                'tips': '', 'difficulty_level': 1,
                'questions': [{'stem': f'____ {n}', 'options': [a, b], 'correct_answer': a, 'version': 'v1'} for n in (1, 2)]}
    return serve(page, '**/api/confusable/pairs*', {'now': {'success': True, 'pairs': [pair(1, '发生', '发现'), pair(2, '突然', '忽然'), pair(3, '方法', '办法')]}})


def quiz(browser):
    """打开第二对词的辨析题；作答的保存请求由脚本决定怎么回"""
    ctx, page, _ = ready(browser, clock=False)
    page.lists = pairs(page)
    page.goto(BASE + '/confusable-words')
    page.get_by_text('1 of 3').wait_for(timeout=15000)
    page.get_by_role('button', name='Next pair').click()
    page.wait_for_timeout(600)  # 换上来的新按钮，离上一次点击不到半秒的不收（连点）
    page.get_by_role('button', name='See the difference').click()
    opened(page).wait_for()
    return ctx, page


def opened(page):
    """讲解已经展开：小测的小标题在（主按钮、快捷键说明上也写着 Quick check）"""
    return page.get_by_role('heading', name='Quick check')


def pick(page, index=0):
    page.locator('[data-quiz-question]').nth(index).locator('button').first.click()


class Dialogs:
    def __init__(self, page):
        self.answers, self.seen = [], []
        page.on('dialog', self.handle)

    def handle(self, dialog):
        self.seen.append((dialog.type, dialog.message))
        if self.answers.pop(0) if self.answers else False:
            dialog.accept()
        else:
            dialog.dismiss()


def t_quiz_unsaved_leave(browser):
    ctx, page = quiz(browser)
    dialogs = Dialogs(page)
    held = []
    page.route('**/api/confusable/exercise/record', lambda route: held.append(route))
    pick(page)
    wait_until(page, lambda: bool(held))
    page.get_by_role('button', name='Next pair').click()
    page.wait_for_timeout(300)
    ok('quiz: switching pairs while an answer is being saved asks first; staying keeps the pair',
       len(dialogs.seen) == 1 and text(page, '2 of 3') and opened(page).count() == 1)
    page.get_by_role('button', name='Back', exact=True).click()
    page.wait_for_timeout(500)
    ok('quiz: so does Back; staying keeps the page', len(dialogs.seen) == 2 and page.url.endswith('/confusable-words'))
    held[0].fulfill(status=500, content_type='application/json', body='{"success": false}')
    ok('quiz: not saved, Try again offered', wait_until(page, lambda: page.get_by_role('button', name='Try again').count() == 1))
    dialogs.answers = [True]
    page.get_by_role('button', name='Back', exact=True).click()
    page.wait_for_url(BASE + '/', timeout=15000)
    ok('quiz: leaving anyway asks once and leaves', len(dialogs.seen) == 3)
    ctx.close()


def t_quiz_browser_back(browser):
    ctx, page, _ = ready(browser, clock=False)
    pairs(page)
    page.goto(BASE + '/')
    page.evaluate("() => { window.next.router.push('/confusable-words'); }")
    page.get_by_role('button', name='See the difference').click()
    opened(page).wait_for()
    dialogs = Dialogs(page)
    page.route('**/api/confusable/exercise/record', lambda route: route.fulfill(status=500, content_type='application/json', body='{}'))
    pick(page)
    page.get_by_role('button', name='Try again').wait_for()
    page.evaluate('() => history.back()')
    page.wait_for_timeout(800)
    ok('quiz: browser Back asks; staying keeps page and address together',
       len(dialogs.seen) == 1 and page.url.endswith('/confusable-words') and opened(page).count() == 1)
    page.unroute('**/api/confusable/exercise/record')
    page.route('**/api/confusable/exercise/record',
               lambda route: route.fulfill(**OK, body='{"success": true, "is_correct": true, "correct_answer": "x"}'))
    page.get_by_role('button', name='Try again').click()
    wait_until(page, lambda: page.get_by_role('button', name='Try again').count() == 0)
    page.wait_for_timeout(500)  # 按钮在开始保存时就收起了：等存上
    page.evaluate('() => history.back()')
    ok('quiz: once saved, leaving does not ask', wait_until(page, lambda: page.url == BASE + '/', limit=5000) and len(dialogs.seen) == 1)
    ctx.close()


def t_quiz_updated_question(browser):
    ctx, page = quiz(browser)
    before = page.lists['count']
    page.route('**/api/confusable/exercise/record', lambda route: route.fulfill(status=409, content_type='application/json', body='{"success": false}'))
    pick(page)
    page.get_by_text('This question was updated.').wait_for()
    page.get_by_role('button', name='Reload').click()
    ok('quiz: Reload fetches the questions again and stays on this pair, comparison open',
       wait_until(page, lambda: page.lists['count'] == before + 1 and text(page, '2 of 3') and opened(page).count() == 1)
       and not text(page, 'This question was updated.'))
    ctx.close()


def t_quiz_reload_fails(browser):
    ctx, page = quiz(browser)
    page.route('**/api/confusable/exercise/record', lambda route: route.fulfill(status=409, content_type='application/json', body='{"success": false}'))
    pick(page)
    page.get_by_text('This question was updated.').wait_for()
    good, page.lists['now'] = page.lists['now'], 503
    page.get_by_role('button', name='Reload').click()
    page.get_by_role('button', name='Try again').wait_for()
    page.lists['now'] = good
    page.wait_for_timeout(600)  # 同上：Reload 和换上来的 Try again 在同一处
    page.get_by_role('button', name='Try again').click()
    ok('quiz: when Reload fails, Try again comes back to the same pair', wait_until(page, lambda: text(page, '2 of 3') and opened(page).count() == 1))
    ctx.close()


def t_quiz_locked_while_leaving(browser):
    """点了离开、目标页的代码还在加载：这时再答的题没有机会提醒，不接受"""
    ctx = browser.new_context(viewport={'width': 390, 'height': 844}, service_workers='block')
    page = ctx.new_page()
    page.set_default_timeout(10000)
    pairs(page)
    saves, held = [], []
    page.route('**/api/confusable/exercise/record', lambda route: saves.append(route))
    page.route(re.compile(r'/_next/static/chunks/pages/learning-dashboard-[^/]*\.js'), lambda route: held.append(route))
    page.goto(BASE + '/confusable-words?from=exercise')
    page.get_by_role('button', name='See the difference').click()
    opened(page).wait_for()
    page.wait_for_timeout(700)  # 刚点过别的按钮，片刻内不收点击，防止连点
    page.get_by_role('button', name='Skip and see my progress').click()
    wait_until(page, lambda: bool(held))
    option = page.locator('[data-quiz-question] button').first
    locked = option.is_disabled()
    option.click(force=True)
    page.wait_for_timeout(300)
    ok('quiz: no answers are taken on the way out', bool(held) and locked and saves == [])
    held[0].continue_()
    page.wait_for_url('**/learning-dashboard')
    ok('quiz: the next page opens', True)
    ctx.close()


def t_quiz_locked_during_full_page_load(browser):
    """目标页的代码加载失败，Next 改用整页跳转、又很慢：这期间也不接受作答"""
    ctx = browser.new_context(viewport={'width': 390, 'height': 844}, service_workers='block')
    page = ctx.new_page()
    page.set_default_timeout(10000)
    pairs(page)
    docs, lines = [], []
    page.on('console', lambda m: lines.append(m.text) if m.text.startswith('LOCK') else None)
    page.route(re.compile(r'/_next/static/chunks/pages/learning-dashboard-[^/]*\.js'), lambda route: route.abort())
    page.route(re.compile(re.escape(BASE) + r'/learning-dashboard$'), lambda route: docs.append(route))
    page.goto(BASE + '/confusable-words?from=exercise')
    page.get_by_role('button', name='See the difference').click()
    opened(page).wait_for()
    # 整页加载挂着时读不了页面：让页面自己把按钮的状态写到控制台
    page.evaluate("""() => window.next.router.events.on('routeChangeError', () => setTimeout(() => {
        const quiz = document.querySelector('[data-quiz-question]');
        console.log('LOCK ' + quiz.querySelector('button').disabled);
    }, 300))""")
    page.wait_for_timeout(700)  # 同上
    page.get_by_role('button', name='Skip and see my progress').click()
    ok('quiz: still locked while a full page load is on its way', wait_until(page, lambda: bool(lines) and bool(docs)) and lines == ['LOCK true'])
    page.wait_for_timeout(16000)
    option = page.locator('[data-quiz-question] button').first
    ok('quiz: after 15 s the page is usable again', option.is_enabled() and page.url.endswith('from=exercise'))
    try:
        docs[0].continue_()
    except Exception:
        pass  # 已经被页面取消了
    page.wait_for_timeout(1500)
    ok('quiz: and the old page load, arriving late, does not take the learner away', page.url.endswith('from=exercise'))
    ctx.close()


# ---------- 发音 ----------

# 每次播放都当作一段很长的录音（不真的出声），记下哪些还在响；__refuse：浏览器不让自动出声
FAKE_PLAY = """
        window.__playing = new Set();
        HTMLMediaElement.prototype.play = function () {
            if (window.__refuse) return Promise.reject(new DOMException('no gesture yet', 'NotAllowedError'));
            window.__playing.add(this);
            // 浏览器在 play() 时就排上这个事件，马上又停掉也照样发
            setTimeout(() => this.dispatchEvent(new Event('play')), window.__playDelay || 30);
            return Promise.resolve();
        };
        Object.defineProperty(HTMLMediaElement.prototype, 'paused', { get() { return !window.__playing.has(this); } });
        HTMLMediaElement.prototype.pause = function () { window.__playing.delete(this); };
    """


def t_audio_one_at_a_time(browser):
    ctx, page, guest = ready(browser, clock=False)
    # 只看按钮的行为
    page.add_init_script(FAKE_PLAY)
    page.evaluate("localStorage.setItem('learningSystem.autoPlay', '0')")
    seed(page, guest, 1, '发生', 'sentence')
    serve_word(page, [{'sentence': f'例句{n}。', 'translation': 'x', 'pinyin': 'x', 'audio': f'/api/audio/test{n}.mp3'} for n in (1, 2)])
    page.goto(BASE + '/sentence-learning')
    buttons = page.locator('button[title^="Play"], button[title="Stop"]')
    wait_until(page, lambda: buttons.count() >= 2)
    buttons.nth(0).click()
    ok('audio: the first one plays', wait_until(page, lambda: page.locator('button[title="Stop"]').count() == 1))
    buttons.nth(1).click()
    page.wait_for_timeout(400)
    ok('audio: tapping another stops the first',
       page.evaluate('window.__playing.size') == 1 and buttons.nth(0).get_attribute('title').startswith('Play')
       and buttons.nth(1).get_attribute('title') == 'Stop')
    buttons.nth(1).click()
    page.wait_for_timeout(300)
    ok('audio: tapping it again stops it', page.evaluate('window.__playing.size') == 0 and page.locator('button[title="Stop"]').count() == 0)
    buttons.nth(0).click()
    ok('audio: the first one plays again', wait_until(page, lambda: buttons.nth(0).get_attribute('title') == 'Stop'))
    # 第一个的开始事件还没到就点了第二个
    buttons.nth(0).click()
    page.evaluate('() => { window.__playDelay = 400; }')
    page.evaluate("() => { const b = [...document.querySelectorAll('button[title^=\"Play\"]')]; b[0].click(); setTimeout(() => b[1].click(), 100); }")
    page.wait_for_timeout(1000)
    ok('audio: two quick taps: only the second one shows as playing',
       buttons.nth(0).get_attribute('title').startswith('Play') and buttons.nth(1).get_attribute('title') == 'Stop')
    ctx.close()


def t_audio_autoplay(browser):
    """进单词页、例句页自动读一遍；设置页可以关；浏览器不让出声时不报错"""
    ctx, page, guest = ready(browser, clock=False)
    page.add_init_script(FAKE_PLAY)
    playing = lambda: page.evaluate("[...window.__playing].map(a => a.src.split('/').pop())")
    examples = [{'sentence': f'例句{n}。', 'translation': 'x', 'pinyin': 'x', 'audio': f'/api/audio/test{n}.mp3'} for n in (1, 2)]
    serve_word(page, examples)
    speakers = page.locator('main button[title^="Play"], main button[title="Stop"]')

    seed(page, guest, 1, '发生', 'sentence')
    page.goto(BASE + '/sentence-learning')
    ok('autoplay: the first sentence reads itself, the second waits',
       wait_until(page, lambda: page.locator('main button[title="Stop"]').count() == 1) and playing() == ['test1.mp3']
       and speakers.nth(0).get_attribute('title') == 'Stop')
    page.locator('main button[title="Stop"]').click()
    page.wait_for_timeout(200)
    ok('autoplay: one tap stops it', playing() == [])

    seed(page, guest, 1, '发生', 'word')
    page.goto(BASE + '/word-learning')
    ok('autoplay: the word page reads the word', wait_until(page, lambda: playing() == ['test0.mp3']))
    page.keyboard.press('Enter')
    page.wait_for_url(BASE + '/collocation-learning')
    page.locator('main button[title^="Play"]').first.wait_for()
    page.wait_for_timeout(300)
    ok('autoplay: leaving the page stops it, and phrases don’t read themselves', playing() == [])

    page.add_init_script('window.__refuse = true')
    page.goto(BASE + '/word-learning')
    page.locator('main button[title^="Play"]').first.wait_for()
    page.wait_for_timeout(400)
    ok('autoplay: a browser that refuses leaves an ordinary speaker, no error',
       playing() == [] and page.locator('main button[title="Stop"]').count() == 0 and page.locator('main button[title^="Play"]').count() >= 1
       and not text(page, 'Try again'))
    # 刷新后的第一下就点在喇叭上：解锁自动播放用的无声片段不能占了它
    page.evaluate('window.__refuse = false')
    speaker = page.locator('main button[title^="Play"], main button[title="Stop"]').first
    speaker.click()
    ok('autoplay: refused, then the speaker plays the word when tapped', wait_until(page, lambda: 'test0.mp3' in playing()))
    ctx.close()

    ctx, page, guest = ready(browser, clock=False)
    page.add_init_script(FAKE_PLAY)
    serve_word(page, examples)
    seed(page, guest, 1, '发生', 'word')
    page.goto(BASE + '/word-learning')
    wait_until(page, lambda: playing() == ['test0.mp3'])
    page.evaluate("[...window.__playing].forEach(a => { window.__playing.delete(a); a.dispatchEvent(new Event('ended')); })")
    page.locator('main h2').first.click()
    page.wait_for_timeout(200)
    page.locator('main button[title^="Play"], main button[title="Stop"]').first.click()
    ok('autoplay: read once, then the speaker reads the word again when tapped', wait_until(page, lambda: 'test0.mp3' in playing()))
    ctx.close()

    ctx, page, guest = ready(browser, clock=False)
    page.add_init_script(FAKE_PLAY)
    serve_word(page, examples)
    stats(page)
    page.goto(BASE + '/settings')
    switch = page.get_by_role('switch', name='Play words automatically')
    switch.wait_for()
    ok('autoplay: on by default', switch.is_checked())
    page.locator('label', has=page.locator('#auto-play')).click()
    ok('autoplay: the switch turns it off', not switch.is_checked())
    page.reload()
    switch.wait_for()
    ok('autoplay: still off after a reload', not switch.is_checked())
    page.goto(BASE + '/word-learning')
    page.locator('main button[title^="Play"]').first.wait_for()
    page.wait_for_timeout(400)
    ok('autoplay: off means the word page stays quiet', page.evaluate('window.__playing.size') == 0)
    ctx.close()


# ---------- 没有学习词 ----------

def t_no_word(browser):
    ctx, page, guest = guest_page(browser)
    asked = []
    page.on('request', lambda r: asked.append(r.url) if re.search(r'/words?/\d+|/exercises|/session/start', r.url) else None)
    for path in ('exercise', 'character-learning', 'word-learning', 'collocation-learning', 'sentence-learning'):
        page.goto(f'{BASE}/{path}')
        ok(f'no word: /{path} says there is no word yet, without steps to other empty pages',
           wait_until(page, lambda: text(page, 'There’s no word to study here yet')) and page.get_by_role('button').count() == 1)
    page.wait_for_timeout(1000)
    ok('no word: no other word is fetched, practised or tracked instead', asked == [])
    page.get_by_role('button', name='Back to home').click()
    page.wait_for_url(BASE + '/', timeout=15000)
    ok('no word: Back to home', (local(page, guest) or {}).get('wordId') is None)
    ctx.close()


# ---------- 自评页 ----------

def t_selfcheck_late_due(browser):
    """到期列表在选好档位以后才回来：不再换成「先复习」，接着按的回车是继续"""
    ctx, page, _ = ready(browser, clock=False)
    held = []
    page.route('**/api/review/user/*/due*', lambda route: held.append(route))
    serve(page, '**/api/adaptive/recommendation/*', {'now': recommendation(3, '变化')})
    page.goto(BASE + '/word-learning-entrance')
    page.locator('[data-target-word]').wait_for()
    page.wait_for_timeout(300)
    page.keyboard.press('3')
    wait_until(page, lambda: bool(held))
    for route in held:
        route.fulfill(**OK, body=json.dumps({'success': True, 'data': [review(2, '变化')]}))
    page.wait_for_timeout(500)
    ok('self-check: reviews arriving after a choice don’t replace the question', page.locator('[data-review-first]').count() == 0)
    page.keyboard.press('Enter')
    page.wait_for_url('**/collocation-learning', timeout=15000)
    ok('self-check: Enter goes on with the choice', True)
    ctx.close()


def t_selfcheck_reload_after_review(browser):
    """今天复习过的词服务器还算到期：直接打开（刷新）自评页也不再算进去"""
    ctx, page, guest = ready(browser, clock=False)
    due(page, [review(1, '发生')])
    serve(page, '**/api/adaptive/recommendation/*', {'now': recommendation(6, '发现')})
    today = page.evaluate(TODAY)
    page.goto(BASE + '/privacy')
    # 在现有的记录上加（它带着服务器的版本号）：整条换掉的话，页面会当成没同步过，拿服务器那份盖过去
    wait_until(page, lambda: (local(page, guest) or {}).get('version') is not None)
    page.evaluate("([key, extra]) => localStorage.setItem(key, JSON.stringify({ ...JSON.parse(localStorage.getItem(key)), ...extra }))",
                  ['learningSession:' + guest, {'reviewedWordIds': [1], 'reviewDate': today}])
    page.goto(BASE + '/word-learning-entrance')
    page.locator('[data-target-word]').wait_for()
    page.wait_for_timeout(600)
    ok('self-check: words reviewed today aren’t due again after a reload', page.locator('[data-review-first]').count() == 0)
    ctx.close()


def t_dashboard_both_failed(browser):
    """统计和推荐都没取到，重试时推荐先回来：统计还在路上，不先说它没取到"""
    ctx, page, _ = ready(browser, clock=False)
    stats(page)['now'] = 503
    rec = serve(page, '**/api/adaptive/recommendation/*', {'now': 503})
    page.goto(BASE + '/learning-dashboard')
    again = page.get_by_role('button', name='Try again')
    again.wait_for()
    page.wait_for_timeout(800)
    held = []
    page.route('**/api/analytics/user/*/dashboard*', lambda route: held.append(route))
    rec['now'] = recommendation(6, '发现')
    again.click()
    wait_until(page, lambda: startable(page) and held)
    page.wait_for_timeout(300)
    ok('dashboard: numbers still on their way aren’t reported as failed', not text(page, 'Couldn’t load your numbers') and words_today(page) is None)
    held[0].fulfill(**OK, body=json.dumps(stats_body()))
    ok('dashboard: the numbers show when they arrive', wait_until(page, lambda: words_today(page) == 5))
    ctx.close()


def t_dashboard_reviewed_today(browser):
    """今天复习过的词服务器还算到期：看板的到期数和「下次复习」都不算它（同首页）。统计没取到，重试时提示不消失"""
    ctx, page, guest = ready(browser, clock=False)
    due(page, [review(1, '发生')])
    numbers = stats(page)
    body = stats_body()
    body['data'].update(dueReviews=2, dueWordIds=[1, 6])
    numbers['now'] = body
    past = page.evaluate("new Date(Date.now() - 3600e3).toISOString().slice(0, 19).replace('T', ' ')")
    serve(page, '**/api/adaptive/recommendation/*', {'now': {'success': True, 'data': {
        'type': 'all_caught_up', 'priority': 'low', 'word_id': None, 'reason': 'x', 'recommended_module': None,
        'next_review_at': past, 'confidence': 0.5, 'estimated_time': 0, 'recommendationId': None}}})
    today = page.evaluate(TODAY)
    page.goto(BASE + '/privacy')
    wait_until(page, lambda: (local(page, guest) or {}).get('version') is not None)
    page.evaluate("([key, extra]) => localStorage.setItem(key, JSON.stringify({ ...JSON.parse(localStorage.getItem(key)), ...extra }))",
                  ['learningSession:' + guest, {'reviewedWordIds': [1], 'reviewDate': today}])
    page.goto(BASE + '/learning-dashboard')
    ok('dashboard: a word reviewed today isn’t counted as due',
       wait_until(page, lambda: text(page, '1 due') and text(page, 'Check today’s review')))
    body['data'].update(dueReviews=1, dueWordIds=[1])
    page.reload()
    ok('dashboard: only words reviewed today are left, so the next review is tomorrow',
       wait_until(page, lambda: text(page, 'Your next review is tomorrow.')) and not text(page, ' due'))
    body['data'].update(dueReviews=0, dueWordIds=[])
    page.reload()
    ok('dashboard: a word that fell due after the numbers were fetched is still for today',
       wait_until(page, lambda: text(page, 'Check today’s review') and words_today(page) == 5) and not text(page, 'tomorrow'))
    numbers['now'] = 503
    page.reload()
    again = page.get_by_role('button', name='Try again')
    again.wait_for()
    page.route('**/api/analytics/user/*/dashboard*', lambda route: (page.wait_for_timeout(1200), route.fulfill(**OK, body=json.dumps(body))))
    again.click()
    page.wait_for_timeout(400)
    ok('dashboard: the notice stays, with a busy button, while trying again',
       text(page, 'Couldn’t load your numbers') and again.get_attribute('aria-busy') == 'true')
    ok('dashboard: it goes once the numbers are here', wait_until(page, lambda: words_today(page) == 5 and not text(page, 'Couldn’t load your numbers')))
    ctx.close()


def t_selfcheck_new_address(browser):
    """同一个自评页换了地址里的词号：新的推荐没取到时，不能还拿旧词提交"""
    ctx, page, _ = ready(browser, clock=False)
    rec = serve(page, '**/api/adaptive/recommendation/*', {'now': 503})
    due(page, [])
    page.goto(BASE + '/word-learning-entrance?wordId=1')
    page.get_by_text('I can use it in a sentence.').click()
    go_on = page.get_by_role('button', name='Continue')
    ok('self-check: the word in the address is asked', wait_until(page, lambda: go_on.is_enabled()) and text(page, '发生') and rec['count'] == 0)
    page.evaluate("() => { window.next.router.push('/word-learning-entrance'); }")
    ok('self-check: the new suggestion failed: Try again, and the old word cannot be submitted',
       wait_until(page, lambda: page.get_by_role('button', name='Try again').count() == 1)
       and (go_on.count() == 0 or go_on.is_disabled()) and not text(page, '发生'))
    rec['now'] = recommendation(6, '发现')
    page.get_by_role('button', name='Try again').click()
    ok('self-check: Try again asks the new word, nothing chosen yet', wait_until(page, lambda: text(page, '发现')) and go_on.is_disabled())
    ctx.close()


def watch_selfcheck(page):
    starts, ends = [], []

    def observe(request):
        if request.method != 'POST':
            return
        if request.url.endswith('/api/learning/session/start'):
            starts.append(request.post_data_json)
        elif request.url.endswith('/api/learning/session/end'):
            ends.append(request.post_data_json)
    page.on('request', observe)
    return starts, ends


def selfcheck_end(starts, ends):
    sessions = [body['sessionId'] for body in starts if body['moduleType'] == 'entrance']
    if len(sessions) != 1:
        return None
    matching = [body for body in ends if body['sessionId'] == sessions[0]]
    return matching[0] if len(matching) == 1 else None


def t_selfcheck_time_without_waiting(browser):
    """推荐没取到、停了五分钟才重试：这五分钟不算进自评用时"""
    ctx, page, _ = ready(browser)
    rec = serve(page, '**/api/adaptive/recommendation/*', {'now': 503})
    due(page, [])
    starts, ends = watch_selfcheck(page)
    page.goto(BASE + '/word-learning-entrance')
    retry = page.get_by_role('button', name='Try again')
    retry.wait_for()
    page.clock.fast_forward(5 * 60 * 1000)
    waiting = not starts
    rec['now'] = recommendation(6, '发现')
    retry.click()
    page.get_by_text('I can use it in a sentence.').click()
    page.wait_for_timeout(1000)
    page.get_by_role('button', name='Continue').click()
    wait_until(page, lambda: selfcheck_end(starts, ends))
    end = selfcheck_end(starts, ends)
    ok('自评取词失败后重试，等推荐的五分钟不算进会话',
       waiting and end and end['completed'] and 0 < end['activeTimeSeconds'] <= end['durationSeconds'] < 60)
    ctx.close()


def t_selfcheck_time_after_review_card(browser):
    # 推荐已经取到时会话就开始了，停在复习提示卡上的空闲时间也受上限约束。
    ctx, page, _ = ready(browser)
    serve(page, '**/api/adaptive/recommendation/*', {'now': recommendation(6, '发现')})
    due(page, [review(1, '发生')])
    starts, ends = watch_selfcheck(page)
    page.goto(BASE + '/word-learning-entrance')
    new_word = page.get_by_role('button', name='Learn a new word')
    new_word.wait_for()
    wait_until(page, lambda: any(body['moduleType'] == 'entrance' for body in starts))
    page.clock.fast_forward(5 * 60 * 1000)
    page.wait_for_timeout(500)
    ok('停在复习提示卡时尚未提交自评', not ends and not page.get_by_text('I can use it in a sentence.').is_visible())
    new_word.click()
    page.get_by_text('I can use it in a sentence.').click()
    page.wait_for_timeout(500)
    page.get_by_role('button', name='Continue').click()
    wait_until(page, lambda: selfcheck_end(starts, ends))
    end = selfcheck_end(starts, ends)
    ok('选择学新词后只结束一次，五分钟的空闲只计入上限内的部分',
       end and end['completed'] and end['durationSeconds'] >= 300 and 90 <= end['activeTimeSeconds'] < 120)
    ctx.close()


def t_selfcheck_then_exercise(browser):
    ctx, page, _ = ready(browser, clock=False)
    starts, ends = watch_selfcheck(page)
    due(page, [])
    page.goto(BASE + '/word-learning-entrance?wordId=1')
    page.get_by_text('I can use it in a sentence.').click()
    page.wait_for_timeout(1500)
    page.get_by_role('button', name='Continue').click()
    page.wait_for_url('**/exercise', timeout=15000)

    def practice_started():
        return any(body['moduleType'] == 'exercise' and body['wordId'] == 1 and body.get('initialLevel') == 'E'
                   for body in starts)

    entered = wait_until(page, practice_started)
    end = selfcheck_end(starts, ends)
    ok('自评完成一次，进入同一个词的练习并带上所选档位', entered and end and end['completed'])
    ctx.close()


# ---------- 例句拼音 ----------

def t_pinyin_phrase(browser):
    """搭配下面的拼音：只留拼音，不是句子，句首不大写"""
    ctx, page, guest = ready(browser, clock=False)
    seed(page, guest, 1, '发生', 'collocation')
    serve_word(page, [])
    page.goto(BASE + '/collocation-learning')
    ok('phrase: pinyin under the phrase, in lower case', wait_until(page, lambda: text(page, 'fāshēng biànhuà')))
    ctx.close()


def t_pinyin_line(browser):
    ctx, page, guest = ready(browser, clock=False)
    seed(page, guest, 1, '发生', 'sentence')
    serve_word(page, [{'sentence': '“对”，22个。', 'translation': 'x', 'pinyin': "“ 对/duì ”  ， 22/èrshí'èr 个/gè 100%/100% 。"}])
    page.goto(BASE + '/sentence-learning')
    ok('sentence: pinyin line without Chinese characters, slashes or loose punctuation',
       wait_until(page, lambda: text(page, "“duì”, èrshí'èr gè 100%.")))
    ctx.close()



# ---------- 学习页的内容 ----------

def t_word_how_to_write(browser):
    """单字词没有字页：词页上有怎么写和几画；笔画数据里没有这个字时整块不显示"""
    for char, strokes in (('人', '2 strokes'), ('㐀', None)):
        ctx, page, guest = ready(browser, clock=False)
        seed(page, guest, 1, char, 'word')
        page.route(re.compile(r'.*/word/1(\?.*)?$'), lambda r: r.fulfill(**OK, body=json.dumps({
            'id': 1, 'pinyin': 'x', 'definition': 'n. person', 'hanzi': char, 'audio': '', 'collocations': [], 'examples': [],
            'characters': [{'character': char, 'pinyin': 'x', 'definition': 'person', 'audio': ''}]})))
        page.goto(BASE + '/word-learning')
        wait_until(page, lambda: text(page, 'person'))
        if strokes:
            ok('word: a one-character word shows how to write it', wait_until(page, lambda: text(page, 'How to write it') and text(page, strokes))
               and page.get_by_role('button', name='Watch again').count() == 1)
        else:
            ok('word: nothing about writing when there are no strokes for it', wait_until(page, lambda: not text(page, 'How to write it'))
               and page.get_by_role('button', name=re.compile('^(Watch|Try) again$')).count() == 0)
        ctx.close()


def t_sentence_second_in_sight(browser):
    """有两条例句的词：第一条很长、屏幕很矮，也看得出下面还有一条；滚到底第二条完整"""
    ctx, page, guest = ready(browser, clock=False)
    page.set_viewport_size({'width': 375, 'height': 549})
    seed(page, guest, 1, '发生', 'sentence')
    serve_word(page, [{'sentence': '发生' * 24 + '。', 'translation': 'happen ' * 24, 'pinyin': '发生/fāshēng ' * 24 + '。', 'audio': ''},
                      {'sentence': '发生。', 'translation': 'x', 'pinyin': '发生/fāshēng 。', 'audio': ''}])
    page.goto(BASE + '/sentence-learning')
    ok('sentence: the title says how many', wait_until(page, lambda: text(page, '发生 in 2 sentences')))
    second = page.get_by_role('button', name='Play sentence 2')
    gap = lambda where: page.evaluate("""(where) => {
        const screen = document.querySelector('[data-screen-scroll]');
        if (where === 'end') screen.scrollTop = screen.scrollHeight;
        const panel = document.querySelector('[aria-label="Play sentence 2"]').closest('.rounded-panel').getBoundingClientRect();
        const box = screen.getBoundingClientRect();
        return where === 'end' ? box.bottom - panel.bottom : box.bottom - panel.top;
    }""", where)
    second.wait_for()
    ok('sentence: the second one peeks in from below', wait_until(page, lambda: 40 <= gap('start') <= 80))
    ok('sentence: all of the second one at the end', gap('end') >= 0)
    ctx.close()


def t_phrase_slashes(browser):
    """用斜杠连着的长释义在最窄的手机上能换行，不冲出屏幕"""
    ctx, page, guest = ready(browser, clock=False)
    page.set_viewport_size({'width': 320, 'height': 568})
    seed(page, guest, 1, '发生', 'collocation')
    serve_word(page, [])
    page.route(re.compile(r'.*/word/1(\?.*)?$'), lambda r: r.fulfill(**OK, body=json.dumps({
        'id': 1, 'pinyin': 'fāshēng', 'definition': 'x', 'hanzi': '发生', 'audio': '', 'characters': [], 'examples': [],
        'collocations': [{'collocation': '非常 发生', 'pinyin': '', 'translation': 'very interesting/fascinating/amusing', 'audio': ''}]})))
    page.goto(BASE + '/collocation-learning')
    wait_until(page, lambda: text(page, 'fascinating'))
    ok('phrase: a long meaning joined with slashes wraps', page.evaluate("""() => {
        const line = [...document.querySelectorAll('main p')].find(p => p.textContent.includes('fascinating'));
        return line.scrollWidth <= line.clientWidth && line.getBoundingClientRect().right <= 300;
    }"""))
    ctx.close()


SCENARIOS = {name[2:]: fn for name, fn in list(globals().items()) if name.startswith('t_') and callable(fn)}


def main():
    args = sys.argv[1:]
    if '--list' in args:
        print('\n'.join(SCENARIOS))
        return 0
    chosen = {n: f for n, f in SCENARIOS.items() if not args or any(a in n for a in args)}
    with sync_playwright() as p:
        browser = p.chromium.launch(channel='chrome')
        for name, fn in chosen.items():
            try:
                fn(browser)
            except Exception:
                traceback.print_exc()
                ok(f'{name}: scenario raised', False)
        passed = sum(1 for _, good in results if good)
        print(f'\n{passed}/{len(results)} passed', flush=True)
        code = 0 if results and passed == len(results) else 1
        # 不等浏览器关完：新版 Chrome 关闭时、还有被扣住的请求时会一直等（浏览器随驱动进程一起关）
        os._exit(code)


if __name__ == '__main__':
    sys.exit(main())
