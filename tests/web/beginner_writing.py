"""一、二级练习和复习里给初学者的帮助（2026-12-26 初学者审查以后加的）：写字题答题前有整句英文、第一次练习照着描、默写时的「Show me」、
写成同音字、形近字说得出是哪个、打了拼音可以改手写；连词成句的词块标拼音、中间留空位、只标红位置不对的；专名大写。三、四级都没有这些。
用法、前置准备同 beginner_practice.py（数据库副本里要先导入一、二级的素材）。

  python3 tests/web/beginner_writing.py             # 全部
  python3 tests/web/beginner_writing.py trace       # 只跑名字里含 trace 的（--list 列出来）
  SHOTS=<目录> python3 tests/web/beginner_writing.py sizes"""
import re
import sys
import traceback
from urllib.parse import unquote

from playwright.sync_api import sync_playwright

from beginner_practice import bank_tile, check, days_pass, draw, feedback, go_on, kind, open_practice, order_due, practice, put, review_until, rows, shot, solve, watch_questions
from helpers import BASE, ok, results, seed, wait_until
from practice_edges import fresh, give, practice_until

DESKTOP = {'viewport': {'width': 1280, 'height': 900}, 'is_mobile': False, 'has_touch': False}
SIZES = {'320x568': (320, 568), '360x740': (360, 740), '375x667': (375, 667), '390x844': (390, 844), 'landscape': (844, 390), 'desktop': (1440, 900)}
title = lambda page: page.locator('main h1').inner_text().replace('\u00a0', ' ')
text_of = lambda page, selector: page.locator(selector).inner_text().replace('\u00a0', ' ')
show_me = lambda page: page.get_by_role('button', name='Show me', exact=True)
traced = lambda page: page.locator('[data-trace] path').count()
line = lambda page: page.evaluate("""() => [...document.querySelectorAll('[data-line] > *')].map(e => e.dataset.gap !== undefined ? '_' : (e.dataset.look === 'wrong' ? '!' : '') + e.querySelector('[lang="zh-CN"]').textContent)""")
answers = lambda guest: rows("SELECT e.user_answer, e.is_correct FROM exercise_record e JOIN learning_session s USING (session_id) WHERE s.user_id = ? AND e.question_type = 'fill_word' ORDER BY e.id", guest)


def to_review(browser, words, **options_):
    """学完这几个词、过了五天，停在复习的第一题前。返回 (ctx, page, guest)"""
    ctx, page, guest = fresh(browser, **options_)
    questions = watch_questions(page)
    for word in words:
        open_practice(page, guest, word)
        practice(page, questions)
    days_pass(page, guest, 5)
    page.goto(BASE + '/review')
    return ctx, page, guest


def writing(question):
    return question['type'] == 'fill_word' and not question.get('part')


def t_trace(browser):
    """第一次练习的写字题照着描；描坏了再描一遍，还是垫着；练了一半刷新也是；以后复习、再练才是默写"""
    ctx, page, guest = fresh(browser)
    questions = watch_questions(page)
    open_practice(page, guest, '学生')
    question = practice_until(page, questions, 'write')
    ok('trace: the first time the character is there to trace', title(page) == 'Trace the character' and traced(page) > 2 and show_me(page).count() == 0)
    ok('trace: nothing covers it', page.get_by_text('Write here').count() == 0)
    shot(page, 'trace')
    page.reload()
    page.wait_for_selector('[data-round-progress]')
    page.wait_for_timeout(700)
    practice_until(page, questions, 'write')
    ok('trace: still to trace after reloading half way', title(page) == 'Trace the character')
    draw(page, '一')
    check(page)
    ok('trace: a bad one is a mistake', feedback(page) == 'wrong')
    page.wait_for_timeout(700)
    page.get_by_role('button', name='Write it again').click()
    page.wait_for_timeout(300)
    ok('trace: traced again', title(page) == 'Trace the character' and traced(page) > 2 and page.get_by_text('Copy this character').count() == 0)
    draw(page, question['correctAnswer'])
    check(page)
    feedback(page)
    go_on(page)
    ok('trace: and once more at the end', title(page) == 'Trace the character')
    solve(page, question)
    go_on(page)
    page.locator('[data-summary]').wait_for(timeout=15000)
    ok(f'trace: recorded like any writing {answers(guest)}', [right for _, right in answers(guest)][-3:] == [0, 1, 1])
    days_pass(page, guest, 5)
    page.goto(BASE + '/review')
    review_until(page, writing)
    ok('trace: from memory in a review', title(page) == 'Write the missing character' and traced(page) == 0 and show_me(page).count() == 1)
    open_practice(page, guest, '学生')
    practice_until(page, questions, 'write')
    ok('trace: from memory when it is practiced again', title(page) == 'Write the missing character' and traced(page) == 0 and show_me(page).count() == 1)
    ctx.close()

    # 补部件改手写也是第一次写它；笔画取不到就画不出来，还是默写
    ctx, page, guest = fresh(browser)
    questions = watch_questions(page)
    open_practice(page, guest, '请')
    practice_until(page, questions, 'part')
    page.get_by_role('button', name='Write it instead').click()
    page.wait_for_timeout(300)
    ok('trace: after Write it instead too', title(page) == 'Trace the character' and traced(page) > 2)
    page.route('**/hanzi-data/**', lambda route: route.abort())
    open_practice(page, guest, '学生')
    practice_until(page, questions, 'write')
    ok('trace: without the strokes it is from memory', wait_until(page, lambda: title(page) == 'Write the missing character', 3000) and show_me(page).count() == 1)
    ctx.close()


def twice(page, button):
    """同一处连点两下，中间隔一会儿：第一下已经换了界面，第二下落在换上来的东西上"""
    box = button.bounding_box()
    for _ in range(2):
        page.mouse.click(box['x'] + box['width'] / 2, box['y'] + box['height'] / 2)
        page.wait_for_timeout(120)


def t_show_me(browser):
    """默写时想不起来：点「Show me」按没写出来记一次错，直接照着写，一轮最后再考一次；连点只记一次"""
    ctx, page, guest = to_review(browser, ['学生'])
    before = len(answers(guest))
    question = review_until(page, writing)
    page.locator('canvas').scroll_into_view_if_needed()
    draw(page, '一')
    twice(page, show_me(page))
    page.wait_for_timeout(500)
    ok('show me: straight to copying, no result in between', page.get_by_text('Copy this character:').count() == 1 and page.locator('[data-feedback]').count() == 0 and show_me(page).count() == 0)
    ok('show me: on an empty pad', page.get_by_role('button', name='Undo').is_disabled())
    shot(page, 'show-me-copy')
    draw(page, question['correctAnswer'])
    check(page)
    ok('show me: then it is right', feedback(page) == 'correct' and page.get_by_text('That’s it!').count() == 1)
    ok('show me: and comes back at the end', page.locator('[data-comes-back]').count() == 1)
    go_on(page)
    again = review_until(page, writing)
    ok('show me: asked again', again is not None and show_me(page).count() == 1)
    solve(page, question)
    go_on(page)
    page.locator('[data-round-summary], [data-summary]').first.wait_for(timeout=15000)
    page.wait_for_timeout(800)
    ok(f'show me: one mistake, then two right {answers(guest)[before:]}', answers(guest)[before:] == [('[show me]', 0), (question['correctAnswer'], 1), (question['correctAnswer'], 1)])
    ctx.close()

    # 逐词练习（以前练过的词）里也一样
    ctx, page, guest = fresh(browser)
    questions = watch_questions(page)
    open_practice(page, guest, '学生')
    practice(page, questions)
    days_pass(page, guest, 5)
    before = len(answers(guest))
    open_practice(page, guest, '学生')
    question = practice_until(page, questions, 'write')
    twice(page, show_me(page))
    page.wait_for_timeout(500)
    ok('show me in practice: straight to copying', page.get_by_text('Copy this character:').count() == 1 and page.locator('[data-feedback]').count() == 0 and show_me(page).count() == 0)
    draw(page, question['correctAnswer'])
    check(page)
    ok('show me in practice: then it is right', feedback(page) == 'correct' and page.locator('[data-comes-back]').count() == 1)
    go_on(page)
    ok('show me in practice: asked again at the end', kind(page) == 'write' and show_me(page).count() == 1)
    solve(page, question)
    go_on(page)
    page.locator('[data-summary]').wait_for(timeout=15000)
    ok(f'show me in practice: one mistake, then two right {answers(guest)[before:]}', answers(guest)[before:] == [('[show me]', 0), (question['correctAnswer'], 1), (question['correctAnswer'], 1)])
    ok('show me in practice: counted as missed in the summary', 'Review' in page.locator('[data-summary]').inner_text() or page.locator('[data-missed]').count() > 0 or 'missed' in page.locator('[data-summary]').inner_text().lower())
    ctx.close()


def t_same_sound(browser):
    """写字题答题前有整句英文；写成读音相同的另一个字，说写的是哪个字、要写的是哪个字"""
    ctx, page, guest = fresh(browser)
    questions = watch_questions(page)
    open_practice(page, guest, '他')
    practice_until(page, questions, 'write')
    ok('same sound: the English is there before answering', text_of(page, '[data-sentence-hint]') == 'Look, he’s my dad.')
    draw(page, '她')
    check(page)
    ok('same sound: it says which character that is', feedback(page) == 'wrong' and text_of(page, '[data-wrote-instead]') == 'You wrote 她 tā “she”. This one is 他 “he”.')
    shot(page, 'same-sound', 1200)
    page.wait_for_timeout(700)
    page.get_by_role('button', name='Write it again').click()
    draw(page, '一')
    check(page)
    feedback(page)
    ok('same sound: nothing of the kind for a scribble', page.locator('[data-wrote-instead]').count() == 0)
    ctx.close()

    ctx, page, guest = to_review(browser, ['他'])
    review_until(page, writing)
    ok('same sound in a review: the English first', text_of(page, '[data-sentence-hint]') == 'Look, he’s my dad.')
    draw(page, '它')
    check(page)
    ok('same sound in a review: says it was 它', feedback(page) == 'wrong' and text_of(page, '[data-wrote-instead]') == 'You wrote 它 tā “it”. This one is 他 “he”.')
    page.wait_for_timeout(700)
    page.get_by_role('button', name='Write it again').click()
    page.wait_for_timeout(300)
    ok('same sound in a review: the English stays while copying', page.locator('[data-sentence-hint]').count() == 1)
    ctx.close()

    # 同音字的笔画取不到（答案字的取得到）：照常判分，不等它
    ctx, page, guest = fresh(browser)
    questions = watch_questions(page)
    held = hold(page, '她它')
    open_practice(page, guest, '他')
    practice_until(page, questions, 'write')
    draw(page, '她')
    page.get_by_role('button', name='Check', exact=True).click()
    ok('same sound: does not wait for the others', len(held) >= 2 and wait_until(page, lambda: page.locator('[data-feedback="wrong"]').count() == 1, 2500) and page.locator('[data-wrote-instead]').count() == 0)
    ctx.close()


def hold(page, chars):
    """这几个字的笔画一直不回应"""
    held = []
    page.route(re.compile('hanzi-data/(' + '|'.join('%' + '%'.join(f'{b:02X}' for b in c.encode()) for c in chars) + ')'), lambda route: held.append(route))
    return held


def t_look_alike(browser):
    """写成形近的另一个字，只看笔画会判对：判错，说写的是哪个字。照着描、默写、照着写、复习、三、四级都一样；写对的不受影响"""
    said = '[data-wrote-instead]'
    ctx, page, guest = fresh(browser)
    questions = watch_questions(page)
    open_practice(page, guest, '百')
    practice_until(page, questions, 'write')
    draw(page, '白')
    check(page)
    ok('look alike: tracing 百 without the top is 白', title(page) == 'Trace the character' and feedback(page) == 'wrong' and text_of(page, said) == 'You wrote 白 bái “white”. This one is 百 “hundred”.')
    ok('look alike: nothing else said about the strokes', page.get_by_text(re.compile('Matched|stroke count|extra strokes')).count() == 0)
    shot(page, 'look-alike', 1200)
    page.wait_for_timeout(700)
    page.get_by_role('button', name='Write it again').click()
    draw(page, '百')
    check(page)
    ok('look alike: 百 itself is right', feedback(page) == 'correct' and page.locator(said).count() == 0)
    go_on(page)
    solve(page, {'correctAnswer': '百'})
    go_on(page)
    page.locator('[data-summary]').wait_for(timeout=15000)
    ok(f'look alike: what was written is recorded {answers(guest)}', [row for row in answers(guest)][-3:] == [('[handwriting 5/6 strokes, 0 extra, like 白]', 0), ('百', 1), ('百', 1)])
    # 以前练过的默写；点了「Show me」照着写时也看
    open_practice(page, guest, '百')
    practice_until(page, questions, 'write')
    show_me(page).click()
    page.wait_for_timeout(300)
    draw(page, '白')
    check(page)
    ok('look alike: copying it as 白 is wrong too', feedback(page) == 'wrong' and page.locator(said).count() == 1)
    ctx.close()

    ctx, page, guest = to_review(browser, ['午饭'])
    question = review_until(page, writing)
    draw(page, '牛')
    check(page)
    ok('look alike in a review: 牛 for 午', feedback(page) == 'wrong' and text_of(page, said) == 'You wrote 牛 niú “cow”. This one is 午 “noon”.')
    shot(page, 'look-alike-review', 1200)
    go_on(page)
    again = review_until(page, writing)
    solve(page, again)
    ok('look alike in a review: 午 at the end is right', question['id'] == again['id'] and feedback(page) == 'correct')
    ctx.close()

    # 复习里从补部件改成手写：形近字的笔画马上取。取回来的内容是坏的：照常判分，按钮不会一直按不了
    ctx, page, guest = to_review(browser, ['身体'])
    question = review_until(page, lambda q: q['type'] == 'fill_word' and bool(q.get('part')))
    page.route(re.compile('hanzi-data/' + '%'.join(['', *(f'{b:02X}' for b in '休'.encode())])), lambda route: route.fulfill(status=200, content_type='application/json', body='{}'))
    fetched = []
    page.on('request', lambda request: fetched.append(unquote(request.url)) if 'hanzi-data/' in request.url else None)
    page.get_by_role('button', name='Write it instead').click()
    ok(f'look alike in a review: fetched as soon as it is to be written {fetched[-3:]}', wait_until(page, lambda: any('休.json' in url for url in fetched), 2000))
    draw(page, question['correctAnswer'])
    check(page)
    ok('look alike in a review: bad data for the other character does not matter', feedback(page) == 'correct')
    ctx.close()

    # 误碰了一个点：还是对的
    ctx, page, guest = fresh(browser)
    questions = watch_questions(page)
    open_practice(page, guest, '百')
    practice_until(page, questions, 'write')
    draw(page, '百')
    box = page.locator('canvas').bounding_box()
    page.mouse.click(box['x'] + box['width'] * 0.5, box['y'] + box['height'] * 0.93)
    check(page)
    ok('look alike: a stray dot changes nothing', feedback(page) == 'correct' and page.locator(said).count() == 0)
    ctx.close()

    # 形近字的笔画一直没到：不等它，按写对算
    ctx, page, guest = fresh(browser)
    questions = watch_questions(page)
    held = hold(page, '白')
    open_practice(page, guest, '百')
    practice_until(page, questions, 'write')
    draw(page, '白')
    page.get_by_role('button', name='Check', exact=True).click()
    ok('look alike: does not wait for the other character', len(held) == 1 and wait_until(page, lambda: page.locator('[data-feedback="correct"]').count() == 1, 2500))
    ctx.close()

    ctx, page, guest = fresh(browser, level=3)
    questions = watch_questions(page)
    word_id = rows("SELECT c.word_id FROM character c JOIN word w ON w.id = c.word_id WHERE w.hsk_level = 3 GROUP BY c.word_id HAVING group_concat(c.character, '') = '羊'")[0][0]
    seed(page, guest, word_id, '羊', 'exercise', when='2031-01-01T00:00:00.000Z', extra={'entryModule': 'exercise', 'vksLevel': 'B'})
    page.goto(BASE + '/exercise')
    page.wait_for_selector('[data-round-progress]', timeout=15000)
    page.wait_for_timeout(700)
    practice_until(page, questions, 'write')
    draw(page, '字')
    check(page)
    ok('look alike in level 3: 字 for 羊', feedback(page) == 'wrong' and text_of(page, said) == 'You wrote 字 zì “character”. This one is 羊.')
    shot(page, 'look-alike-level-3', 1200)
    ctx.close()


def t_typed_pinyin(browser):
    """打了拼音：提示后面能直接改手写"""
    ctx, page, guest = fresh(browser)
    page.evaluate("() => localStorage.setItem('fill-input-mode', 'type')")
    questions = watch_questions(page)
    open_practice(page, guest, '学生')
    practice_until(page, questions, 'type')
    page.locator('[data-fill-input]').fill('xue')
    page.locator('[data-fill-input]').press('Enter')
    ok('typed pinyin: says it can be written', text_of(page, '[data-need-hanzi]') == 'Type a Chinese character, not pinyin, or write it instead.')
    shot(page, 'typed-pinyin')
    twice(page, page.get_by_role('button', name='write it instead', exact=True))
    page.wait_for_timeout(300)
    ok('typed pinyin: and an empty pad comes up', page.locator('canvas').count() == 1 and page.get_by_role('button', name='Undo').is_disabled())
    ctx.close()


def t_order_tiles(browser):
    """连词成句：词块上面标拼音，含要考的词的那块答完再标；中间拿走一块留空位，下一块先补它；只标红位置不对的"""
    ctx, page, guest = fresh(browser)
    questions = watch_questions(page)
    open_practice(page, guest, '你')
    question = practice_until(page, questions, 'order')
    order = question['order']
    tiles = order['tiles']
    above = lambda: page.evaluate("""() => Object.fromEntries([...document.querySelectorAll('[data-tile]')].map(b => [b.querySelector('[lang="zh-CN"]').textContent, b.querySelector('[aria-hidden]:not(.mouse\\\\:block)')?.textContent.trim() ?? null]))""")
    asked = tiles[order['target']]
    wanted = {tile: '' if tile == asked else order['tilePinyin'][i] for i, tile in enumerate(tiles)}
    ok(f'tiles: pinyin on every word but the one being asked {above()}', '你' in asked and above() == wanted)
    left = lambda tile: bank_or_line(page, tile)['x']
    put(page, tiles)
    page.wait_for_timeout(300)
    places = {tile: left(tile) for tile in tiles}
    on_line = lambda tile: page.locator('[data-line] button').filter(has=page.locator('[lang="zh-CN"]', has_text=re.compile('^' + re.escape(tile) + '$'))).first
    on_line(tiles[1]).click()
    page.wait_for_timeout(300)
    ok(f'gap: an empty place where the word was {line(page)}', line(page) == [tiles[0], '_', *tiles[2:]] and page.get_by_role('button', name='Check', exact=True).is_disabled())
    ok('gap: the other words stay where they were', all(abs(left(tile) - places[tile]) < 1 for tile in tiles if tile != tiles[1]))
    on_line(tiles[2]).click()
    shot(page, 'order-gaps')
    bank_tile(page, tiles[2]).click()
    ok(f'gap: the next word goes to the first empty place {line(page)}', line(page)[:3] == [tiles[0], tiles[2], '_'])
    on_line(tiles[-1]).click()
    ok(f'gap: no empty place at the end {line(page)}', line(page)[-1] != '_')
    while page.locator('[data-line] button').count():
        page.locator('[data-line] button').last.click()
    ok('gap: nothing left', line(page) == [])
    # 一块接一块点得很快：每块都从它原来的地方滑过去，不从屏幕外面飞进来
    page.evaluate("""() => { window.__out = 0; const real = Element.prototype.animate;
      Element.prototype.animate = function (frames, ...rest) { const [, x, y] = /translate\\((-?[\\d.]+)px, (-?[\\d.]+)px\\)/.exec(frames[0]?.transform ?? '') ?? [];
        if (x !== undefined) { const r = this.getBoundingClientRect(); if (r.left + Number(x) < 0 || r.right + Number(x) > innerWidth) window.__out += 1; }
        return real.call(this, frames, ...rest); }; }""")
    page.evaluate("() => { for (let i = 0; i < 12; i += 1) setTimeout(() => (document.querySelector('[data-bank] button') ?? document.querySelector('[data-line] button')).click(), i * 40); }")
    page.wait_for_timeout(1000)
    ok('slide: tapping fast never sends a word off the screen', page.evaluate('() => window.__out') == 0)
    while page.locator('[data-line] button').count():
        page.locator('[data-line] button').last.click()
    # 头两块放反：只有这两块是红的
    played = []
    page.on('request', lambda request: played.append(request.url) if '/api/audio/' in request.url else None)
    put(page, [tiles[1], tiles[0], *tiles[2:]])
    ok('red: no sentence to listen to before the first try', page.get_by_role('button', name='Play the sentence').count() == 0)
    check(page)
    page.get_by_text(re.compile('^Not quite')).first.wait_for()
    # 放完了按钮才又叫 Play the sentence
    again = wait_until(page, lambda: played and page.get_by_role('button', name='Play the sentence').count() == 1, 4000)
    ok(f'red: then the sentence is said, and can be played again {played}', again and all(order['audio'] in url for url in played))
    ok(f'red: only the two in each other’s place {line(page)}', line(page) == ['!' + tiles[1], '!' + tiles[0], *tiles[2:]])
    ok('red: the note agrees', 'Move the red words.' in page.locator('main').inner_text() and 'The other words are in the right place.' in page.locator('main').inner_text())
    shot(page, 'order-red')
    on_line(tiles[1]).click()
    ok(f'red: the other one stays red {line(page)}', line(page) == ['_', '!' + tiles[0], *tiles[2:]])
    on_line(tiles[0]).click()
    ok('red: nothing red is left once both are out', line(page) == ['_', '_', *tiles[2:]] and 'Now fill in the rest.' in page.locator('main').inner_text())
    bank_tile(page, tiles[0]).click()
    bank_tile(page, tiles[1]).click()
    said = lambda text: wait_until(page, lambda: text in page.locator('main').inner_text(), 3000)
    ok('note: every word is back in place, check it', said('Now check it again.'))
    page.locator('[data-line] button').last.click()
    ok('note: the last word is out again, no gap is left where it was', said('Now fill in the rest.') and '_' not in line(page))
    while page.locator('[data-line] button').count():
        page.locator('[data-line] button').last.click()
    ok('note: nothing is placed', said('Not quite. Try again.'))
    put(page, tiles)
    on_line(tiles[0]).click()
    ok(f'gap: the first word leaves its place open {line(page)}', line(page)[0] == '_')
    bank_tile(page, tiles[0]).click()
    check(page)
    ok('gap: put right by filling the two places', feedback(page) == 'correct')
    ok(f'tiles: the pinyin of the word is there after answering {above()}', above() == dict(zip(tiles, order['tilePinyin'])))
    ctx.close()

    # 电脑上：数字键放、退格键拿回最后一块；后端没给拼音时照旧
    ctx, page, guest = fresh(browser, **DESKTOP)
    questions = watch_questions(page)
    give(page, '你', lambda data: [q['order'].pop(name, None) for q in data['questions'] if q.get('order') for name in ('tilePinyin', 'target')])
    open_practice(page, guest, '你')
    practice_until(page, questions, 'order')
    ok('tiles: without pinyin as before', all(value is None for value in above().values()))
    for key in '123':
        page.keyboard.press(key)
    first = line(page)
    page.locator('[data-line] button').first.focus()
    page.keyboard.press('Enter')
    page.wait_for_timeout(150)
    ok(f'keys: taking the first one back leaves a place {line(page)}', line(page) == ['_', *first[1:]])
    ok('keys: focus is on the word taken back', page.evaluate("() => document.activeElement?.closest('[data-bank]') && document.activeElement.querySelector('[lang=\"zh-CN\"]').textContent") == first[0])
    page.keyboard.press('Backspace')
    ok(f'keys: Backspace takes the last one back {line(page)}', line(page) == ['_', first[1]])
    page.keyboard.press('3')
    ok(f'keys: a number fills the place {line(page)}', line(page) == [first[2], first[1]])
    ctx.close()


def bank_or_line(page, tile):
    return page.locator('[data-tile]').filter(has=page.locator('[lang="zh-CN"]', has_text=re.compile('^' + re.escape(tile) + '$'))).first.bounding_box()


def t_order_review(browser):
    """混合复习里的连词成句：拼音、空位、按位置标红都一样；排错以后离开再回来，红的还在"""
    ctx, page, question = order_due(browser)
    ok('order review: got one', question is not None)
    order, tiles = question['order'], question['order']['tiles']
    ok('order review: pinyin on the words', page.locator('[data-bank] button').first.locator('[aria-hidden].text-ios-pinyin').count() == 1 and len(order['tilePinyin']) == len(tiles))
    put(page, [tiles[1], tiles[0], *tiles[2:]])
    check(page)
    page.get_by_text(re.compile('^Not quite')).first.wait_for()
    ok(f'order review: only two red {line(page)}', [item[0] == '!' for item in line(page)] == [True, True, *[False] * (len(tiles) - 2)])
    page.wait_for_timeout(600)
    page.locator('[data-line] button').first.click()
    ok('order review: a place is left', line(page)[0] == '_')
    bank_tile(page, tiles[1]).click()
    page.locator('[data-line] button').last.click()
    put(page, [tiles[-1]])
    ok('order review: the same wrong order cannot be handed in', page.get_by_role('button', name='Check', exact=True).is_disabled())
    ctx.close()


def t_names(browser):
    """专名照样大写：中国人 是 Zhōngguó rén；普通的搭配开头小写"""
    ctx, page, guest = fresh(browser)
    questions = watch_questions(page)
    seen = {}
    for word in ('人', '先生', '学生'):
        open_practice(page, guest, word)
        for question in list(questions):
            if question['type'] == 'collocation':
                seen[question['question'].replace(' ', '')] = page.locator('[data-stem]').inner_text().split()[0]
            solve(page, question)
            go_on(page)
    ok(f'names: keep their capital {seen}', seen['中国()'] == 'Zhōngguó' and seen['李()'] == 'Lǐ')
    ok('names: a plain phrase starts small', all(value[0] == value[0].lower() for key, value in seen.items() if key[0] not in '中李'))
    ctx.close()


def t_level_four(browser):
    """三、四级：没有英文、描红、「Show me」，打了拼音的提示也照旧"""
    ctx, page, guest = fresh(browser, level=4)
    questions = watch_questions(page)
    word_id = rows("SELECT word_id FROM exercise_item e JOIN word w ON w.id = e.word_id WHERE w.hsk_level = 4 AND e.question_type = 'fill_word' GROUP BY word_id ORDER BY word_id DESC LIMIT 1")[0][0]
    name = ''.join(char for char, in rows('SELECT character FROM character WHERE word_id = ? ORDER BY id', word_id))
    seed(page, guest, word_id, name, 'exercise', when='2031-01-01T00:00:00.000Z', extra={'entryModule': 'exercise', 'vksLevel': 'B'})
    page.goto(BASE + '/exercise')
    page.wait_for_selector('[data-round-progress]', timeout=15000)
    page.wait_for_timeout(700)
    practice_until(page, questions, 'write')
    ok(f'level 4 ({name}): from memory, as before', title(page) == 'Write the missing character' and traced(page) == 0 and show_me(page).count() == 0 and page.locator('[data-sentence-hint]').count() == 0)
    page.get_by_role('button', name='Type instead').click()
    page.locator('[data-fill-input]').fill('ta')
    page.locator('[data-fill-input]').press('Enter')
    ok('level 4: the pinyin note as before', text_of(page, '[data-need-hanzi]') == 'Type a Chinese character, not pinyin.')
    ctx.close()


FITS = """() => { const screen = document.querySelector('[data-screen-scroll]').getBoundingClientRect(), root = document.documentElement;
  const wide = [...document.querySelectorAll('main *')].filter(e => { const r = e.getBoundingClientRect(); return r.width > 0 && !e.closest('.sr-only') && !e.closest('.invisible') && (r.right > screen.right + 1 || r.left < screen.left - 1); }).map(e => e.outerHTML.slice(0, 90));
  const seen = e => { const r = e.getBoundingClientRect(); return r.top >= screen.top - 1 && r.bottom <= screen.bottom + 1; };
  const pad = document.querySelector('canvas');
  return { wide, pad: !pad || seen(pad), tools: [...document.querySelectorAll('main button')].filter(b => /Undo|Clear|Type instead|Show me/.test(b.textContent)).every(seen), small: [...document.querySelectorAll('main button')].filter(b => { const r = b.getBoundingClientRect(); return r.height > 0 && r.height < 43.5; }).length }; }"""


def t_sizes(browser):
    """各种屏幕上：手写格整个看得见，按钮够大，不横着伸出去。句子最长的几道、词块最多的几道"""
    for name, (width, height) in SIZES.items():
        view = DESKTOP if name == 'desktop' else {}
        ctx, page, guest = fresh(browser, **{**view, 'viewport': {'width': width, 'height': height}})
        questions = watch_questions(page)
        for word in ('他', '女士'):
            open_practice(page, guest, word)
            question = practice_until(page, questions, 'write')
            page.wait_for_timeout(300)
            fits = page.evaluate(FITS)
            ok(f'size {name} {word}: tracing fits {fits}', not fits['wide'] and fits['pad'] and fits['small'] == 0)
            shot(page, f'{name}-{word}-1-trace')
            draw(page, '她' if word == '他' else '一')
            check(page)
            feedback(page)
            shot(page, f'{name}-{word}-2-wrong', 1500)
            page.wait_for_timeout(700)
            page.locator('[data-feedback-continue]').click()
            page.wait_for_timeout(400)
            solve(page, question)
            go_on(page)
            page.locator('[data-summary]').wait_for(timeout=15000)
            open_practice(page, guest, word)
            question = practice_until(page, questions, 'write')
            fits = page.evaluate(FITS)
            ok(f'size {name} {word}: from memory fits {fits}', not fits['wide'] and fits['pad'] and fits['small'] == 0)
            shot(page, f'{name}-{word}-3-memory')
            show_me(page).click()
            page.wait_for_timeout(300)
            shot(page, f'{name}-{word}-4-copy')
        for word in ('你', '它们'):
            open_practice(page, guest, word)
            question = practice_until(page, questions, 'order')
            tiles = question['order']['tiles']
            shot(page, f'{name}-{word}-5-order')
            put(page, [tiles[1], tiles[0], *tiles[2:]])
            check(page)
            page.get_by_text(re.compile('^Not quite')).first.wait_for()
            shot(page, f'{name}-{word}-6-red', 700)
            page.locator('[data-line] button').first.click()
            page.wait_for_timeout(350)
            fits = page.evaluate(FITS)
            ok(f'size {name} {word}: word tiles fit {fits}', not fits['wide'] and fits['small'] == 0)
            shot(page, f'{name}-{word}-7-gap')
        ctx.close()


TESTS = {'trace': t_trace, 'show me': t_show_me, 'same sound': t_same_sound, 'look alike': t_look_alike, 'typed pinyin': t_typed_pinyin, 'order tiles': t_order_tiles, 'order review': t_order_review,
         'names': t_names, 'level four': t_level_four, 'sizes': t_sizes}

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
