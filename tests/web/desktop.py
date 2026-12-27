"""界面的浏览器回归：快捷键（练习页选答案、提交、继续、听发音，自评页选档位，学习页往下走）、没选过输入方式时
电脑默认打字、鼠标点过的按钮不抢回车、进度条和连对、做完一个词的小结、首页的等级选择和列表、注册、断网提示、
每页的标题、地址不存在的页面、小屏上的提示不被挡住、各种屏幕尺寸不横向滚动。用法、前置准备见 tests/README.md「网页浏览器回归」。

  python3 tests/web/desktop.py               # 全部，最后一行应为 N/N passed，退出码 0
  python3 tests/web/desktop.py --list        # 列出场景
  python3 tests/web/desktop.py keys          # 只跑名字里含 keys 的场景

题目、发音由脚本给出（题号是假的，后端照样答成功、但不入库）。
"""
import json
import os
import re
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import pages as P  # noqa: E402
from helpers import (BASE, PASSWORD, account_button, current_identity, local, login, new_user, ok, open_settings,  # noqa: E402
                     register, seed, signed_in_as, skip_intro, wait_until)

DESKTOP = dict(viewport={'width': 1280, 'height': 800})
OPTION = 'button[aria-pressed]'
ROUTES = ('/', '/word-learning-entrance', '/character-learning', '/word-learning', '/collocation-learning', '/sentence-learning',
          '/exercise', '/today-review', '/learning-dashboard', '/settings', '/confusable-words', '/login', '/register', '/privacy')


def question(kind, number, answer='发生', options=('嘴', '发生', '第一', '哪儿'), **extra):
    return {'id': f'test-{number}', 'type': kind, 'question': extra.pop('question', 'happen; occur'), 'correctAnswer': answer,
            'options': list(options), 'optionAudio': {o: '/api/audio/test0.mp3' for o in options}, 'feedback': '', **extra}


FILL = dict(kind='fill_word', answer='生', options=(), question='不愿意发 ( ) 的事情终于出现了。')


def practice(browser, questions, context=None, examples=()):
    """学过词的访客打开练习页，题目由脚本给出"""
    ctx = browser.new_context(**(context or DESKTOP))
    page = ctx.new_page()
    page.set_default_timeout(10000)
    page.goto(BASE + '/')
    skip_intro(page)
    seed(page, current_identity(page), 1, '发生', 'exercise')
    P.serve_word(page, list(examples))
    page.route('**/api/learning/word/1/exercises*', lambda route: route.fulfill(**P.OK, body=json.dumps(
        {'success': True, 'data': {'wordId': 1, 'word': '发生', 'definition': 'happen; occur', 'questions': questions}})))
    page.goto(BASE + '/exercise')
    page.get_by_role('button', name='Check', exact=True).wait_for()
    page.wait_for_timeout(300)
    return ctx, page


def pressed(page):
    """选中的选项（读屏器读到的名字），没选时为 None"""
    return next(iter(option_names(page, '[aria-pressed="true"]')), None)


def option_names(page, which=''):
    """选项读出来的样子：「B. 发生」「B. 发生(correct answer)」。角上的数字（快捷键）读屏器不读，不算"""
    return page.locator(OPTION + which).evaluate_all("""els => els.map(e => {
        const copy = e.cloneNode(true);
        copy.querySelectorAll('[aria-hidden="true"]').forEach(hidden => hidden.remove());
        return copy.textContent;
    })""")


def feedback(page):
    """反馈卡：correct、wrong，没显示时为 None。一步读完：先数再读的话，两步之间卡片可能正好收起"""
    return page.evaluate("document.querySelector('[data-feedback]')?.dataset.feedback ?? null")


def enter_next(page):
    """反馈出来以后按回车。刚换上的主按钮头四分之一秒不收回车（防连按两下），脚本按得比人快，等一下。
    下一题的 Check 不用等：没作答时它是灰的，连按的第二下落不到它上面，选好了马上按就该收（见 check_twice）"""
    page.wait_for_timeout(300)
    page.keyboard.press('Enter')


def so_far(page):
    """进度条：(答对几道, 错过几道, 一共几段)。读屏器听到的「So far: 1 right, 1 missed」"""
    bar = page.locator('[data-round-progress]')
    right, missed = re.fullmatch(r'So far: (\d+) right, (\d+) missed', bar.get_attribute('aria-label')).groups()
    return int(right), int(missed), bar.locator('> span').count()


def bar_colors(page):
    """进度条每一段的底色。换颜色有 0.3 秒过渡"""
    page.wait_for_timeout(400)
    return page.locator('[data-round-progress] > span').evaluate_all('els => els.map(e => getComputedStyle(e).backgroundColor)')


def t_keys_choice(browser):
    ctx, page = practice(browser, [question('definition', 1), question('definition', 2)])
    page.keyboard.press('Enter')
    page.wait_for_timeout(300)
    ok('keys: Enter does nothing before an option is chosen', feedback(page) is None and page.locator(OPTION).count() == 4)
    page.keyboard.press('3')
    ok('keys: 3 chooses the third option', pressed(page) == 'C. 第一')
    page.keyboard.press('b')
    ok('keys: the letter B chooses the second option', pressed(page) == 'B. 发生')
    page.keyboard.press('9')
    ok('keys: a number past the last option is ignored', pressed(page) == 'B. 发生')
    page.keyboard.press('Control+a')
    ok('keys: shortcuts with Ctrl are left to the browser', pressed(page) == 'B. 发生')
    page.keyboard.press('Enter')
    ok('keys: Enter checks the answer', wait_until(page, lambda: feedback(page) == 'correct', 5000))
    page.keyboard.press('1')
    ok('keys: options can’t be changed after checking', feedback(page) == 'correct' and page.locator(f'{OPTION}:not([disabled])').count() == 0)
    page.keyboard.press('Space')
    ok('keys: Space plays the answer', wait_until(page, lambda: page.locator('button[title="Stop"]').count() == 1, 5000))
    enter_next(page)
    ok('keys: Enter goes on to the next question', wait_until(page, lambda: P.text(page, '2 of 2') and feedback(page) is None, 5000))
    ctx.close()


def t_keys_wrong_option(browser):
    ctx, page = practice(browser, [question('definition', 1), question('definition', 2)])
    page.keyboard.press('1')
    page.keyboard.press('Enter')
    ok('wrong: the first wrong answer isn’t revealed', wait_until(page, lambda: P.text(page, 'Not quite'), 5000) and feedback(page) is None)
    page.keyboard.press('1')
    ok('wrong: the crossed-out option can’t be chosen again', pressed(page) is None)
    page.keyboard.press('2')
    page.keyboard.press('Enter')
    ok('wrong: the right answer on the second try', wait_until(page, lambda: P.text(page, 'That’s it!'), 5000))
    missed, todo = bar_colors(page)
    ok('wrong: the question still counts as missed on the progress bar', so_far(page) == (0, 1, 2) and missed != todo)
    enter_next(page)
    wait_until(page, lambda: P.text(page, '2 of 2') and feedback(page) is None, 5000)
    page.keyboard.press('2')
    page.keyboard.press('Enter')
    wait_until(page, lambda: feedback(page) == 'correct', 5000)
    enter_next(page)
    ok('wrong: the question comes back once more', wait_until(page, lambda: P.text(page, 'Again · 1/1') and feedback(page) is None, 5000))
    answer = next(i for i, label in enumerate(option_names(page), 1) if '发生' in label)
    page.keyboard.press(str(answer))
    page.keyboard.press('Enter')
    ok('wrong: right the second time round counts as right, in the same colour as the others',
       wait_until(page, lambda: feedback(page) == 'correct' and so_far(page) == (2, 0, 2), 5000)
       and len(set(bar_colors(page))) == 1 and bar_colors(page)[0] not in (missed, todo))
    ctx.close()


def t_keys_after_mouse(browser):
    """鼠标和键盘混着用：按键选了答案，回车就是提交，不是再点一次鼠标点过的、Tab 停着的按钮"""
    ctx, page = practice(browser, [question('definition', 1), question('definition', 2)])
    page.locator(OPTION).first.click()
    page.keyboard.press('2')
    page.keyboard.press('Enter')
    ok('mixed: mouse on A, then 2 and Enter submits B', wait_until(page, lambda: feedback(page) == 'correct', 5000))
    enter_next(page)
    wait_until(page, lambda: P.text(page, '2 of 2') and feedback(page) is None, 5000)
    page.get_by_role('button', name='Back to home').focus()
    page.keyboard.press('2')
    page.keyboard.press('Enter')
    ok('mixed: focus on Home, then 2 and Enter submits too', wait_until(page, lambda: feedback(page) == 'correct', 5000) and page.url.endswith('/exercise'))
    page.keyboard.press('Shift+Space')
    page.wait_for_timeout(300)
    ok('mixed: Shift+Space is left to the browser', page.locator('button[title="Stop"]').count() == 0)
    ctx.close()


def t_compare_twice(browser):
    """辨析页：展开讲解以后同一个位置变成「做完了」，连点两下不能直接离开"""
    ctx = browser.new_context(**DESKTOP)
    page = ctx.new_page()
    page.set_default_timeout(10000)
    page.goto(BASE + '/')
    skip_intro(page)
    P.pairs(page, P.LONG_DIFFERENCE)
    page.goto(BASE + '/confusable-words?from=exercise')
    page.get_by_role('button', name='See the difference').dblclick()
    page.wait_for_timeout(500)
    ok('compare: a double click opens the comparison and stays', '/confusable-words' in page.url and P.text(page, 'The difference'))
    page.reload()
    expand = page.get_by_role('button', name='See the difference')
    expand.wait_for()
    top = expand.bounding_box()['y']
    expand.click()
    page.wait_for_timeout(800)
    ok('compare: the focus moves to the explanation', page.evaluate("document.activeElement.innerText || ''").strip().startswith('The difference'))
    # 展开以后先带去小测：一展开主按钮就是「See my progress」的话，讲解、小测没看就走了
    check = page.get_by_role('button', name='Quick check')
    ok('compare: the main button stays where it was', abs(check.bounding_box()['y'] - top) < 1)
    question = page.locator('[data-quiz-question]')
    # 滚到第一题，主按钮收起来（要带去的题就在眼前）；焦点停在它上面的话交给那道题。滚回讲解再出现
    scroll = "document.querySelector('[data-screen-scroll]')"
    check.focus()
    page.evaluate(scroll + '.scrollTo(0, 99999)')
    ok('compare: the main button folds away once the questions are in view, and the focus goes to the question',
       wait_until(page, lambda: check.count() == 0, 3000) and question.first.evaluate('e => e === document.activeElement'))
    page.evaluate(scroll + '.scrollTo(0, 0)')
    ok('compare: and is back above them', wait_until(page, lambda: check.count() == 1, 3000))
    page.wait_for_timeout(300)
    page.evaluate('document.activeElement.blur()')
    page.keyboard.press('Enter')
    ok('compare: Enter goes to the first question, not away', wait_until(page, lambda: question.first.evaluate('e => e === document.activeElement'), 3000)
       and '/confusable-words' in page.url)
    page.route('**/api/confusable/exercise/record', lambda r: r.fulfill(**P.OK, body='{"success": true, "is_correct": true}'))
    question.nth(0).locator('button').first.click()
    page.wait_for_timeout(600)
    page.keyboard.press('Enter')
    ok('compare: halfway, Enter goes to the next question', wait_until(page, lambda: question.nth(1).evaluate('e => e === document.activeElement'), 3000)
       and '/confusable-words' in page.url and page.get_by_role('button', name='Skip and see my progress').count() == 1)
    question.nth(1).locator('button').first.click()
    page.get_by_role('button', name='See my progress', exact=True).wait_for()
    page.wait_for_timeout(600)
    page.keyboard.press('Enter')
    ok('compare: Enter goes on', wait_until(page, lambda: page.url.endswith('/learning-dashboard'), 8000))
    # 一对对看的时候左右键换一对，到头不动
    page.goto(BASE + '/confusable-words')
    page.get_by_text('1 of 3').wait_for()
    page.keyboard.press('ArrowLeft')
    page.keyboard.press('ArrowRight')
    ok('compare: the arrow keys change the pair', wait_until(page, lambda: P.text(page, '2 of 3'), 3000))
    ctx.close()


def t_check_twice(browser):
    """Check 和 Continue 在同一个位置：连点两下 Check、连按两次回车，都要停在反馈上"""
    phone = dict(viewport={'width': 390, 'height': 844}, is_mobile=True, has_touch=True)
    ctx, page = practice(browser, [question('definition', 1), question('definition', 2)], phone)
    page.locator(OPTION).nth(1).click()
    box = page.get_by_role('button', name='Check', exact=True).bounding_box()
    x, y = box['x'] + box['width'] / 2, box['y'] + box['height'] / 2
    page.touchscreen.tap(x, y)
    page.wait_for_timeout(200)
    page.touchscreen.tap(x, y)
    page.wait_for_timeout(500)
    ok('check twice: a double tap stays on the feedback', feedback(page) == 'correct' and P.text(page, '1 of 2'))
    page.touchscreen.tap(x, y)
    ok('check twice: the next tap goes on', wait_until(page, lambda: P.text(page, '2 of 2') and feedback(page) is None, 5000))
    # 认得的词有人选得很快：离刚才点 Continue 不到半秒，这一题的第一下 Check 也要算数
    page.locator(OPTION).nth(1).tap()
    page.touchscreen.tap(x, y)
    ok('check twice: but a quick answer to the next question counts the first time', wait_until(page, lambda: feedback(page) == 'correct', 2000))
    ctx.close()
    ctx, page = practice(browser, [question('definition', 1), question('definition', 2)])
    page.keyboard.press('2')
    page.keyboard.press('Enter')
    page.wait_for_timeout(120)
    page.keyboard.press('Enter')
    page.wait_for_timeout(500)
    ok('check twice: Enter twice in a row stays on the feedback too', feedback(page) == 'correct' and P.text(page, '1 of 2'))
    ctx.close()


def t_other_layouts(browser):
    """泰文键盘：数字键打出来的不是数字，按键的位置认"""
    ctx, page = practice(browser, [question('definition', 1)])

    def press(key, code):
        page.evaluate("([key, code]) => document.body.dispatchEvent(new KeyboardEvent('keydown', { key, code, bubbles: true, cancelable: true }))", [key, code])
    press('/', 'Digit2')
    ok('layouts: the key in the place of 2 chooses the second option', pressed(page) == 'B. 发生')
    press('ฟ', 'KeyA')
    ok('layouts: the key in the place of A chooses the first option', pressed(page) == 'A. 嘴')
    ctx.close()


def t_pinyin_typed(browser):
    """没切中文输入法就按了回车：不算答错，提示要打汉字"""
    ctx, page = practice(browser, [question(number=1, **FILL)])
    sent = []
    page.on('request', lambda r: sent.append(r.url) if '/exercise/record' in r.url else None)
    box = page.locator('[data-fill-input]')
    note = page.locator('[data-need-hanzi]')
    box.fill('sheng')
    page.keyboard.press('Shift+Enter')
    page.wait_for_timeout(300)
    ok('pinyin: Shift+Enter does nothing', feedback(page) is None and note.count() == 0)
    page.evaluate("window.__off = 0; new MutationObserver(() => { window.__off += 1; }).observe(document.querySelector('[data-fill-input]'), {attributeFilter: ['disabled']})")
    page.keyboard.press('Enter')
    ok('pinyin: asks for a character instead of marking it wrong', wait_until(page, lambda: note.count() == 1, 3000) and feedback(page) is None and not sent)
    # 像真人一样接着打：旧的拼音已经选中，直接被换掉
    page.wait_for_timeout(200)
    # iPhone 上输入框一禁用键盘就收起来，脚本再聚焦也弹不出来
    ok('pinyin: the box is never disabled, so the iPhone keyboard stays up', page.evaluate('window.__off') == 0)
    # 提示出来以后又点了一下输入框：选中没了，汉字插进拼音中间
    page.keyboard.press('End')
    page.keyboard.type('生')
    page.keyboard.press('Enter')
    page.wait_for_timeout(300)
    ok('pinyin: a character mixed with pinyin is not marked wrong either', box.input_value() == 'sheng生' and note.count() == 1 and feedback(page) is None and not sent)
    page.keyboard.type('生')
    page.keyboard.press('Enter')
    ok('pinyin: the character is then checked as the first try', wait_until(page, lambda: feedback(page) == 'correct', 5000) and note.count() == 0)
    ctx.close()


def t_enter_after_failed_save(browser):
    """最后一题填字答错、作答没存上：提示写着点 Continue 重试，回车也得是 Continue"""
    ctx, page = practice(browser, [question(number=1, **FILL)])
    down = {'now': True}
    page.route('**/api/learning/exercise/record', lambda r: r.abort() if down['now'] else r.fallback())
    page.route('**/api/confusable/for-word/*', lambda r: r.fulfill(**P.OK, body='{"success": true, "pair_id": null}'))
    for again in (True, False):
        page.locator('[data-fill-input]').fill('错')
        page.keyboard.press('Enter')
        wait_until(page, lambda: feedback(page) == 'wrong', 5000)
        page.locator('[data-feedback-continue]').click()
        if again:
            wait_until(page, lambda: P.text(page, 'Again · ') and feedback(page) is None, 5000)
    ok('unsaved: says the answers weren’t saved', wait_until(page, lambda: page.locator('[data-save-error]').count() == 1, 15000))
    ok('unsaved: the button and the key hint say Enter tries again', page.get_by_role('button', name='Try again', exact=True).count() == 1
       and re.match(r'Enter\s+try again', page.locator('kbd').first.locator('xpath=..').inner_text()) is not None)
    down['now'] = False
    enter_next(page)
    ok('unsaved: Enter tries again and finishes', wait_until(page, lambda: page.locator('[data-summary]').count() == 1, 15000))
    ctx.close()


def t_speaker_keeps_focus(browser):
    """发音还在加载时按钮留着焦点：接着按回车是停下，不是跳到下一题"""
    ctx, page = practice(browser, [question('definition', 1), question('definition', 2)])
    page.evaluate("""() => {
        const play = HTMLMediaElement.prototype.play;
        HTMLMediaElement.prototype.play = function () { return new Promise(r => setTimeout(r, 600)).then(() => play.call(this)); };
    }""")
    page.keyboard.press('2')
    page.keyboard.press('Enter')
    wait_until(page, lambda: feedback(page) == 'correct', 5000)
    page.wait_for_timeout(600)
    page.locator('button[title^="Play"]').first.focus()
    page.keyboard.press('Enter')
    page.wait_for_timeout(200)
    page.keyboard.press('Enter')
    page.wait_for_timeout(300)
    ok('speaker: Enter again while it loads stays on this question', feedback(page) == 'correct' and P.text(page, '1 of 2'))
    ctx.close()


def t_first_visit(browser):
    """第一次来：引导弹层的按钮看得出来、横屏上够得着；小屏上不用滚就看得到能选等级"""
    phone = dict(is_mobile=True, has_touch=True)
    ctx = browser.new_context(viewport={'width': 568, 'height': 320}, **phone)
    page = ctx.new_page()
    page.set_default_timeout(10000)
    page.goto(BASE + '/')
    dialog = page.get_by_role('dialog')
    dialog.wait_for()
    page.wait_for_timeout(300)
    ok('first visit: the guide starts from its top on a short screen', dialog.get_by_role('button', name='Skip').bounding_box()['y'] >= 0)
    dialog.get_by_role('radio', name='HSK 1').tap()
    dialog.get_by_role('button', name='Next').tap()
    page.wait_for_timeout(300)
    ok('first visit: every page of the guide starts from its top', dialog.get_by_role('button', name='Skip').bounding_box()['y'] >= 0)
    back = dialog.get_by_role('button', name='Back')
    back.scroll_into_view_if_needed()
    ok('first visit: the guide scrolls to its buttons', back.bounding_box()['y'] + back.bounding_box()['height'] <= 320)
    # 返回是个没有底色的箭头：颜色和面板分得开，够手指点
    size = back.bounding_box()
    ok('first visit: Back stands out from the card and is big enough to tap', size['width'] >= 44 and size['height'] >= 44
       and back.locator('svg').evaluate('e => getComputedStyle(e).color') != dialog.evaluate('e => getComputedStyle(e).backgroundColor'))
    ctx.close()
    ctx = browser.new_context(viewport={'width': 375, 'height': 549}, **phone)
    page = ctx.new_page()
    page.set_default_timeout(10000)
    page.goto(BASE + '/')
    skip_intro(page)
    level, start = page.get_by_role('radio', name='HSK 3').bounding_box(), page.get_by_role('button', name='Start my first word').bounding_box()
    ok('first visit: the level choice shows without scrolling', level['y'] + level['height'] <= start['y'])
    ctx.close()


def t_taps_do_not_carry_over(browser):
    """连点两下按钮，第二下落在新页（或引导收起后露出来的首页）同一处的按钮上：不收，一次只走一步。隔得久的照常收"""
    ctx = browser.new_context(viewport={'width': 390, 'height': 844}, has_touch=True, is_mobile=True)
    page = ctx.new_page()
    page.set_default_timeout(10000)

    def twice(name, gap=150):
        button = page.get_by_role('button', name=name, exact=True).last
        button.wait_for()
        page.wait_for_timeout(700)
        box = button.bounding_box()
        x, y = box['x'] + box['width'] / 2, box['y'] + box['height'] / 2
        page.touchscreen.tap(x, y)
        page.wait_for_timeout(gap)
        page.touchscreen.tap(x, y)
        page.wait_for_timeout(1500)
        return page.url.replace(BASE, '')

    page.goto(BASE + '/')
    page.get_by_role('dialog').get_by_role('radio', name='HSK 4').click()
    for _ in range(3):
        page.get_by_role('button', name='Next', exact=True).click()
    ok('taps: tapping Get started twice stays on the home page', twice('Get started') == '/')
    skip_intro(page)
    seed(page, current_identity(page), 1, '发生', 'character')
    P.serve_word(page, [])
    page.goto(BASE + '/character-learning')
    for here in ('/word-learning', '/collocation-learning', '/sentence-learning'):
        ok(f'taps: tapping Continue twice goes one page on, to {here}', twice('Continue') == here)
    page.goto(BASE + '/login')
    page.get_by_role('button', name='Privacy policy').click()
    page.wait_for_url('**/privacy')
    ok('taps: tapping the way back twice goes back one page', twice('Back') == '/login')
    # 404 页的主按钮和首页的标签栏在屏幕同一处
    page.goto(BASE + '/no-such-page')
    ok('taps: tapping Back to home twice does not press a tab', twice('Back to home') == '/')
    ctx.close()


def t_scroll_from_outside(browser):
    """电脑上应用是窗口中间的一个面板：鼠标停在面板外面也能滚，没点过面板时翻页键也管用"""
    ctx = browser.new_context(**DESKTOP)
    page = ctx.new_page()
    page.goto(BASE + '/privacy')
    page.get_by_role('heading', level=1).wait_for()
    scrolled = lambda: page.locator('[data-screen-scroll]').evaluate('e => e.scrollTop')
    page.mouse.move(100, 400)
    page.mouse.wheel(0, 300)
    ok('scroll: the wheel works beside the panel', wait_until(page, lambda: scrolled() == 300))
    page.keyboard.press('PageDown')
    ok('scroll: Page Down works before anything is clicked', wait_until(page, lambda: scrolled() > 600))
    page.keyboard.press('Home')
    ok('scroll: Home goes back to the top', wait_until(page, lambda: scrolled() == 0))
    page.mouse.move(640, 400)
    page.mouse.wheel(0, 200)
    ok('scroll: and the wheel moves it once over the panel', wait_until(page, lambda: scrolled() == 200))
    ctx.close()


def t_level_unknown(browser):
    """学过的人，统计还没回来（或取不到）：不知道是哪一级，设置页两个都不选中，首页不拿四级的进度冒充"""
    ctx, page, guest = P.ready(browser, clock=False)
    P.due(page, [])
    answer = P.stats(page, studied=37)
    answer['now'] = 503
    page.goto(BASE + '/settings')

    def checked():
        return [n for n in (3, 4) if page.get_by_role('radio', name=f'HSK {n}').get_attribute('aria-checked') == 'true']
    page.get_by_role('radio', name='HSK 3').wait_for()
    ok('level: none shown as chosen while it isn’t known, and it says why',
       wait_until(page, lambda: P.text(page, 'Couldn’t load your level.')) and checked() == [])
    page.route('**/api/users/*/hsk-level', lambda route: route.abort())
    page.get_by_role('radio', name='HSK 3').click()
    page.get_by_text('Couldn’t save your level').wait_for()
    page.wait_for_timeout(500)
    ok('level: still not known after a choice that couldn’t be saved', checked() == [])
    P.tab(page, 'Learn')
    page.get_by_role('button', name='Learn a new word').wait_for()
    page.wait_for_timeout(500)
    ok('level: the home page doesn’t guess either', 'HSK' not in page.locator('main').inner_text())
    page.unroute('**/api/users/*/hsk-level')
    answer['now'] = P.stats_body(37)
    page.reload()
    shown = wait_until(page, lambda: P.text(page, '37 of 600'), 8000)
    P.tab(page, 'Settings')
    ok('level: shown once it is known', shown and wait_until(page, lambda: checked() == [4], 8000))
    ctx.close()


def t_compare_next_pair(browser):
    """辨析页看完一对换下一对：从头看起"""
    ctx = browser.new_context(viewport={'width': 844, 'height': 390}, is_mobile=True, has_touch=True)
    page = ctx.new_page()
    page.set_default_timeout(10000)
    page.goto(BASE + '/')
    skip_intro(page)
    P.pairs(page, P.LONG_DIFFERENCE)
    page.goto(BASE + '/confusable-words')
    page.get_by_role('button', name='See the difference').click()
    page.wait_for_timeout(800)
    scroll = "document.querySelector('[data-screen-scroll]')"
    # 停在讲解中间：到了小测，翻页按钮和主按钮一起收起
    page.evaluate(scroll + '.scrollTo(0, 500)')
    page.wait_for_timeout(200)
    before = page.evaluate(scroll + '.scrollTop')
    page.get_by_role('button', name='Next pair').click()
    page.wait_for_timeout(300)
    ok('compare: the next pair starts from the top', before > 0 and page.evaluate(scroll + '.scrollTop') == 0)
    # 翻页按钮：第一对没有「上一对」，最后一对没有「下一对」；看完最后一对，主按钮回首页
    turn = lambda name: page.get_by_role('button', name=name)
    ok('compare: both arrows in the middle', turn('Previous pair').count() == 1 and turn('Next pair').count() == 1)
    page.wait_for_timeout(600)
    turn('Next pair').click()
    page.get_by_text('3 of 3').wait_for()
    ok('compare: no next arrow on the last pair', turn('Previous pair').count() == 1 and turn('Next pair').count() == 0)
    page.wait_for_timeout(600)
    turn('See the difference').click()
    page.route('**/api/confusable/exercise/record', lambda r: r.fulfill(**P.OK, body='{"success": true, "is_correct": true}'))
    for i in (0, 1):
        page.locator('[data-quiz-question]').nth(i).locator('button').first.click()
    page.wait_for_timeout(700)
    ok('compare: after the last pair the main button goes home', turn('Next pair').count() == 0)
    turn('Back to home').click()
    ok('compare: and it does', wait_until(page, lambda: page.url.rstrip('/') == BASE.rstrip('/'), 8000))
    ctx.close()


def t_keys_held_down(browser):
    ctx, page = practice(browser, [question('definition', 1), question('definition', 2)])
    page.keyboard.press('2')
    page.keyboard.down('Enter')
    wait_until(page, lambda: feedback(page) == 'correct', 5000)
    # 按住的时间要超过「换上来的按钮头四分之一秒不收回车」，不然查不出按住不放算不算
    for _ in range(14):
        page.keyboard.down('Enter')
        page.wait_for_timeout(60)
    page.keyboard.up('Enter')
    page.wait_for_timeout(400)
    ok('held: holding Enter doesn’t skip the feedback', feedback(page) == 'correct' and P.text(page, '1 of 2'))
    ctx.close()


def t_mouse_then_enter(browser):
    ctx, page = practice(browser, [question('definition', 1), question(number=2, **FILL)])
    page.locator(OPTION).nth(1).click()
    page.keyboard.press('Enter')
    ok('mouse: Enter checks after an option was clicked', wait_until(page, lambda: feedback(page) == 'correct', 5000))
    page.locator('button[title^="Play"]').first.click()
    wait_until(page, lambda: page.locator('button[title="Stop"]').count() == 1, 5000)
    enter_next(page)
    ok('mouse: Enter still continues after the speaker was clicked', wait_until(page, lambda: P.text(page, '2 of 2'), 5000))
    # 用 Tab 移过去的按钮，回车归它
    page.get_by_role('button', name='Write instead').focus()
    page.keyboard.press('Enter')
    ok('tab: Enter activates the focused button', wait_until(page, lambda: page.get_by_role('button', name='Type instead').count() == 1, 5000))
    ctx.close()


def t_type_by_default(browser):
    ctx, page = practice(browser, [question(number=1, **FILL)])
    box = page.locator('[data-fill-input]')
    ok('type: typing is the default with a mouse', box.count() == 1)
    ok('type: the cursor is already in the box', page.evaluate("document.activeElement?.hasAttribute('data-fill-input')"))
    page.keyboard.type('1')
    ok('type: number keys type into the box', box.input_value() == '1')
    box.fill('错')
    page.keyboard.press('Enter')
    ok('type: Enter checks', wait_until(page, lambda: feedback(page) == 'wrong', 5000))
    enter_next(page)
    ok('type: Enter starts copying the character', wait_until(page, lambda: P.text(page, 'Type this character:'), 5000))
    ok('type: the cursor is back in the box', page.evaluate("document.activeElement?.hasAttribute('data-fill-input')"))
    box.fill('生')
    page.keyboard.press('Enter')
    ok('type: right after copying', wait_until(page, lambda: P.text(page, 'That’s it!'), 5000))
    page.reload()
    page.get_by_role('button', name='Write instead').click()
    page.reload()
    ok('type: choosing to write is remembered', wait_until(page, lambda: page.get_by_role('button', name='Type instead').count() == 1, 5000))
    ctx.close()


def t_write_by_default_on_phones(browser):
    phone = dict(viewport={'width': 390, 'height': 844}, is_mobile=True, has_touch=True)
    ctx, page = practice(browser, [question(number=1, **FILL)], phone)
    ok('phone: handwriting is the default', page.get_by_role('button', name='Type instead').count() == 1)
    ok('phone: no keyboard hints', not page.locator('kbd').first.is_visible() if page.locator('kbd').count() else True)
    page.get_by_role('button', name='Type instead').tap()
    ok('phone: Type instead goes straight into the box', page.evaluate("document.activeElement?.hasAttribute('data-fill-input') === true"))
    ctx.close()


def t_streak(browser):
    ctx, page = practice(browser, [question('definition', 1), question('definition', 2), question('definition', 3)])
    seen = []
    for n in range(1, 4):
        wait_until(page, lambda: P.text(page, f'{n} of 3') and feedback(page) is None, 5000)
        page.keyboard.press('2')
        page.keyboard.press('Enter')
        wait_until(page, lambda: feedback(page) == 'correct', 5000)
        found = re.search(r'(\d) in a row', page.locator('[data-feedback]').inner_text())
        seen.append(found.group(1) if found else None)
        if n < 3:
            enter_next(page)
    ok('streak: shown from the second right answer in a row', seen == [None, '2', '3'])
    ok('streak: every question counts as right on the progress bar', so_far(page) == (3, 0, 3) and len(set(bar_colors(page))) == 1)
    ctx.close()


def t_home_level(browser):
    ctx = browser.new_context(**DESKTOP)
    page = ctx.new_page()
    page.set_default_timeout(10000)
    page.goto(BASE + '/')
    skip_intro(page)
    level = lambda n: page.get_by_role('radio', name=f'HSK {n}')
    ok('home: the level answered in the intro is the one chosen', level(4).get_attribute('aria-checked') == 'true')
    wait_until(page, lambda: P.text(page, 'Your first word'), 5000)
    first = P.face(page)
    level(3).click()
    ok('home: HSK 3 changes the title and the first word',
       wait_until(page, lambda: P.text(page, 'Learn HSK\u00a03 words') and P.text(page, 'Your first word') and P.face(page) not in (None, first), 5000))
    page.wait_for_timeout(800)
    page.reload()
    ok('home: the level is remembered', wait_until(page, lambda: P.text(page, 'Learn HSK\u00a03 words'), 5000))
    ok('home: no sideways scrolling', page.evaluate('document.documentElement.scrollWidth <= innerWidth'))
    ctx.close()


def t_home_list(browser):
    ctx, page, guest = P.ready(browser, clock=False)
    seed(page, guest, 1, '发生', 'word')
    P.serve_word(page, [])
    due = P.due(page, [P.review(2, '变化')])
    P.stats(page, studied=37)
    page.goto(BASE + '/')
    ok('home: the word that is due, not the last one', wait_until(page, lambda: P.text(page, 'Due today') and P.face(page) == '变化', 5000)
       and not P.text(page, 'Last studied'))
    ok('home: how many are due and how far along', wait_until(page, lambda: P.text(page, '1 word to review') and P.text(page, '37 of 600'), 5000))
    ok('home: the main button reviews first', page.get_by_role('button', name='Review 1 word', exact=True).count() == 1)
    due['now'] = 503
    page.reload()
    ok('home: says so when the reviews can’t be checked, with the last word and its pinyin',
       wait_until(page, lambda: P.text(page, 'Couldn’t load your reviews') and P.text(page, 'Last studied') and P.text(page, 'fāshēng'), 15000))
    due['now'] = {'success': True, 'data': [], 'nextWord': {'wordId': 6, 'word': '发现'}}
    page.get_by_role('button', name='Try again').click()
    ok('home: Try again checks once more', wait_until(page, lambda: P.text(page, 'No reviews due today.') and P.text(page, 'Ready for a new word?'), 5000))
    ok('home: the next word is up next, not the last one', wait_until(page, lambda: P.text(page, 'Up next') and P.face(page) == '发现', 5000)
       and not P.text(page, 'Last studied'))
    ctx.close()


# ---------- 做完一个词的小结 ----------

def finish_word(browser, review=False, pair=None, next_review='2030-01-01 08:00:00', context=None, still_due=None):
    """两道题：第一题先选错再选对，第二题一次选对，最后再考一次第一题；停在收尾之后"""
    ctx, page = practice(browser, [question('definition', 1), question('definition', 2)], context)
    guest = current_identity(page)
    if still_due is not None:
        P.due(page, still_due)
    page.route('**/api/confusable/for-word/*', lambda r: r.fulfill(**P.OK, body=json.dumps({'success': True, 'pair_id': pair, 'attempted': False})))
    page.route('**/api/analytics/user/*/progress*', lambda r: r.fulfill(
        **P.OK, body=json.dumps({'success': True, 'data': [{'wordId': 1, 'nextReview': next_review}]})) if next_review else r.abort())
    if review:
        page.goto(BASE + '/privacy')
        seed(page, guest, 1, '发生', 'exercise', when='2031-01-01T00:00:00.000Z', extra={'reviewMode': True})
        page.goto(BASE + '/exercise')
        page.get_by_role('button', name='Check', exact=True).wait_for()
        page.wait_for_timeout(300)
    first = True
    for _ in range(3):
        if first:
            page.locator(OPTION).first.click()
            page.get_by_role('button', name='Check', exact=True).click()
            wait_until(page, lambda: P.text(page, 'Not quite'), 5000)
            first = False
        page.locator(OPTION).filter(has_text='发生').click()
        page.get_by_role('button', name='Check', exact=True).click()
        wait_until(page, lambda: feedback(page) == 'correct', 5000)
        page.locator('[data-feedback-continue]').click()
        wait_until(page, lambda: feedback(page) is None, 8000)
        page.wait_for_timeout(200)
    return ctx, page, guest


def t_summary(browser):
    ctx, page, guest = finish_word(browser)
    summary = page.locator('[data-summary]')
    ok('summary: shows after the last question', wait_until(page, lambda: summary.count() == 1, 8000) and page.url.endswith('/exercise'))
    shown = summary.inner_text()
    ok('summary: counts first answers only (not the second try or Again)', re.search(r'1 of 2\s+right on the first try', shown) is not None
       and 'You missed 1 of 2 questions' in shown)
    ok('summary: the next review', '发生 comes back on Jan 1' in shown.replace('\u00a0', ' ') and 'Tuesday, January 1' in shown)
    page.keyboard.press('Space')
    ok('summary: Space plays the word', wait_until(page, lambda: page.locator('button[title="Stop"]').count() == 1, 5000))
    before = local(page, guest)
    page.get_by_role('button', name='See my progress').click()
    page.wait_for_url('**/learning-dashboard')
    page.wait_for_timeout(1000)
    ok('summary: See my progress opens the dashboard; the learning position isn’t written again (another device may be ahead)',
       (local(page, guest) or {}).get('lastUpdated') == before.get('lastUpdated'))
    page.go_back()
    page.wait_for_timeout(800)
    ok('summary: Back doesn’t start the finished word again', not page.url.endswith('/exercise'))
    ctx.close()


def t_summary_next_word(browser):
    ctx, page, _ = finish_word(browser, next_review=None)
    wait_until(page, lambda: page.locator('[data-summary]').count() == 1, 8000)
    shown = page.locator('[data-summary]').inner_text().replace('\u00a0', ' ')
    ok('summary: without a next review it just leaves the date out', '发生 is done for today' in shown and 'comes back' not in shown
       and page.get_by_role('img', name='Next review').count() == 0 and 'right on the first try' in shown)
    page.keyboard.press('Enter')
    page.wait_for_url('**/word-learning-entrance')
    ok('summary: Enter goes on to the next word', True)
    ctx.close()


def t_summary_review(browser):
    ctx, page, guest = finish_word(browser, review=True)
    wait_until(page, lambda: page.locator('[data-summary]').count() == 1, 8000)
    ok('summary: a finished review is marked as done today', 1 in (local(page, guest) or {}).get('reviewedWordIds', []))
    page.get_by_role('button', name='Back to home').click()
    page.wait_for_url(BASE + '/')
    ok('summary: Back to home ends the review', wait_until(page, lambda: not (local(page, guest) or {}).get('reviewMode'), 5000))
    ctx.close()


def t_summary_review_on(browser):
    ctx, page, _ = finish_word(browser, review=True, next_review='2020-01-01 08:00:00')
    wait_until(page, lambda: page.locator('[data-summary]').count() == 1, 8000)
    ok('summary: a review due again shows as tomorrow (today’s list leaves it out)', 'comes back tomorrow' in page.locator('[data-summary]').inner_text().replace('\u00a0', ' '))
    P.due(page, [P.review(1, '发生'), P.review(2, '突然')])
    page.keyboard.press('Enter')
    page.wait_for_url('**/word-learning')
    ok('summary: Continue reviewing goes straight to the next word due, not the one just done',
       wait_until(page, lambda: (local(page, current_identity(page)) or {}).get('wordId') == 2, 5000))
    page.go_back()
    page.wait_for_timeout(800)
    ok('summary: Back from there doesn’t start the finished word again', not page.url.endswith('/exercise'))
    ctx.close()


def t_summary_last_review(browser):
    """今天最后一个到期的词：按钮写 Finish，不再说「接着复习」；还有的话写剩几个"""
    ctx, page, _ = finish_word(browser, review=True, still_due=[P.review(1, '发生')])
    summary = page.locator('[data-summary]')
    wait_until(page, lambda: summary.count() == 1, 8000)
    ok('summary: after the last review due the button says Finish', page.get_by_role('button', name='Finish').count() == 1
       and page.get_by_role('button', name='Continue reviewing').count() == 0)
    ctx.close()
    ctx, page, _ = finish_word(browser, review=True, still_due=[P.review(1, '发生'), P.review(2, '突然'), P.review(3, '变化')])
    summary = page.locator('[data-summary]')
    wait_until(page, lambda: summary.count() == 1, 8000)
    ok('summary: says how many are left (the one just done doesn’t count)', re.search(r'2\s+words still due today', summary.inner_text()) is not None
       and page.get_by_role('button', name='Continue reviewing').count() == 1)
    ctx.close()


def t_summary_pair_first(browser):
    ctx, page, _ = finish_word(browser, pair=1)
    page.wait_for_url('**/confusable-words?pair=1&from=exercise')
    ok('summary: a word with an easily confused pair goes there instead', page.locator('[data-summary]').count() == 0)
    ctx.close()


def t_summary_reload(browser):
    """小结页刷新：回到这个词的练习，不停在空白页"""
    ctx, page, _ = finish_word(browser)
    wait_until(page, lambda: page.locator('[data-summary]').count() == 1, 8000)
    page.reload()
    ok('summary: reloading brings back the practice', wait_until(page, lambda: P.text(page, '1 of 2') and page.locator(OPTION).count() == 4, 10000))
    ctx.close()


# ---------- 自评页、学习页的键盘操作 ----------

def t_keys_self_check(browser):
    ctx, page, guest = P.ready(browser, clock=False)
    page.set_viewport_size(DESKTOP['viewport'])
    P.due(page, [])
    P.serve(page, '**/api/adaptive/recommendation/*', {'now': P.recommendation(1, '发生')})
    page.goto(BASE + '/word-learning-entrance')
    page.locator('[data-target-word]').wait_for()
    page.wait_for_timeout(300)
    page.keyboard.press('Enter')
    page.wait_for_timeout(300)
    ok('self-check: Enter does nothing before a choice', page.url.endswith('/word-learning-entrance'))
    page.keyboard.press('3')
    ok('self-check: 3 chooses the third answer', page.locator('input[name="vks-level"]').nth(2).is_checked())
    page.locator('input[name="vks-level"]').nth(2).focus()
    page.keyboard.press('ArrowUp')
    ok('self-check: arrow keys move the choice', page.locator('input[name="vks-level"]').nth(1).is_checked())
    page.keyboard.press('Enter')
    page.wait_for_url('**/word-learning', timeout=15000)
    ok('self-check: Enter goes on to the matching step', True)
    ctx.close()


def t_keys_study_pages(browser):
    ctx, page, guest = P.ready(browser, clock=False)
    page.set_viewport_size(DESKTOP['viewport'])
    P.serve_word(page, [])
    page.goto(BASE + '/privacy')
    seed(page, guest, 1, '发生', 'character', when='2031-01-01T00:00:00.000Z')
    page.goto(BASE + '/character-learning')
    page.get_by_role('button', name='Continue', exact=True).wait_for()
    page.wait_for_timeout(500)
    page.keyboard.press('Space')
    ok('study: Space plays the word', wait_until(page, lambda: page.locator('button[title="Stop"]').count() == 1, 5000))
    seen = []
    for route in ('word-learning', 'collocation-learning', 'sentence-learning', 'exercise'):
        page.keyboard.press('Enter')
        page.wait_for_url(f'**/{route}', timeout=10000)
        page.get_by_role('button', name={'sentence-learning': 'Start practice', 'exercise': 'Check'}.get(route, 'Continue'), exact=True).wait_for()
        page.wait_for_timeout(500)
        seen.append(route)
    ok('study: Enter goes through the steps to practice', len(seen) == 4)
    ctx.close()


# ---------- 其他 ----------

def t_signup(browser):
    """注册：出错的几格一起标出来；服务器说的原因写在那一格下面；注册完直接登录"""
    ctx = browser.new_context(**DESKTOP)
    page = ctx.new_page()
    page.set_default_timeout(10000)
    page.goto(BASE + '/register')
    page.fill('#username', 'a')
    page.fill('#password', '123')
    page.fill('#confirmPassword', '1234')
    page.locator('button[type="submit"]').click()
    bad = lambda: page.locator('[aria-invalid="true"]').evaluate_all('(els) => els.map(e => e.id)')
    ok('sign up: every field with a problem is marked at once', wait_until(page, lambda: bad() == ['username', 'password', 'confirmPassword'], 3000))
    ok('sign up: the cursor goes to the first one', page.evaluate('document.activeElement.id') == 'username')
    taken = '**/api/auth/register'
    page.route(taken, lambda r: r.fulfill(status=400, content_type='application/json', body='{"success": false, "error": "That username is taken"}'))
    user = new_user()
    for field, value in (('username', user), ('password', PASSWORD), ('confirmPassword', PASSWORD)):
        page.fill('#' + field, value)
    page.locator('button[type="submit"]').click()
    ok('sign up: a refused name is said under that field', wait_until(page, lambda: bad() == ['username'] and P.text(page, 'That username is taken'), 5000))
    page.unroute(taken)
    page.fill('#username', user + 'x')
    page.locator('button[type="submit"]').click()
    page.get_by_role('button', name='Continue').wait_for()
    page.wait_for_timeout(600)   # 刚换上来的按钮半秒内不收点击
    page.get_by_role('button', name='Continue').click()
    skip_intro(page)
    wait_until(page, lambda: page.url == BASE + '/', 8000)
    open_settings(page)
    ok('sign up: signed in right away', wait_until(page, lambda: signed_in_as(page, user + 'x').count() == 1, 8000))
    ctx.close()


def t_enter_next_field(browser):
    """手机键盘上的「下一项」、电脑上的回车：移到下一格，不提交"""
    ctx = browser.new_context(**DESKTOP)
    page = ctx.new_page()
    page.goto(BASE + '/register')
    page.fill('#username', 'someone')
    page.press('#username', 'Enter')
    ok('sign up: Enter moves to the next empty field', page.evaluate('document.activeElement.id') == 'email' and page.locator('[aria-invalid="true"]').count() == 0)
    ctx.close()


def t_delete_needs_reading(browser):
    """设置页连点 Delete account：只到确认框，不会接着点中「Delete permanently」把账号删了"""
    phone = dict(viewport={'width': 390, 'height': 844}, is_mobile=True, has_touch=True)
    ctx = browser.new_context(**phone)
    page = ctx.new_page()
    page.set_default_timeout(10000)
    user = new_user()
    register(page, user)
    login(page, user, True)
    skip_intro(page)
    asked = []
    page.route('**/api/auth/account/delete', lambda r: (asked.append(1), r.fulfill(**P.OK, body='{"success": true}')))
    for gap in (60, 120, 200, 300):
        page.goto(BASE + '/settings')
        item = account_button(page, 'Delete account')
        item.wait_for()
        item.scroll_into_view_if_needed()
        page.wait_for_timeout(600)
        box = item.bounding_box()
        for _ in range(6):
            page.touchscreen.tap(box['x'] + box['width'] / 2, box['y'] + box['height'] / 2)
            page.wait_for_timeout(gap)
    page.wait_for_timeout(600)
    ok('delete: tapping Delete account over and over never deletes the account', not asked)
    sure = page.get_by_role('button', name='Delete permanently')
    if sure.count() == 0:
        page.goto(BASE + '/login#delete-account')
        sure.wait_for()
    page.wait_for_timeout(700)
    sure.click()
    ok('delete: a deliberate tap does, and says so', wait_until(page, lambda: P.text(page, 'Account deleted'), 5000) and len(asked) == 1)
    ctx.close()


def t_offline_note(browser):
    ctx, page, _ = P.ready(browser, clock=False)
    page.goto(BASE + '/')
    page.wait_for_timeout(800)
    ctx.set_offline(True)
    ok('offline: says so', wait_until(page, lambda: P.text(page, 'You’re offline'), 5000))
    ctx.set_offline(False)
    ok('offline: says when it is back', wait_until(page, lambda: P.text(page, 'Back online'), 5000))
    ok('offline: the note goes away by itself', wait_until(page, lambda: not P.text(page, 'Back online'), 6000))
    ctx.close()


def t_small_phone_note(browser):
    """iPhone SE 的 Safari：第一次选错的提示在选项下面，不能被底部按钮挡住"""
    ctx, page = practice(browser, [question('definition', 1, question='to have to; must; ought to; to need to')],
                         dict(viewport={'width': 375, 'height': 549}, is_mobile=True, has_touch=True))
    # iPhone 上长按按钮会选中整页文字，这一下就不算点击（2026-12-22 模拟器实测：按 0.7 秒点不动）
    ok('small phone: button text cannot be selected, so a slow press is still a tap', page.evaluate(
        "[...document.querySelectorAll('button')].every(b => getComputedStyle(b).userSelect === 'none')"))
    page.locator(OPTION).first.tap()
    page.get_by_role('button', name='Check', exact=True).tap()
    note = page.get_by_role('status').filter(has_text='Not quite')
    note.wait_for()

    def clear():
        a, b = note.bounding_box(), page.get_by_role('button', name='Check', exact=True).bounding_box()
        return a['y'] + a['height'] <= b['y']
    ok('small phone: the “not quite” note is above the button', wait_until(page, clear, 3000))
    page.locator(OPTION).nth(2).tap()
    page.get_by_role('button', name='Check', exact=True).tap()
    wait_until(page, lambda: feedback(page) == 'wrong', 5000)
    page.wait_for_timeout(600)
    scrolled = page.evaluate("document.querySelector('[data-screen-scroll]').scrollTop")
    ok('small phone: the right answer is read out with the feedback', 'Correct answer: B. 发生' in page.locator('[data-feedback]').text_content())
    page.locator('[data-feedback-continue]').tap()
    wait_until(page, lambda: feedback(page) is None, 5000)
    ok('small phone: the next question starts at the top',
       scrolled > 0 and wait_until(page, lambda: page.evaluate("document.querySelector('[data-screen-scroll]').scrollTop") == 0, 2000))
    ctx.close()


def t_swipe_hint(browser):
    """左滑提示只出现一次：单词没取到时翻不了页，不能把这一次用掉"""
    ctx = browser.new_context(viewport={'width': 390, 'height': 844}, is_mobile=True, has_touch=True)
    page = ctx.new_page()
    page.set_default_timeout(10000)
    page.goto(BASE + '/')
    skip_intro(page)
    seed(page, current_identity(page), 1, '发生', 'word')
    page.route('**/word/1', lambda route: route.fulfill(status=404, body='{}'))
    page.goto(BASE + '/word-learning')
    page.get_by_role('button', name='Try again').wait_for(timeout=40000)
    ok('swipe hint: not shown when the word didn’t load', not P.text(page, 'Swipe left'))
    page.unroute('**/word/1')
    page.get_by_role('button', name='Try again').tap()
    ok('swipe hint: shown once the word is there', wait_until(page, lambda: P.text(page, 'Swipe left'), 8000))
    ctx.close()


def t_titles(browser):
    ctx = browser.new_context(**DESKTOP)
    page = ctx.new_page()
    titles = []
    for route in ROUTES:
        page.goto(BASE + route)
        titles.append(page.title())
    ok('titles: every page has its own name', all('Word Learning' in t for t in titles) and len(set(titles)) == len(ROUTES))
    status = page.goto(BASE + '/no-such-page').status
    ok('not found: says so', status == 404 and P.text(page, 'Page not found'))
    page.get_by_role('button', name='Back to home').click()
    ok('not found: the button goes home', wait_until(page, lambda: page.url.rstrip('/') == BASE, 8000))
    ctx.close()


def t_no_sideways_scroll(browser):
    """手机、横过来的手机、平板、电脑：每一页的内容都不比屏幕宽，整页不滚动（只有中间的内容区滚）；
    平板和电脑上装在一个手机大小的面板里（宽 375 到 410、宽高比像手机、居中、整个露在窗口里）"""
    ctx, page, guest = P.ready(browser, clock=False)
    P.due(page, [P.review(1741, '十字路口')])
    P.stats(page, studied=37)
    P.serve(page, '**/api/adaptive/recommendation/*', {'now': P.recommendation(1741, '十字路口')})
    wide, tall, panel = [], [], []
    seed(page, guest, 1741, '十字路口', 'character')
    for route in ROUTES:
        page.goto(BASE + route)
        page.wait_for_timeout(700)
        for width, height in ((320, 568), (390, 844), (844, 390), (820, 1180), (1366, 625), (1920, 1080)):
            page.set_viewport_size({'width': width, 'height': height})
            page.wait_for_timeout(120)
            m = page.evaluate("""() => { const shell = document.getElementById('app-shell'), d = document.documentElement, r = shell.getBoundingClientRect();
                const boxes = [shell, document.querySelector('main')?.parentElement, document.querySelector('[data-screen-scroll]')].filter(Boolean);
                return { wide: d.scrollWidth > innerWidth || boxes.some(b => b.scrollWidth > b.clientWidth),
                         tall: d.scrollHeight > innerHeight || shell.scrollHeight > shell.clientHeight,
                         box: [r.left, r.top, r.width, r.bottom] }; }""")
            if m['wide']:
                wide.append(f'{route}@{width}')
            if m['tall']:
                tall.append(f'{route}@{width}')
            left, top, across, bottom = m['box']
            phone = width < 600 or height < 500
            if (left, top, across, bottom) != (0, 0, width, height) if phone else not (
                    across == (410 if height >= 924 else 390 if height >= 870 else 375) and abs(left * 2 + across - width) <= 1
                    and top >= 0 and bottom <= height and (height < 780 or 0.44 <= across / (bottom - top) <= 0.51)):
                panel.append(f"{route}@{width} {m['box']}")
    ok(f'layout: nothing wider than the screen {wide or ""}'.rstrip(), not wide)
    ok(f'layout: only the middle scrolls {tall or ""}'.rstrip(), not tall)
    ok(f'layout: the whole screen on phones, a phone-sized panel on tablets and computers {panel or ""}'.rstrip(), not panel)
    ctx.close()


def t_button_same_place_as_app(browser):
    """手机上每一页的主按钮都在同一处，和 App 一样：左右各留 20、高 54，下面留 8（安全区另算）；
    四个有标签栏的主页面在标签栏上面，离屏幕底 88，也都一样。新手引导贴着屏幕两边"""
    study, tabs = [20, 20, 8, 54], [20, 20, 88, 54]
    routes = {'/': ('Learn a new word', tabs), '/today-review': ('Learn a new word', tabs), '/word-learning-entrance': ('Continue', study),
              '/character-learning': ('Continue', study), '/word-learning': ('Continue', study), '/collocation-learning': ('Continue', study),
              '/sentence-learning': ('Start practice', study), '/exercise': ('Check', study)}
    ctx, page, guest = P.ready(browser, clock=False)
    P.due(page, [])
    P.stats(page, studied=37)
    P.serve(page, '**/api/adaptive/recommendation/*', {'now': P.recommendation(1741, '十字路口')})
    seed(page, guest, 1741, '十字路口', 'character')
    off = []
    for route, (name, right) in routes.items():
        page.goto(BASE + route)
        button = page.get_by_role('button', name=name, exact=True)
        button.wait_for()
        for width, height in ((375, 667), (412, 915), (440, 956)):  # iPhone SE、安卓、iPhone Pro Max（最宽）
            page.set_viewport_size({'width': width, 'height': height})
            page.wait_for_timeout(100)
            b = button.bounding_box()
            place = [round(n) for n in (b['x'], width - b['x'] - b['width'], height - b['y'] - b['height'], b['height'])]
            if place != right:
                off.append(f'{route}@{width} {place}')
    ok(f'layout: the main button is where the app has it {off or ""}'.rstrip(), not off)
    ctx.close()
    ctx = browser.new_context(viewport={'width': 440, 'height': 956}, is_mobile=True, has_touch=True)
    page = ctx.new_page()
    page.goto(BASE + '/')
    box = page.get_by_role('dialog').bounding_box(timeout=10000)
    ok('layout: the intro sheet reaches both edges of a wide phone', box['x'] == 0 and box['width'] == 440)
    ctx.close()


def blank_split(page, around):
    """各种宽度下，题干的空位（虚线框）和它前面那个字、后面那个字或标点不在同一行的宽度。around：前后这两个字，确认量的就是它们"""
    split = []
    for width in (*range(320, 481, 8), 1280):
        page.set_viewport_size({'width': width, 'height': 800})
        page.wait_for_timeout(60)
        chars, size, mids = page.evaluate("""() => {
            const stem = document.querySelector('[data-stem]'), shown = stem.querySelector('[aria-hidden="true"]');
            const box = [...shown.querySelectorAll('span')].find(e => getComputedStyle(e).borderTopStyle === 'dashed');
            const nodes = [], walk = document.createTreeWalker(shown, NodeFilter.SHOW_TEXT);
            while (walk.nextNode()) if (walk.currentNode.data) nodes.push(walk.currentNode);
            const next = nodes.findIndex(n => box.compareDocumentPosition(n) & Node.DOCUMENT_POSITION_FOLLOWING);
            const at = (node, i) => { const r = document.createRange(); r.setStart(node, i); r.setEnd(node, i + 1); return r.getBoundingClientRect(); };
            const before = nodes[next - 1], after = nodes[next];
            return [before.data.slice(-1) + after.data[0], parseFloat(getComputedStyle(stem).fontSize),
                    [at(before, before.data.length - 1), box.getBoundingClientRect(), at(after, 0)].map(r => (r.top + r.bottom) / 2)]; }""")
        if chars != around or max(mids) - min(mids) > size / 2:
            split.append(f'{width}: {chars}')
    return split


def t_text_wrapping(browser):
    """题干的空位和前后的字、标点不拆到两行，哪种宽度都一样；释义里的词典记号（量词、繁简并列）不显示出来"""
    stem = '我觉得每天坚持写日记是提高写作水平的一种好方 ( ) 。'
    ctx, page = practice(browser, [question(number=1, **{**FILL, 'answer': '法', 'question': stem}), question('definition', 2, question='sofa (CL:條|条,張|张)')],
                         examples=[{'sentence': '我觉得每天坚持写日记是提高写作水平的一种好方法。', 'pinyin': '', 'translation': 'Keeping a diary helps.', 'audio': None}])
    early = page.locator('[data-sentence-meaning]').count()
    read = page.locator('[data-stem] .sr-only').text_content()
    split = blank_split(page, '方。')
    page.set_viewport_size(DESKTOP['viewport'])
    # 空位在句子中间：折行正好落在它旁边
    other, middle = practice(browser, [question(number=1, **{**FILL, 'question': '我们都觉得这件事情的发 ( ) 让人非常高兴也很意外。'})])
    split += blank_split(middle, '发让')
    other.close()
    ok(f'wrapping: the blank stays on one line with the character before it and what follows it {split or ""}'.rstrip(),
       not split and read == stem.replace(' ( ) ', ' (blank) '))
    page.keyboard.type('法')
    page.keyboard.press('Enter')
    wait_until(page, lambda: feedback(page) == 'correct', 5000)
    ok('wrapping: the whole sentence is unchanged in the feedback', P.text(page, '我觉得每天坚持写日记是提高写作水平的一种好方法。'))
    ok('wrapping: the English meaning comes with the feedback, not before', page.locator('[data-sentence-meaning]').inner_text() == 'Keeping a diary helps.' and early == 0)
    enter_next(page)
    ok('meaning: dictionary marks are left out', wait_until(page, lambda: P.text(page, 'sofa'), 5000) and not P.text(page, 'CL:'))
    ctx.close()


def t_way_back_while_loading(browser):
    """练习还在加载或没取到时，左上角也有返回；复习还在加载时标签栏在；自评取不到词时不留着点不了的选项"""
    ctx, page, _ = P.ready(browser, clock=False)
    held = []
    page.route('**/api/learning/word/1/exercises*', lambda route: held.append(route))
    page.goto(BASE + '/exercise')
    back = page.get_by_role('button', name='Back to home')
    ok('loading: practice can be left while it loads', wait_until(page, lambda: bool(held)) and back.is_visible())
    held[0].fulfill(status=500, content_type='application/json', body='{}')
    page.get_by_role('button', name='Try again').wait_for()
    back.click()
    ok('loading: and when it couldn’t load', wait_until(page, lambda: page.url == BASE + '/', 5000))
    page.route('**/api/review/user/*/due*', lambda route: None)
    page.goto(BASE + '/today-review')
    page.get_by_text('Loading your reviews').wait_for()
    P.tab(page, 'Learn')
    ok('loading: so can the review list', page.url == BASE + '/')
    P.serve(page, '**/api/adaptive/recommendation/*', {'now': 503})
    page.goto(BASE + '/word-learning-entrance')
    page.get_by_role('button', name='Try again').wait_for(timeout=20000)
    ok('self-check: without a word there is no question to answer', page.get_by_role('radio').count() == 0 and not P.text(page, 'How well do you know this word?'))
    ctx.close()


SCENARIOS = {name[2:]: fn for name, fn in list(globals().items()) if name.startswith('t_') and callable(fn)}

if __name__ == '__main__':
    P.SCENARIOS = SCENARIOS
    sys.exit(P.main())
