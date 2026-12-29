"""混合复习（/review）的浏览器回归：几个到期的词一轮从头做到小结，中途刷新、离开、断网、换标签页，录音放不出来，
开关关掉退回逐词，从今日复习点单个词，只用键盘，各种尺寸放不放得下，注册、退出时没做完的一轮怎么办。
用法、前置准备见 tests/README.md「网页浏览器回归」。

  python3 tests/web/review_round.py                 # 全部，最后一行应为 N/N passed，退出码 0
  python3 tests/web/review_round.py --list          # 列出场景
  python3 tests/web/review_round.py offline tabs    # 只跑名字里含 offline 或 tabs 的场景

到期的词由脚本直接调后端接口造（作答时间往前推几天），后端地址 WEB_API 默认 http://127.0.0.1:5004；
作答有没有存上直接查后端的数据库副本 WEB_DB（默认 /tmp/webtests.db）。录音由脚本给一段静音，不依赖有没有录音文件。
题目、答案从页面存在本机的那一轮（reviewRound:<身份>:<轮>）里读。
"""
import json
import os
import re
import sqlite3
import struct
import sys
import time
import traceback
import urllib.request
import uuid
from datetime import datetime, timedelta, timezone

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from playwright.sync_api import sync_playwright  # noqa: E402

from helpers import BASE, HIDE, MOBILE, PASSWORD, SHOW, new_user, ok, open_sign_in_form, results, wait_until  # noqa: E402

API = os.environ.get('WEB_API', 'http://127.0.0.1:5004').rstrip('/')
DB = os.environ.get('WEB_DB', '/tmp/webtests.db')
DESKTOP = dict(viewport={'width': 1440, 'height': 900})
# 0.6 秒静音的 WAV（8 kHz，8 位，单声道）
SILENCE = b'RIFF' + struct.pack('<I', 36 + 4800) + b'WAVEfmt ' + struct.pack('<IHHIIHH', 16, 1, 1, 8000, 8000, 1, 8) \
    + b'data' + struct.pack('<I', 4800) + b'\x80' * 4800
PAPER = ('definition', 'collocation', 'fill_word')


# ---------- 造数据 ----------

def api(method, path, guest, body=None):
    req = urllib.request.Request(API + path, method=method, data=json.dumps(body).encode() if body is not None else None,
                                 headers={'Content-Type': 'application/json', 'X-Guest-Id': guest})
    with urllib.request.urlopen(req) as resp:
        return json.load(resp)


def iso(moment):
    return moment.strftime('%Y-%m-%dT%H:%M:%S.000Z')


def paper_questions(guest, word_id):
    try:
        return api('GET', f'/api/learning/word/{word_id}/exercises?limit=5&options=4', guest)['data']['questions']
    except urllib.error.HTTPError:
        return []


def pick_words(guest, count):
    """三种题都有的词，取词号最小的几个：各个词库的词号不一样，不写死"""
    if len(pick_words.found) < count:
        pick_words.found = []
        for word_id in range(1, 200):
            if {q['type'] for q in paper_questions(guest, word_id)} >= set(PAPER):
                pick_words.found.append(word_id)
            if len(pick_words.found) == 8:
                break
    return pick_words.found[:count]


pick_words.found = []


def study(guest, word_id, wrong=(), only=None, days_ago=4):
    """几天前做过第一次练习，今天到期。wrong：答错的题型（这个词会先看学习材料）；only：只做了前几道（第一次练习没做完）"""
    now = datetime.now(timezone.utc)
    past = now - timedelta(days=days_ago)
    session = str(uuid.uuid4())
    api('POST', '/api/learning/session/start', guest, {'sessionId': session, 'userId': guest, 'wordId': word_id, 'sessionType': 'exercise',
                                                      'moduleType': 'exercise', 'initialLevel': 'B', 'startTime': iso(past)})
    for i, question in enumerate(paper_questions(guest, word_id)[:only]):
        at, right = past + timedelta(seconds=20 * i), question['type'] not in wrong
        api('POST', '/api/learning/exercise/record', guest, {
            'sessionId': session, 'attemptId': str(uuid.uuid4()), 'questionId': question['id'], 'questionType': question['type'],
            'userAnswer': question['correctAnswer'] if right else 'x', 'correctAnswer': question['correctAnswer'], 'isCorrect': right,
            'startTime': iso(at), 'endTime': iso(at + timedelta(seconds=10)), 'sentAt': iso(now)})
    api('POST', '/api/learning/session/end', guest, {'sessionId': session, 'endTime': iso(past + timedelta(minutes=3)), 'durationSeconds': 180})


def due_words(guest):
    return [item['word_id'] for item in api('GET', f'/api/review/user/{guest}/due?limit=200', guest)['data']]


def saved_answers(guest):
    """今天存进数据库的作答条数（论文题和两种新题）"""
    con = sqlite3.connect(DB)
    since = (datetime.now(timezone.utc) - timedelta(hours=12)).strftime('%Y-%m-%d %H:%M:%S')
    total = 0
    for table in ('exercise_record', 'extra_exercise_record'):
        total += con.execute(f'select count(*) from {table} r join learning_session s on s.session_id = r.session_id '
                             "where s.user_id = ? and replace(s.start_time, 'T', ' ') > ?", (guest, since)).fetchone()[0]
    con.close()
    return total


# ---------- 开页面、答题 ----------

def serve_audio(page, mode='ok'):
    """录音：ok 给一段静音，missing 都是 404，hang 一直没有回应"""
    page.unroute('**/api/audio/*')
    page.route('**/api/audio/*', lambda route: route.fulfill(status=200, content_type='audio/wav', body=SILENCE) if mode == 'ok'
               else route.fulfill(status=404, body='') if mode == 'missing' else None)


def reviewer(browser, count=4, wrong=None, options=MOBILE, words=None):
    """一个有几个到期词的新访客。wrong：{第几个词: 上次答错的题型}。填字题一律打字：手写由别的脚本查"""
    guest = 'guest_rr' + uuid.uuid4().hex[:20]
    api('PUT', f'/api/users/{guest}/hsk-level', guest, {'level': 4})
    chosen = words or pick_words(guest, count)
    for i, word_id in enumerate(chosen):
        study(guest, word_id, (wrong or {}).get(i, ()))
    return (*device(browser, guest, options), guest, chosen)


def device(browser, guest, options=MOBILE):
    """这个访客的一台设备（各有各的本机存储）"""
    ctx = browser.new_context(locale='en-US', **options)
    ctx.add_cookies([{'name': 'guest_id', 'value': guest, 'url': BASE}])
    ctx.add_init_script("if (!localStorage.getItem('learningSystem.guestId')) {"
                        f"localStorage.setItem('learningSystem.guestId', '{guest}'); localStorage.setItem('learningSystem.onboardingSeen', '1');"
                        "localStorage.setItem('fill-input-mode', 'type'); }")
    page = ctx.new_page()
    page.set_default_timeout(15000)
    serve_audio(page)
    return ctx, page


# 页面里的时间可以往后拨（localStorage 的 __off，毫秒），刷新以后还在
SHIFT = """(() => { const Real = Date; const off = () => Number(localStorage.getItem('__off') || 0);
  window.Date = class extends Real { constructor(...a) { if (a.length) super(...a); else super(Real.now() + off()); } static now() { return Real.now() + off(); } }; })();"""


def leave_for(page, minutes):
    """切到后台，过这么多分钟再回来"""
    page.evaluate(HIDE)
    page.evaluate("(ms) => localStorage.setItem('__off', Number(localStorage.getItem('__off') || 0) + ms)", minutes * 60000)
    page.evaluate(SHOW)


def queued(page):
    """本机还没交上的作答"""
    return page.evaluate("Object.keys(localStorage).filter(key => key.startsWith('reviewRoundAnswer:')).length")


def sign_up(page):
    """注册一个新账号，注册完就登录着它。返回用户名和账号号"""
    user = new_user()
    page.goto(BASE + '/register')
    page.fill('#username', user)
    page.fill('#password', PASSWORD)
    page.fill('#confirmPassword', PASSWORD)
    page.wait_for_timeout(600)
    page.locator('button[type="submit"]').click()
    page.wait_for_function("() => localStorage.getItem('session_token')", timeout=15000)
    page.get_by_role('button', name='Continue').wait_for()
    return user, page.evaluate("localStorage.getItem('user_id')")


def answer_dialogs(page, said, accept):
    """弹出的确认框：记下说了什么，按 accept['now'] 选"""
    page.on('dialog', lambda dialog: (said.append(dialog.message), dialog.accept() if accept['now'] else dialog.dismiss()))


# 没做完的那一轮：第几步、这一步的题和选项。两轮并存时是最近存过的（页面上正在做的）那轮
ROUND = """() => {
  const rounds = Object.keys(localStorage).filter(key => /^reviewRound:/.test(key)).map(key => JSON.parse(localStorage.getItem(key)))
    .filter(round => round.finishedAt === null).sort((a, b) => b.savedAt - a.savedAt);
  if (!rounds.length) return null;
  const round = rounds[0], step = round.steps[round.at];
  return { id: round.id, at: round.at, total: round.steps.length, step, words: round.words, missed: round.missed, current: round.current,
           question: step.questionId ? round.questions[step.questionId] : null,
           options: step.options || (step.questionId ? round.questions[step.questionId].options : []) };
}"""
PHASE = """() => document.querySelector('[data-round-summary]') ? 'summary' : document.querySelector('[data-review-material]') ? 'material'
  : document.querySelector('[data-feedback]') ? 'result' : document.querySelector('[data-stem]') ? 'question' : 'other'"""


def state(page):
    return page.evaluate(ROUND)


def reach(page, *phases, limit=15000):
    """等到页面是这几种之一，返回是哪一种"""
    wait_until(page, lambda: page.evaluate(PHASE) in phases, limit)
    phase = page.evaluate(PHASE)
    assert phase in phases, f'wanted {phases}, got {phase}: {page.inner_text("body")[:300]}'
    return phase


def fill_in(page, right=True):
    """作答但还没按 Check。返回填的、选的是什么"""
    now = state(page)
    question = now['question']
    if question['type'] == 'fill_word':
        answer = question['correctAnswer'] if right else '错'
        page.locator('[data-fill-input]').fill(answer)
        return answer
    options = question['options'] if not now['options'] else now['options']
    answer = question['correctAnswer'] if right else next(o for o in options if o != question['correctAnswer'] and o not in now['current']['eliminated'])
    page.locator('button[aria-pressed]').nth(options.index(answer)).click()
    return answer


def check(page):
    page.wait_for_timeout(120)
    page.get_by_role('button', name='Check', exact=True).click()


def solve(page, right=True):
    """答完一道题，停在结果面板上。选择题要答错得选错两次"""
    answers = [fill_in(page, right)]
    check(page)
    if not right and state(page)['question']['type'] != 'fill_word':
        page.get_by_text('Not quite. Try another one.').wait_for()
        page.wait_for_timeout(600)
        answers.append(fill_in(page, False))
        check(page)
    reach(page, 'result')
    return answers


def go_on(page):
    page.wait_for_timeout(600)   # 同一处刚换上的按钮半秒内不收点击（防连点两下）
    page.locator('[data-feedback-continue]').click()
    page.wait_for_timeout(200)


def finish(page, wrong=lambda now: False, each=None, limit=60):
    """一直做到小结，返回做过的步骤。wrong(now)：这道第一次考的题要不要答错；each(page, now)：每道题作答前看一眼"""
    steps = []
    for _ in range(limit):
        if reach(page, 'summary', 'material', 'question') == 'summary':
            return steps
        now = state(page)
        steps.append(now)
        if now['step']['kind'] == 'material':
            page.wait_for_timeout(600)
            page.get_by_role('button', name='Continue').click()
            page.wait_for_timeout(300)
            continue
        if each:
            each(page, now)
        solve(page, right=bool(now['step'].get('repeat')) or not wrong(now))
        go_on(page)
    raise AssertionError('the round never ended')


def summary_ready(page):
    """小结查完了下次什么时候复习"""
    page.locator('[data-round-summary="saved"]').wait_for()
    page.get_by_role('button', name=re.compile('Back to home|Review .* more')).first.wait_for()
    wait_until(page, lambda: 'Next review' in page.locator('[data-next-review]').inner_text(), 6000)


def body(page):
    return page.inner_text('body')


def nav_note(page):
    """顶栏右边、进度条旁边写的"""
    return page.locator('[data-round-progress]').evaluate("bar => bar.parentElement.nextElementSibling.innerText")


def summary_rows(page):
    """小结里每个词那一行：词、拼音、意思（写出来的几条）、意思占几行、错了几道、右边写的"""
    return page.locator('[data-reviewed-word]').evaluate_all("""rows => rows.map((row) => {
      const gloss = row.querySelector('[data-gloss]'), text = gloss.innerText;
      const pinyin = gloss.querySelector('.text-ios-pinyin')?.innerText ?? '';
      return { word: row.dataset.reviewedWord, pinyin, meaning: text.slice(pinyin.length).trim(), missed: Number(/Missed (\\d+)/.exec(row.innerText)?.[1] ?? 0),
               lines: Math.round(gloss.offsetHeight / parseFloat(getComputedStyle(gloss).lineHeight)), right: row.querySelector('p').lastElementChild.innerText };
    })""")


# ---------- 一轮从头到尾 ----------

def t_round(browser):
    """4 个词完整一轮：先看材料、几种题混着考、错题最后重考、两种新题、小结；每道题只存一遍"""
    ctx, page, guest, words = reviewer(browser, wrong={0: ('collocation',)})
    page.goto(BASE + '/today-review')
    page.get_by_text('are due').wait_for()
    page.get_by_role('button', name='Start reviewing').click()
    page.wait_for_url('**/review')
    leaks = []

    def before_answer(page, now):
        question, text = now['question'], page.inner_text('main')
        word = next(w for w in now['words'] if w['wordId'] == question['wordId'])
        shown = page.locator('[data-stem]').inner_text()
        if question['type'] == 'listen' and (word['word'] in shown or word['pinyin'] in text):
            leaks.append('listen: ' + shown)
        if question['type'] == 'meaning' and (word['pinyin'] in text and not question.get('pinyin')):
            leaks.append('meaning: ' + text)
        # 答完以前选项旁边、题干上没有念答案的按钮（听音题自己的播放钮除外）
        buttons = page.locator('main button[aria-label^="Play"]').count()
        if question['type'] != 'listen' and buttons:
            leaks.append(f'{question["type"]}: {buttons} play buttons')

    failed = set()

    def once_each(now):
        kind = now['question']['type']
        if kind in failed:
            return False
        failed.add(kind)
        return True

    reach(page, 'material')
    ok('round: one card to look at again, with nothing to count', nav_note(page) == 'Look again')
    steps = finish(page, wrong=once_each, each=before_answer)
    questions = [s for s in steps if s['step']['kind'] == 'question']
    first = [s for s in questions if not s['step'].get('repeat')]
    again = [s for s in questions if s['step'].get('repeat')]
    kinds = {s['question']['type'] for s in first}
    ok('round: the material of the word missed last time comes first', steps[0]['step']['kind'] == 'material' and steps[0]['step']['wordId'] == words[0])
    ok('round: questions from the course, listening and meaning questions are all there', kinds >= {'collocation', 'fill_word', 'listen', 'meaning'})
    ok('round: questions of the four words are mixed', len({s['question']['wordId'] for s in first[:6]}) >= 3)
    ids = [s['question']['id'] for s in again]
    ok('round: every missed question comes back once at the end', len(ids) == len(set(ids)) == len(failed)
       and all(s['step'].get('repeat') for s in questions[len(first):]) and {s['question']['type'] for s in again} == failed)
    ok('round: nothing gives the answer away before checking', not leaks)
    if leaks:
        print('  ' + '\n  '.join(leaks))
    summary_ready(page)
    text = body(page)
    ok('round: nothing left today, so the title says it’s done', page.locator('h1').inner_text() == 'Reviews done for today'
       and f'4 words, {len(first) - len(failed)} of {len(first)} right on the first try.' in text and page.locator('[data-done]').count() == 1)
    missed = {}
    for item in first:
        word = next(w['word'] for w in item['words'] if w['wordId'] == item['question']['wordId'])
        missed[word] = missed.get(word, 0) + (item['question']['id'] in ids)
    rows = summary_rows(page)
    ok('round: summary lists the four words, the most missed first', [row['missed'] for row in rows] == sorted(missed.values(), reverse=True)
       and {row['word']: row['missed'] for row in rows} == missed)
    ok('round: each with its pinyin and a whole meaning', all(row['pinyin'] and row['meaning'] and '…' not in row['meaning'] and row['lines'] == 1 for row in rows))
    phrase = next(s['question'] for s in first if s['question']['type'] == 'collocation' and s['question']['id'] in ids)
    ok('round: the phrase missed is written out in full', 'Phrases you missed' in text and re.sub(r'\s', '', page.locator('[data-missed-phrases]').inner_text())
       .startswith(re.sub(r'\s', '', phrase['question']).replace('()', phrase['correctAnswer'])))
    # 选择题答错要选两次，填字题答错一次；最后重考各一次
    ok('round: every answer is saved exactly once', wait_until(page, lambda: saved_answers(guest) == len(first) + len(failed) - 1 + len(again)))
    ok('round: the words are no longer due', due_words(guest) == [])
    ok('round: the address points at the results', page.url.endswith('/review?summary=1'))
    page.reload()
    ok('round: the results are still there after a reload', reach(page, 'summary') == 'summary' and '4 words' in body(page))
    page.wait_for_timeout(600)
    page.get_by_role('button', name='Back to home').click()
    page.wait_for_url(re.compile(re.escape(BASE) + '/?$'))
    page.wait_for_timeout(1500)
    ok('round: home no longer offers a review', page.get_by_role('button', name=re.compile('^(Review \\d|Continue your review)')).count() == 0)
    ctx.close()


def t_one_word(browser):
    """只有 1 个到期的词也是一轮"""
    ctx, page, guest, words = reviewer(browser, count=1)
    page.goto(BASE + '/review')
    steps = finish(page)
    summary_ready(page)
    ok('one word: only its own questions', {s['question']['wordId'] for s in steps} == {words[0]} and len(steps) >= 3)
    ok('one word: summary', '1 word, ' in body(page) and f'{len(steps)} of {len(steps)} right on the first try' in body(page)
       and 'comes back then' in body(page))
    ctx.close()


def t_contrast(browser):
    """小结里的易混淆词：进辨析页，看完回到小结"""
    ctx, page, guest, _ = reviewer(browser, count=1)
    con = sqlite3.connect(DB)
    pair = con.execute('select id from confusable_pairs order by id limit 1').fetchone()[0]
    con.close()
    page.route('**/api/confusable/for-word/*', lambda route: route.fulfill(
        status=200, content_type='application/json', body=json.dumps({'success': True, 'pair_id': pair, 'attempted': False})))
    page.goto(BASE + '/review')
    finish(page)
    summary_ready(page)
    link = page.locator('[data-contrast]')
    ok('contrast: the results name both words', re.match(r'Compare \S+ and \S+', link.inner_text().replace('\n', ' ')) is not None)
    page.wait_for_timeout(600)
    link.click()
    page.wait_for_url('**/confusable-words**')
    page.wait_for_timeout(1500)
    page.get_by_role('button', name='Back to your results').first.click()
    ok('contrast: back to the same results', reach(page, 'summary') == 'summary' and page.locator('[data-reviewed-word]').count() == 1)
    ctx.close()


# 选错的那个词的说明写全了没有：整句都在屏幕里、在 Check 上面，没有被裁掉
NOTE_SEEN = """() => {
  const note = document.querySelector('[data-wrong-option]'), page = document.querySelector('[data-screen-scroll]').getBoundingClientRect();
  const box = note.getBoundingClientRect(), range = document.createRange();
  range.selectNodeContents(note);
  const text = range.getBoundingClientRect();
  return box.bottom <= page.bottom + 1 && box.top >= page.top && text.bottom <= box.bottom + 2 && text.right <= innerWidth;
}"""


def wrong_note(question, picked):
    """选错的那一项应该写的那句话；素材里没有意思的为 None。听音题写上拼音：「买 mǎi: to buy」"""
    meaning, word = (question.get('optionMeaning') or {}).get(picked), (question.get('optionWord') or {}).get(picked)
    pinyin = (question.get('optionPinyin') or {}).get(picked) if question['type'] == 'listen' else None
    return (word and f'{word} means “{picked}”.') if question['type'] == 'meaning' else meaning and f"{picked}{' ' + pinyin if pinyin else ''}: {meaning}"


def same_note(got, wanted):
    """意思放不下时从后面整条去掉，只剩一条还长就去掉括号里的补充：写出来的是开头完整的几条"""
    got = got.strip().replace('\xa0', ' ')
    first = re.sub(r'\s*\([^()]*\)', '', wanted.split('; ')[0])
    return got in (wanted, first) or (wanted.startswith(got + '; ') and '…' not in got)


def t_wrong_option(browser):
    """选错的那个词是什么意思：第一次选错当场说，第二次才选对、两次都选错的，结果面板里也说"""
    for size in ((390, 844), (320, 568)):
        ctx, page, guest, _ = reviewer(browser, count=3, options=dict(MOBILE, viewport={'width': size[0], 'height': size[1]}))
        page.goto(BASE + '/review')
        first, sheet = [], {True: [], False: []}
        turn = 0
        for _ in range(60):
            if reach(page, 'summary', 'question') == 'summary':
                break
            now = state(page)
            question = now['question']
            if now['step'].get('repeat') or question['type'] == 'fill_word':
                solve(page)
                go_on(page)
                continue
            turn += 1
            picked = fill_in(page, right=False)
            check(page)
            page.get_by_text('Not quite. Try another one.').wait_for()
            page.wait_for_timeout(700)
            wanted = wrong_note(question, picked)
            if wanted:
                note = page.locator('[data-wrong-option]')
                first.append(note.count() == 1 and same_note(note.inner_text(), wanted) and page.evaluate(NOTE_SEEN))
            right = turn % 2 == 1
            if not right:
                picked = fill_in(page, right=False)
            else:
                fill_in(page)
            check(page)
            reach(page, 'result')
            page.wait_for_timeout(400)
            wanted = wrong_note(question, picked)
            line = page.locator('[data-option-note]')
            # 矮屏上放不下时这一行收起来
            if wanted and line.is_visible():
                sheet[right].append(same_note(line.inner_text(), wanted))
            elif wanted and size[1] > 700:
                sheet[right].append(False)
            go_on(page)
        ok(f'wrong option {size[0]}: its meaning shows right away, all of it', len(first) >= 4 and all(first))
        ok(f'wrong option {size[0]}: and again in the result, also when the second try is right', all(sheet[True]) and all(sheet[False])
           and (size[1] < 700 or (sheet[True] and sheet[False])))
        ctx.close()


def t_cards_to_look_at(browser):
    """连着几张学习材料：写着第几张。进度条上正在做的那一段宽一点，两边有缝"""
    ctx, page, guest, _ = reviewer(browser, wrong={0: ('collocation',), 1: ('definition',)})
    page.goto(BASE + '/review')
    notes = []
    while reach(page, 'material', 'question') == 'material':
        notes.append(nav_note(page))
        page.wait_for_timeout(600)
        page.get_by_role('button', name='Continue').click()
        page.wait_for_timeout(400)
    ok('cards: counted when there are several', notes == ['Look again · 1/2', 'Look again · 2/2'])
    solve(page)
    go_on(page)
    page.wait_for_timeout(500)
    bar = page.evaluate("""() => [...document.querySelector('[data-round-progress]').children].map((part) => {
      const box = part.getBoundingClientRect(); return [box.left, box.width]; })""")
    others = [width for i, (_, width) in enumerate(bar) if i != 1]
    ok('progress: the question being answered stands out in the bar', len(bar) > 10 and bar[1][1] > 1.6 * max(others)
       and bar[1][0] - bar[0][0] - bar[0][1] > 1.5 and bar[2][0] - bar[1][0] - bar[1][1] > 1.5)
    ctx.close()


def t_long_meanings(browser):
    """释义第一条就很长的词：小结和结果面板里去掉括号里的补充，不铺成好几行，也不截断（被）；两行放得下的留着（双）"""
    con = sqlite3.connect(DB)
    ids = [con.execute("select w.id from word w where (select group_concat(character, '') from (select character from character where word_id = w.id order by id)) = ?", (hanzi,)).fetchone()[0]
           for hanzi in ('被', '双')]
    con.close()
    ctx, page, guest, _ = reviewer(browser, words=ids, options=dict(MOBILE, viewport={'width': 375, 'height': 667}))
    page.goto(BASE + '/review')
    finish(page)
    summary_ready(page)
    rows = {row['word']: row for row in summary_rows(page)}
    ok('long meanings: shortened to a whole phrase', (rows['被']['meaning'], rows['被']['lines']) == ('used to indicate passive voice', 1))
    ok('long meanings: whole when two lines are enough', (rows['双']['meaning'], rows['双']['lines']) == ('pair (of shoes, socks, chopsticks, eyes, etc.)', 2))
    ctx.close()


def t_summary_days(browser):
    """小结里几个词下次不是同一天：右边写各自哪天，错了几道写在意思后面；大字写最早的那天，带星期"""
    ctx, page, guest, words = reviewer(browser, count=3)
    days = [time.strftime('%Y-%m-%d 20:00:00', time.gmtime(time.time() + 86400 * n)) for n in (5, 9, 9)]
    page.route('**/progress', lambda route: route.fulfill(status=200, content_type='application/json', body=json.dumps(
        {'success': True, 'data': [{'wordId': word, 'nextReview': day} for word, day in zip(words, days)]})) if '/analytics/' in route.request.url else route.continue_())
    page.goto(BASE + '/review')
    missed = []
    finish(page, wrong=lambda now: now['question']['type'] != 'fill_word' and now['question']['wordId'] == words[0] and not missed.append(1))
    summary_ready(page)
    wait_until(page, lambda: page.locator('[data-reviewed-word]').first.inner_text().count('Missed') == 1, 3000)
    rows = summary_rows(page)
    local = lambda stamp: page.evaluate("(at) => new Date(at.replace(' ', 'T') + 'Z').toLocaleDateString('en-US', { month: 'short', day: 'numeric' })", stamp)
    ok('days: each word has its own', [row['right'] for row in rows] == [local(day) for day in days])
    ok('days: how many were missed goes after the meaning', rows[0]['missed'] == len(missed) > 1 and rows[0]['meaning'].endswith(f'· Missed {len(missed)}')
       and rows[0]['lines'] <= 2 and all(row['missed'] == 0 for row in rows[1:]))
    big = [line for line in page.locator('[data-next-review]').inner_text().split('\n') if line.strip()]
    ok('days: the soonest one is on top, with the weekday', re.fullmatch(r'(Sun|Mon|Tue|Wed|Thu|Fri|Sat), ' + local(days[0]), big[1]) is not None and 'comes back then' in ' '.join(big))
    ctx.close()


# ---------- 中断、接着做 ----------

def t_home_started(browser):
    """做到一半回首页：画板里放的是这一轮剩下的词。答过题的词已经不在到期列表上，不能放成下一个新词"""
    ctx, page, guest, _ = reviewer(browser, count=1)
    page.goto(BASE + '/review')
    reach(page, 'question')
    word = state(page)['words'][0]['word']
    # 论文题都答完、只剩新题：词离开了到期列表，这一轮还没做完
    while state(page)['question']['type'] not in ('listen', 'meaning'):
        solve(page)
        go_on(page)
    wait_until(page, lambda: due_words(guest) == [], 8000)
    page.goto(BASE + '/')
    page.get_by_role('button', name='Continue your review').wait_for()
    page.wait_for_timeout(1500)
    ok('home: the word has left the due list', due_words(guest) == [])
    ok('home: shows the word left in the review you started', 'Due today' in body(page) and word in body(page))
    ctx.close()


def t_resume(browser):
    """刷新、离开再回来：回到同一道题，划掉的那一项还划着；离开时不问"""
    ctx, page, guest, _ = reviewer(browser)
    asked = []
    page.on('dialog', lambda dialog: (asked.append(dialog.message), dialog.accept()))
    page.goto(BASE + '/review')
    reach(page, 'question')
    for _ in range(2):
        solve(page)
        go_on(page)
    while state(page)['question']['type'] == 'fill_word':
        solve(page)
        go_on(page)
    tried = fill_in(page, right=False)
    check(page)
    page.get_by_text('Not quite. Try another one.').wait_for()
    before = state(page)
    page.reload()
    reach(page, 'question')
    after = state(page)
    ok('resume: same question after a reload', (after['id'], after['at'], after['question']['id']) == (before['id'], before['at'], before['question']['id']))
    ok('resume: the option crossed out stays crossed out', after['current']['eliminated'] == [tried]
       and page.locator('button[aria-pressed]:disabled').count() == 1)
    page.wait_for_timeout(600)
    solve(page)
    page.get_by_role('button', name='Back to reviews').click()
    page.wait_for_url('**/today-review')
    button = page.get_by_role('button', name='Continue your review')
    button.wait_for()
    ok('resume: the review list marks the words already started', page.get_by_text('Started', exact=True).count() >= 1)
    page.goto(BASE + '/')
    home = page.get_by_role('button', name='Continue your review')
    home.wait_for()
    ok('resume: home says how much is left', re.search(r'\d+ questions left', body(page)) is not None)
    page.goto(BASE + '/learning-dashboard')
    page.get_by_role('button', name='Continue your review').click()
    page.wait_for_url('**/review')
    reach(page, 'question')
    now = state(page)
    # 看结果的时候离开：回来是下一道，答过的不再问
    ok('resume: back at the next question, in the same round', now['id'] == before['id'] and now['at'] == before['at'] + 1)
    ok('resume: leaving never asks', asked == [])
    finish(page)
    summary_ready(page)
    ok('resume: finished with all four words', page.locator('[data-reviewed-word]').count() == 4)
    ctx.close()


def leave_round(page):
    page.wait_for_timeout(600)
    page.get_by_role('button', name='Back to reviews').click()
    page.wait_for_url('**/today-review')
    page.locator('[data-review-word]').first.wait_for()
    page.wait_for_timeout(600)


def shown_words(page):
    return page.locator('[data-review-word]').evaluate_all("rows => rows.map(row => row.dataset.reviewWord)")


def t_two_rounds(browser):
    """没做完的一轮里点了一个词单独做，两轮并存：小结、首页、列表、看板说的词数都对得上，接着做从先开的那轮起"""
    ctx, page, guest, _ = reviewer(browser)
    page.goto(BASE + '/review')
    reach(page, 'question')
    # 每个词的论文题都答了：服务器的到期列表上已经没有它们
    while due_words(guest):
        solve(page)
        go_on(page)
        wait_until(page, lambda: queued(page) == 0, 5000)
    first = state(page)
    left = lambda: page.evaluate("""() => Object.keys(localStorage).filter(key => /^reviewRound:/.test(key)).map(key => JSON.parse(localStorage.getItem(key)))
      .filter(round => round.finishedAt === null).reduce((sum, round) => sum + round.missed.length + round.steps.slice(round.at).filter(step => step.kind === 'question').length, 0)""")
    leave_round(page)
    before = shown_words(page)
    page.locator('[data-review-word]').nth(1).click()
    page.wait_for_url('**/review**')
    reach(page, 'question')
    ok('two rounds: the word tapped gets a round of its own', [w['word'] for w in state(page)['words']] == [before[1]])
    leave_round(page)
    ok('two rounds: the review list keeps all the words', len(before) == 4 and sorted(shown_words(page)) == sorted(before)
       and '4' in page.locator('main').inner_text())
    count = left()
    ok('two rounds: the list says how much is left', f'{count} questions left in the review you started.' in body(page) and 'Hardest' not in body(page))
    page.goto(BASE + '/')
    page.get_by_role('button', name='Continue your review').wait_for()
    ok('two rounds: home adds up the questions of both', f'{count} questions left' in body(page))
    page.goto(BASE + '/learning-dashboard')
    page.locator('[data-open-round]').wait_for()
    ok('two rounds: so does the progress page', str(count) in page.locator('[data-open-round]').inner_text().split())
    page.goto(BASE + '/word-learning-entrance')
    page.get_by_role('button', name='Continue your review').wait_for()
    ok('two rounds: so does the self-check page', '4 words' in body(page) and f'{count} questions left in the review you started.' in body(page))
    # 做完点的那个词：不能说今天的都做完了
    page.goto(BASE + '/today-review')
    page.locator(f'[data-review-word="{before[1]}"]').wait_for()
    page.wait_for_timeout(600)
    page.locator(f'[data-review-word="{before[1]}"]').click()
    page.wait_for_url('**/review**')
    finish(page)
    summary_ready(page)
    more = page.get_by_role('button', name='Review 3 more words')
    ok('two rounds: the results say three words are left', '1 word reviewed' in body(page) and more.count() == 1 and '3 words still due today.' in body(page)
       and 'Reviews done' not in body(page))
    page.wait_for_timeout(600)
    more.click()
    reach(page, 'question')
    ok('two rounds: going on picks up the first round', state(page)['id'] == first['id'] and len(state(page)['words']) == 3)
    finish(page)
    summary_ready(page)
    ok('two rounds: nothing left after both', page.get_by_role('button', name=re.compile('Review .* more')).count() == 0 and 'Reviews done for today' in body(page)
       and page.locator('[data-reviewed-word]').count() == 3)
    ctx.close()


def t_one_by_one_left(browser):
    """逐词做完一个词：小结里剩下的词数，混合复习里没做完的也算"""
    ctx, page, guest, words = reviewer(browser, count=4)
    page.goto(BASE + '/review?words=' + ','.join(map(str, words[:3])))
    reach(page, 'question')
    while set(due_words(guest)) & set(words[:3]):
        solve(page)
        go_on(page)
        wait_until(page, lambda: queued(page) == 0, 5000)
    leave_round(page)
    page.goto(BASE + f'/today-review?word={words[3]}')
    page.wait_for_url('**/exercise')
    questions = {q['question']: q for q in paper_questions(guest, words[3])}
    for _ in range(12):
        wait_until(page, lambda: page.evaluate(PHASE) in ('question', 'result') or page.locator('[data-summary]').count() == 1)
        if page.locator('[data-summary]').count():
            break
        if page.locator('[data-fill-input]').count():
            page.locator('[data-fill-input]').fill(next(q['correctAnswer'] for q in questions.values() if q['type'] == 'fill_word'))
        else:
            shown = page.locator('button[aria-pressed]').all_inner_texts()
            question = next(q for q in questions.values() if q['type'] != 'fill_word' and all(any(o in text for text in shown) for o in q['options']))
            page.locator('button[aria-pressed]').filter(has_text=question['correctAnswer']).first.click()
        check(page)
        page.locator('[data-feedback]').wait_for()
        go_on(page)
    summary = page.locator('[data-summary]')
    summary.wait_for()
    ok('one by one: the results count the words left in the unfinished review', re.search(r'3\s+words still due today', summary.inner_text()) is not None)
    ok('one by one: so there is more to review', page.get_by_role('button', name='Continue reviewing').count() == 1 and page.get_by_role('button', name='Finish').count() == 0)
    ctx.close()


def t_other_device(browser):
    """页面放在后台，几个词在别的设备上做过了：回来悄悄查，正在做的不打断；都做完了说清楚"""
    ctx, page, guest, words = reviewer(browser, count=2)
    ctx.add_init_script(SHIFT)
    page.goto(BASE + '/review')
    reach(page, 'question')
    checks = []
    page.on('request', lambda request: checks.append(request.url) if '/round/status' in request.url else None)
    now = state(page)
    here = now['step']['wordId']
    other = next(word_id for word_id in words if word_id != here)
    leave_for(page, 5)
    page.wait_for_timeout(1500)
    ok('other device: a short break is not checked', checks == [])
    picked = fill_in(page, right=False)
    ctx2, page2 = device(browser, guest)
    page2.goto(BASE + f'/review?words={other}')
    finish(page2)
    summary_ready(page2)
    leave_for(page, 11)
    wait_until(page, lambda: len(checks) == 1, 5000)
    page.wait_for_timeout(1000)
    chosen = page.locator('button[aria-pressed="true"]')
    ok('other device: checked after a long one, without touching the answer being given', len(checks) == 1
       and state(page)['question']['id'] == now['question']['id'] and chosen.count() == 1 and picked in chosen.inner_text())
    check(page)
    page.get_by_text('Not quite. Try another one.').wait_for()
    page.wait_for_timeout(600)
    solve(page)
    go_on(page)
    ok('other device: then the word finished there is gone, with a reason', [w['wordId'] for w in state(page)['words']] == [here]
       and page.get_by_text('You already finished 1 word on another device, so you can skip it here.').count() == 1)
    # 剩下的也在那边做完了：从首页点进来，说都做完了，不说「还没有要复习的」
    leave_round(page)
    page2.goto(BASE + '/review')
    finish(page2)
    summary_ready(page2)
    page.goto(BASE + '/')
    page.get_by_role('button', name='Continue your review').wait_for()
    page.wait_for_timeout(600)
    page.get_by_role('button', name='Continue your review').click()
    title = page.get_by_role('heading', name='You already finished these on another device')
    title.wait_for()
    ok('other device: everything was finished there', 'Nothing to review yet' not in body(page) and 'Your next review is' in body(page))
    page.wait_for_timeout(600)
    page.get_by_role('button', name='Back to home').click()
    page.wait_for_url(re.compile(re.escape(BASE) + '/?$'))
    page.wait_for_timeout(1500)
    ok('other device: home stops offering it', page.get_by_role('button', name='Continue your review').count() == 0)
    ctx2.close()
    ctx.close()


def t_other_device_now(browser):
    """正在做的那个词在别的设备上做过了：回来马上换掉，说为什么"""
    ctx, page, guest, words = reviewer(browser, count=2)
    ctx.add_init_script(SHIFT)
    page.goto(BASE + '/review')
    reach(page, 'question')
    here = state(page)['step']['wordId']
    ctx2, page2 = device(browser, guest)
    page2.goto(BASE + f'/review?words={here}')
    finish(page2)
    summary_ready(page2)
    ctx2.close()
    leave_for(page, 11)
    ok('other device: the word on screen is swapped at once, with a reason',
       wait_until(page, lambda: state(page)['step']['wordId'] != here, 5000)
       and page.get_by_text('You already finished 1 word on another device').count() == 1)
    finish(page)
    summary_ready(page)
    ok('other device: the rest is finished here', page.locator('[data-reviewed-word]').count() == 1)
    ctx.close()


def t_offline(browser):
    """断网时照常往下做，恢复后自动补交，不重复；小结里说一声"""
    ctx, page, guest, _ = reviewer(browser, count=2)
    asked = []
    page.on('dialog', lambda dialog: (asked.append(dialog.message), dialog.accept()))
    page.goto(BASE + '/review')
    reach(page, 'question')
    solve(page)
    go_on(page)
    wait_until(page, lambda: saved_answers(guest) == 1)
    page.wait_for_timeout(1500)
    ctx.set_offline(True)
    page.wait_for_timeout(300)
    # 离线时听音题放不出来会换题：这里只管作答补不补得上
    answered = 1
    while reach(page, 'summary', 'question') != 'summary':
        solve(page)
        answered += 1
        go_on(page)
    page.locator('[data-round-summary="waiting"]').wait_for()
    ok('offline: summary says the answers are saved on this device', 'They’re saved on this device' in body(page))
    ok('offline: nothing reached the server meanwhile', saved_answers(guest) == 1)
    ctx.set_offline(False)
    ok('offline: everything is sent once back online, once each', wait_until(page, lambda: saved_answers(guest) == answered, 40000))
    ok('offline: the notice goes away and the next review shows up',
       wait_until(page, lambda: 'saved on this device' not in body(page) and 'Next review' in body(page), 20000))
    ok('offline: no question about leaving', asked == [])
    ctx.close()


def t_offline_close(browser):
    """断网时答的题，关掉页面以后，下次打开哪一页都会补交"""
    ctx, page, guest, _ = reviewer(browser, count=2)
    page.goto(BASE + '/review')
    reach(page, 'question')
    solve(page)
    go_on(page)
    wait_until(page, lambda: saved_answers(guest) == 1)
    page.route('**/api/learning/**', lambda route: route.abort())
    for _ in range(2):
        solve(page)
        go_on(page)
    page.close()
    page = ctx.new_page()
    serve_audio(page)
    page.goto(BASE + '/privacy')
    ok('closed offline: answers are sent from any page next time', wait_until(page, lambda: saved_answers(guest) == 3, 20000))
    ctx.close()


def t_load_failed(browser):
    """取不到题：说清楚，能重试"""
    ctx, page, guest, _ = reviewer(browser, count=1)
    page.route('**/api/review/user/*/due*', lambda route: route.abort())
    page.goto(BASE + '/review')
    page.get_by_text('Couldn’t load your review').wait_for()
    ok('load failed: offline message', 'Check your connection and try again.' in body(page))
    page.unroute('**/api/review/user/*/due*')
    page.wait_for_timeout(600)
    page.get_by_role('button', name='Try again').click()
    ok('load failed: try again works', reach(page, 'question') == 'question')
    ctx.close()


def t_round_broken(browser):
    """取题的接口没有了（只回滚了后端）、一直出错：退回逐词，不停在出错页；断网还是给重试"""
    ctx, page, guest, words = reviewer(browser, count=2)
    route = re.compile(r'/api/review/user/[^/]+/round\?')
    old_pages = re.compile(r'/(character|word|collocation|sentence)-learning$|/exercise$')
    for code in (404, 500):
        page.route(route, lambda r: r.fulfill(status=code, content_type='application/json', body='{"success": false, "error": "x"}'))
        page.goto(BASE + '/review')
        ok(f'round {code}: one word at a time, on the old pages', wait_until(page, lambda: old_pages.search(page.url), 10000))
        page.goto(BASE + '/today-review')
        page.locator('[data-review-word]').nth(1).wait_for()
        name = shown_words(page)[1]
        page.wait_for_timeout(600)
        page.locator('[data-review-word]').nth(1).click()
        wait_until(page, lambda: old_pages.search(page.url), 10000)
        position = page.evaluate("(g) => JSON.parse(localStorage.getItem('learningSession:' + g)).word", guest)
        ok(f'round {code}: the word tapped opens too', old_pages.search(page.url) is not None and position == name)
        page.unroute(route)
    page.route(route, lambda r: r.abort())
    page.goto(BASE + '/review')
    page.get_by_text('Couldn’t load your review').wait_for()
    ok('round unreachable: offline message', 'Check your connection and try again.' in body(page))
    page.unroute(route)
    page.wait_for_timeout(600)
    page.get_by_role('button', name='Try again').click()
    ok('round unreachable: try again works', reach(page, 'question') == 'question')
    # 手上有没做完的一轮、续做检查的接口也没有了：照样接着做
    page.route('**/round/status*', lambda r: r.fulfill(status=404, content_type='application/json', body='{"success": false, "error": "x"}'))
    before = state(page)
    page.reload()
    ok('round gone: the unfinished one can still be finished', reach(page, 'question') == 'question' and state(page)['id'] == before['id']
       and page.get_by_role('button', name='Start a new review').count() == 0)
    ctx.close()


def t_empty(browser):
    ctx, page, guest, _ = reviewer(browser, count=0, words=[])
    page.goto(BASE + '/review')
    page.get_by_role('heading', name='Nothing to review yet').wait_for()
    page.wait_for_timeout(600)
    page.get_by_role('button', name='Back to home').click()
    page.wait_for_url(re.compile(re.escape(BASE) + '/?$'))
    ok('empty: says there is nothing yet and goes home', True)
    ctx.close()


def t_tabs(browser):
    """同一轮不能两个标签页一起做：旧的那个停下，可以拿回来"""
    ctx, page, guest, _ = reviewer(browser, count=2)
    page.goto(BASE + '/review')
    reach(page, 'question')
    before = state(page)
    other = ctx.new_page()
    other.set_default_timeout(15000)
    serve_audio(other)
    other.goto(BASE + '/review')
    reach(other, 'question')
    page.get_by_role('heading', name='Your review is open in another tab').wait_for()
    ok('tabs: the first tab steps aside', True)
    solve(other)
    page.wait_for_timeout(600)
    page.get_by_role('button', name='Continue here').click()
    reach(page, 'question')
    ok('tabs: picked up here after the answer given there', state(page)['at'] == before['at'] + 1)
    other.get_by_role('heading', name='Your review is open in another tab').wait_for()
    ok('tabs: now the other one steps aside', True)
    ctx.close()


def t_summary_kept(browser):
    """停在小结时，别的标签页打开复习：小结不被盖掉"""
    ctx, page, guest, words = reviewer(browser, count=2)
    page.goto(BASE + f'/review?words={words[0]}')
    finish(page)
    summary_ready(page)
    other = ctx.new_page()
    other.set_default_timeout(15000)
    serve_audio(other)
    other.goto(BASE + '/review')
    reach(other, 'question')
    page.wait_for_timeout(1000)
    ok('results: still there when another tab opens the review', page.evaluate(PHASE) == 'summary' and '1 word reviewed' in body(page))
    page.wait_for_timeout(600)
    page.get_by_role('button', name='Review 1 more word').click()
    reach(page, 'question')
    other.get_by_role('heading', name='Your review is open in another tab').wait_for()
    ok('results: going on from here takes over', True)
    ctx.close()


# ---------- 听音题 ----------

def to_listening(page, limit=40):
    """做到第一道听音题，返回这时候的一轮；没有听音题返回 None"""
    for _ in range(limit):
        if reach(page, 'summary', 'question', 'material') == 'summary':
            return None
        now = state(page)
        if now['question'] and now['question']['type'] == 'listen':
            return now
        if now['step']['kind'] == 'material':
            page.wait_for_timeout(600)
            page.get_by_role('button', name='Continue').click()
            page.wait_for_timeout(300)
            continue
        solve(page)
        go_on(page)
    raise AssertionError('no listening question in 40 steps')


def t_cannot_listen(browser):
    """「I can’t listen right now」：这道和后面的听音题都换掉，不算答错"""
    ctx, page, guest, _ = reviewer(browser)
    page.goto(BASE + '/review')
    now = to_listening(page)
    assert now, 'no listening question'
    ok('cannot listen: there is a way out before answering', page.get_by_role('button', name='I can’t listen right now').is_visible())
    page.get_by_role('button', name='I can’t listen right now').click()
    wait_until(page, lambda: page.evaluate(PHASE) == 'summary' or (state(page) or {'question': {}})['question']['type'] != 'listen', 3000)
    left = page.evaluate("""() => { const round = Object.keys(localStorage).filter(key => /^reviewRound:/.test(key)).map(key => JSON.parse(localStorage.getItem(key)))[0];
      return round.steps.slice(round.at).filter(step => step.questionId).map(step => round.questions[step.questionId].type); }""")
    ok('cannot listen: no listening question left in the round', 'listen' not in left)
    ok('cannot listen: asks what the word means instead', 'meaning' in left)
    steps = finish(page)
    summary_ready(page)
    ok('cannot listen: the rest can be finished, nothing counts as missed', all(s['question']['type'] != 'listen' for s in steps)
       and re.search(r'(\d+) of \1 right on the first try', body(page)) is not None)
    ctx.close()


def t_audio_missing(browser):
    """录音放不出来：自动换一道，说一声为什么；不退回浏览器朗读"""
    ctx, page, guest, _ = reviewer(browser)
    ctx.add_init_script("window.__spoken = 0; if (window.speechSynthesis) speechSynthesis.speak = () => { window.__spoken += 1; };")
    page.goto(BASE + '/review')
    reach(page, 'question')
    serve_audio(page, 'missing')
    seen = []
    # 换题很快，听音题一闪就过：看有没有出那句话
    for _ in range(40):
        if reach(page, 'summary', 'question') == 'summary':
            break
        wait_until(page, lambda: state(page) is None or state(page)['question']['type'] != 'listen', 8000)
        if page.get_by_text('The recording didn’t play, so here’s another question.').count():
            seen.append(state(page)['question']['type'])
            spoken = page.evaluate('window.__spoken')
        solve(page)
        go_on(page)
    ok('audio missing: another question instead, with a reason', len(seen) >= 1 and 'listen' not in seen)
    ok('audio missing: never read out by the browser voice', bool(seen) and spoken == 0)
    ok('audio missing: the round can be finished', page.evaluate(PHASE) == 'summary')
    ctx.close()


def t_audio_hangs(browser):
    """录音一直取不到：大约 5 秒后换一道"""
    ctx, page, guest, _ = reviewer(browser)
    page.goto(BASE + '/review')
    now = state(page) if reach(page, 'question') else None
    # 下一道是听音题之前先把录音扣住
    for _ in range(40):
        now = page.evaluate("""() => { const key = Object.keys(localStorage).find(k => /^reviewRound:/.test(k)); const round = JSON.parse(localStorage.getItem(key));
          const next = round.steps[round.at + 1]; return { here: round.questions[round.steps[round.at].questionId]?.type, next: next && round.questions[next.questionId]?.type }; }""")
        if now['here'] == 'listen' or now['next'] == 'listen':
            break
        solve(page)
        go_on(page)
    if now['here'] != 'listen':
        serve_audio(page, 'hang')
        solve(page)
        go_on(page)
    else:
        serve_audio(page, 'hang')
        page.reload()
    page.wait_for_timeout(2500)
    ok('audio hangs: still waiting after 2.5 seconds', state(page)['question']['type'] == 'listen')
    ok('audio hangs: another question a few seconds later', wait_until(page, lambda: state(page)['question']['type'] != 'listen', 6000)
       and page.get_by_text('The recording didn’t play, so here’s another question.').count() == 1)
    ctx.close()


def t_audio_late(browser):
    """声音还没出来就答完了：过后录音超时，不说换了题"""
    ctx, page, guest, _ = reviewer(browser)
    page.goto(BASE + '/review')
    to_listening(page)
    serve_audio(page, 'hang')
    page.reload()
    reach(page, 'question')
    solve(page)
    page.wait_for_timeout(6500)
    go_on(page)
    page.wait_for_timeout(500)
    ok('audio late: no word about another question when none was swapped', page.get_by_text('The recording didn’t play').count() == 0)
    ctx.close()


def t_audio_tap(browser):
    """浏览器不让自动放：等他自己点，不换题"""
    ctx, page, guest, _ = reviewer(browser)
    # 不看 navigator.userActivation：playwright 每次执行脚本都算一次「用户操作」
    ctx.add_init_script("""addEventListener('pointerdown', () => { window.__touched = true; }, true);
        HTMLMediaElement.prototype.play = (play => function () {
          return window.__touched ? play.call(this) : Promise.reject(new DOMException('not allowed', 'NotAllowedError')); })(HTMLMediaElement.prototype.play);""")
    page.goto(BASE + '/review')
    now = to_listening(page)
    page.reload()   # 刷新以后还没有点过页面：浏览器不让自动放
    reach(page, 'question')
    page.get_by_text('Tap to listen').wait_for()
    page.wait_for_timeout(6000)
    ok('audio blocked: waits for a tap, the question stays', state(page)['question']['id'] == now['question']['id'])
    page.get_by_role('button', name='Play the word').click()
    ok('audio blocked: plays on tap', wait_until(page, lambda: page.get_by_text('Tap to hear it again').is_visible(), 5000))
    ctx.close()


# ---------- 入口、退回逐词 ----------

def t_single(browser):
    """今日复习里点一个词：只复习它；做完还能接着复习别的"""
    ctx, page, guest, words = reviewer(browser, count=3)
    page.goto(BASE + '/today-review')
    page.get_by_text('are due').wait_for()
    rows = page.locator('main li button, main button').filter(has_text='left')
    name = rows.nth(1).locator('[lang="zh-CN"]').first.inner_text()
    page.wait_for_timeout(600)
    rows.nth(1).click()
    page.wait_for_url('**/review**')
    reach(page, 'question')
    now = state(page)
    ok('single word: a round of just that word', [w['word'] for w in now['words']] == [name])
    finish(page)
    summary_ready(page)
    ok('single word: summary offers the other two', page.get_by_role('button', name='Review 2 more words').is_visible() and '1 word reviewed' in body(page))
    page.wait_for_timeout(600)
    page.get_by_role('button', name='Review 2 more words').click()
    reach(page, 'question')
    ok('single word: the next round has the rest', len(state(page)['words']) == 2 and name not in [w['word'] for w in state(page)['words']])
    ok('single word: the address is back to the review', wait_until(page, lambda: page.url.endswith('/review'), 3000))
    ctx.close()


def t_entries(browser):
    """首页、看板、今日复习都进混合复习"""
    ctx, page, guest, _ = reviewer(browser, count=2)
    page.goto(BASE + '/')
    button = page.get_by_role('button', name='Review 2 words')
    button.wait_for()
    page.wait_for_timeout(600)
    button.click()
    page.wait_for_url('**/review')
    ok('entries: home', reach(page, 'question') == 'question')
    page.goto(BASE + '/privacy')   # 离开复习页时还会存一次进度，走了再删
    page.evaluate("Object.keys(localStorage).filter(k => k.startsWith('reviewRound:')).forEach(k => localStorage.removeItem(k))")
    page.goto(BASE + '/learning-dashboard')
    page.get_by_role('button', name='Start now').wait_for()
    page.wait_for_timeout(600)
    page.get_by_role('button', name='Start now').click()
    page.wait_for_url('**/review')
    ok('entries: progress page', reach(page, 'question') == 'question')
    ctx.close()


def t_switched_off(browser):
    """混合复习关着：退回逐词，今日复习那边从该看的那一步开始"""
    ctx, page, guest, words = reviewer(browser, count=2)

    def off(route):
        reply = route.fetch()
        route.fulfill(response=reply, body=json.dumps({**reply.json(), 'enabled': False, 'data': []}))
    page.route(re.compile(r'/api/review/user/[^/]+/round\?'), off)
    page.goto(BASE + '/today-review')
    page.get_by_role('button', name='Start reviewing').click()
    page.wait_for_url(re.compile(r'/(character|word|collocation|sentence)-learning$|/exercise$'))
    ok('switched off: one word at a time, on the old pages', True)
    due = due_words(guest)
    position = page.evaluate("(g) => JSON.parse(localStorage.getItem('learningSession:' + g))", guest)
    ok('switched off: starts with the word due first', position['wordId'] == due[0])
    page.get_by_role('button', name='Back to reviews').first.wait_for()
    # 做完这个词，接着下一个：还是从 /review 走一圈，退回逐词
    page.goto(BASE + '/today-review?next=1')
    page.wait_for_url(re.compile(r'/(character|word|collocation|sentence)-learning$|/exercise$'))
    ok('switched off: “next word” goes on one at a time', True)
    ctx.close()


def t_unfinished_practice(browser):
    """第一次练习没做完的词：不进混合复习，照旧接着做它的练习"""
    ctx, page, guest, words = reviewer(browser, count=1)
    other = pick_words(guest, 2)[1]
    study(guest, other, only=1)
    if other not in due_words(guest):
        ok('unfinished practice: not on the review list, so never in a round', True)
        ctx.close()
        return
    page.goto(BASE + f'/review?words={other}')
    page.wait_for_url(re.compile(r'/(character|word|collocation|sentence)-learning$|/exercise$'))
    ok('unfinished practice: goes to its own practice', True)
    ctx.close()


# ---------- 键盘、尺寸 ----------

def t_keyboard(browser):
    """电脑上只用键盘做完一轮：回车往下，1 到 4 选，填字直接打，空格听"""
    ctx, page, guest, _ = reviewer(browser, count=2, wrong={0: ('collocation',)}, options=DESKTOP)
    press = page.keyboard.press
    page.goto(BASE + '/today-review')
    page.get_by_role('button', name='Start reviewing').wait_for()
    page.wait_for_timeout(600)
    press('Enter')
    page.wait_for_url('**/review')
    played = []
    page.on('request', lambda request: played.append(request.url) if '/api/audio/' in request.url else None)
    missed = heard = 0
    for _ in range(40):
        phase = reach(page, 'summary', 'material', 'question')
        if phase == 'summary':
            break
        page.wait_for_timeout(600)
        now = state(page)
        if phase == 'material':
            press('Enter')
            page.wait_for_timeout(400)
            continue
        question = now['question']
        if question['type'] == 'fill_word':
            if not missed:
                missed += 1
                page.keyboard.insert_text('错')
                press('Enter')
                reach(page, 'result')
                page.wait_for_timeout(600)
                press('Enter')          # 照着再打一遍
                reach(page, 'question')
                page.wait_for_timeout(600)
            page.keyboard.insert_text(question['correctAnswer'])
        else:
            options = now['options'] or question['options']
            if question['type'] == 'listen':
                press('Space')
                heard += 1
            press(str(options.index(question['correctAnswer']) + 1))
        page.wait_for_timeout(150)
        press('Enter')
        reach(page, 'result')
        press('Space')
        page.wait_for_timeout(600)
        press('Enter')
        page.wait_for_timeout(300)
    ok('keyboard: a whole round without the mouse', page.evaluate(PHASE) == 'summary' and missed == 1 and heard >= 1 and len(played) >= 3)
    summary_ready(page)
    page.wait_for_timeout(600)
    press('Enter')
    page.wait_for_url(re.compile(re.escape(BASE) + '/?$'))
    ok('keyboard: Enter on the results goes home', True)
    ctx.close()


SIZES = {'390x844': (390, 844), '375x667': (375, 667), '320x568': (320, 568), 'landscape': (844, 390), 'desktop': (1440, 900)}
# 答完以后：最后一个选项露得全、Continue 在屏幕里、没有横向滚动、进度条和两边不叠
FITS = """() => {
  const page = document.querySelector('[data-screen-scroll]').getBoundingClientRect();
  const options = [...document.querySelectorAll('button[aria-pressed]')].map(o => o.getBoundingClientRect());
  const next = document.querySelector('[data-feedback-continue]').getBoundingClientRect();
  const sheet = document.querySelector('[data-feedback]').getBoundingClientRect();
  const wide = document.documentElement.scrollWidth > innerWidth + 1;
  return { options: options.length === 0 || (options[options.length - 1].bottom <= page.bottom + 1 && options[0].top >= page.top - 1),
           next: next.bottom <= innerHeight + 1 && next.top >= sheet.top, wide: !wide,
           cut: ![...document.querySelectorAll('[data-feedback] [data-gloss]')].some(gloss => gloss.closest('p, div').scrollHeight > gloss.closest('p, div').clientHeight + 6) };
}"""


def t_sizes(browser):
    """各种尺寸：答错以后选项都看得见、不被面板盖住，Continue 在屏幕里"""
    for name, (width, height) in SIZES.items():
        options = dict(viewport={'width': width, 'height': height}) if width >= 1000 else dict(viewport={'width': width, 'height': height}, is_mobile=True, has_touch=True)
        ctx, page, guest, _ = reviewer(browser, count=2, options=options)
        page.goto(BASE + '/review')
        bad, seen = [], set()
        while reach(page, 'summary', 'question') != 'summary':
            now = state(page)
            kind = now['question']['type']
            first = kind not in seen and not now['step'].get('repeat')
            seen.add(kind)
            solve(page, right=not first)
            page.wait_for_timeout(700)
            fits = page.evaluate(FITS)
            if not all(fits.values()):
                bad.append((kind, fits))
            go_on(page)
        ok(f'sizes {name}: options and Continue stay in view next to the result', not bad and len(seen) >= 4)
        if bad:
            print('  ', bad)
        ctx.close()


# ---------- 换身份 ----------

def rounds_of(page):
    return page.evaluate("Object.keys(localStorage).filter(key => /^reviewRound:/.test(key))")


def t_accounts(browser):
    """访客没做完的一轮，注册以后接着做；退出时这个账号的都清掉"""
    ctx, page, guest, _ = reviewer(browser, count=2)
    page.goto(BASE + '/review')
    reach(page, 'question')
    solve(page)
    go_on(page)
    before = state(page)
    wait_until(page, lambda: saved_answers(guest) == 1)
    _, account = sign_up(page)
    wait_until(page, lambda: any(f':{account}:' in key for key in rounds_of(page)), 5000)
    page.goto(BASE + '/review')
    reach(page, 'question')
    now = state(page)
    ok('accounts: the unfinished round moves to the new account', (now['id'], now['at']) == (before['id'], before['at'])
       and all(f':{account}:' in key for key in rounds_of(page)))
    solve(page)
    go_on(page)
    page.goto(BASE + '/settings')
    page.wait_for_timeout(1200)
    page.get_by_role('button', name='Sign out', exact=True).first.click()
    page.wait_for_function("() => !localStorage.getItem('session_token')", timeout=15000)
    ok('accounts: signing out clears it from this browser', wait_until(page, lambda: rounds_of(page) == [], 5000))
    ctx.close()


def unsent_account(browser, count=2):
    """登录着一个账号，做完一轮，作答一条都没交上"""
    ctx, page, guest, _ = reviewer(browser, count=count)
    user, account = sign_up(page)
    page.goto(BASE + '/review')
    reach(page, 'question')
    page.route('**/api/learning/**', lambda route: route.abort())
    finish(page)
    page.locator('[data-round-summary="waiting"]').wait_for()
    return ctx, page, user, account


def t_sign_out(browser):
    """还有作答没交上就退出：先问，说清楚会丢几个词的；不退就都还在。都交上了的不问"""
    ctx, page, user, account = unsent_account(browser)
    said, accept = [], {'now': False}
    answer_dialogs(page, said, accept)
    page.goto(BASE + '/settings')
    page.wait_for_timeout(1200)
    waiting = queued(page)
    out = page.get_by_role('button', name=re.compile('^(Sign out|Signing out…)$'))
    out.first.click()
    wait_until(page, lambda: len(said) > 0, 8000)
    ok('sign out: asks first, and says what would be lost', said == ['Your answers for 2 words haven’t been sent yet. Sign out anyway? They’ll be lost.'])
    page.wait_for_timeout(800)
    ok('sign out: staying keeps the account and the answers', page.evaluate("localStorage.getItem('user_id')") == account and waiting > 0
       and queued(page) == waiting and 'Couldn’t sign out' not in body(page))
    # 网慢一点但交得上：交完就退，不问
    page.unroute('**/api/learning/**')
    page.wait_for_timeout(300)
    out.first.click()
    page.wait_for_function("() => !localStorage.getItem('session_token')", timeout=20000)
    ok('sign out: no question once everything is sent', len(said) == 1 and queued(page) == 0 and saved_answers(account) == waiting)
    ctx.close()


def t_sign_out_anyway(browser):
    ctx, page, user, account = unsent_account(browser, count=1)
    said, accept = [], {'now': True}
    answer_dialogs(page, said, accept)
    page.goto(BASE + '/settings')
    page.wait_for_timeout(1200)
    page.get_by_role('button', name='Sign out', exact=True).first.click()
    page.wait_for_function("() => !localStorage.getItem('session_token')", timeout=20000)
    ok('sign out anyway: asked once, for one word', said == ['Your answers for 1 word haven’t been sent yet. Sign out anyway? They’ll be lost.'])
    ok('sign out anyway: nothing of the account stays here', wait_until(page, lambda: rounds_of(page) == [] and queued(page) == 0, 3000))
    ctx.close()


def t_switch_account(browser):
    """直接换登另一个账号：原账号没交上的先交，交不上的先问；不换就还是原来的账号"""
    ctx, page, user, account = unsent_account(browser)
    other = new_user()
    made = page.request.post(BASE + '/api/auth/register', data={'username': other, 'password': PASSWORD, 'skip_guest_merge': True})
    assert made.ok, made.text()
    said, accept = [], {'now': False}
    answer_dialogs(page, said, accept)

    def sign_in():
        page.goto(BASE + '/login')
        open_sign_in_form(page)
        page.fill('#username', other)
        page.fill('#password', PASSWORD)
        page.get_by_role('button', name='Sign in', exact=True).last.click()
    waiting = queued(page)
    sign_in()
    wait_until(page, lambda: len(said) > 0, 12000)
    ok('switch account: asks first', said == ['Your answers for 2 words haven’t been sent yet. Switch accounts anyway? They’ll be lost.'])
    page.wait_for_timeout(1500)
    ok('switch account: staying keeps the account and the answers', page.evaluate("localStorage.getItem('user_id')") == account and queued(page) == waiting)
    page.goto(BASE + '/settings')
    ok('switch account: still signed in after a reload', wait_until(page, lambda: user in body(page), 8000))
    page.unroute('**/api/learning/**')
    sign_in()
    page.wait_for_function("(id) => localStorage.getItem('user_id') !== id", arg=account, timeout=20000)
    ok('switch account: everything is sent first, then no question', len(said) == 1 and saved_answers(account) == waiting and queued(page) == 0)
    ctx.close()


def received(user, right=None):
    """数据库里这个人名下今天的论文题作答条数。right：只数答对的（True）、答错的（False）"""
    con = sqlite3.connect(DB)
    since = (datetime.now(timezone.utc) - timedelta(hours=12)).strftime('%Y-%m-%d %H:%M:%S')
    total = con.execute('select count(*) from exercise_record r join learning_session s on s.session_id = r.session_id '
                        "where s.user_id = ? and replace(s.start_time, 'T', ' ') > ? and (? is null or r.is_correct = ?)",
                        (user, since, right, right)).fetchone()[0]
    con.close()
    return total


def t_sign_up_race(browser):
    """断网答过题再注册：服务器已经并完号、响应还没回来时，另一个标签页恢复联网来补交。都在新账号名下，不多不少"""
    ctx, page, guest, _ = reviewer(browser, count=2)
    waiting = answer_offline(ctx, page, guest)
    other = ctx.new_page()
    other.goto(BASE + '/settings')

    def slow(route):
        reply = route.fetch()  # 服务器已经并完
        ctx.unroute('**/api/learning/**')
        for tab in (other, page):
            tab.evaluate("window.dispatchEvent(new Event('online'))")
        other.wait_for_timeout(2500)
        route.fulfill(response=reply)
    page.route('**/api/auth/register', slow)
    _, account = sign_up(page)
    ok('sign up race: every answer lands in the new account, once',
       wait_until(page, lambda: queued(page) == 0 and received(account) == 1 + waiting, 15000) and received(guest) == 0)
    ctx.close()


def answer_offline(ctx, page, guest):
    """交上一题，再断网答两题。返回几条没交上"""
    page.goto(BASE + '/review')
    reach(page, 'question')
    solve(page)
    go_on(page)
    wait_until(page, lambda: received(guest) == 1)
    ctx.route('**/api/learning/**', lambda route: route.abort())
    solve(page)
    go_on(page)
    solve(page)
    return queued(page)


def t_sign_up_lost(browser):
    """注册成功了、响应却丢了，页面还是访客：之前答的照样补交进账号，用它登录看得到"""
    ctx, page, guest, _ = reviewer(browser, count=2)
    waiting = answer_offline(ctx, page, guest)

    def lost(route):
        route.fetch()
        route.abort()
    page.route('**/api/auth/register', lost)
    user = new_user()
    page.goto(BASE + '/register')
    for field, text in (('username', user), ('password', PASSWORD), ('confirmPassword', PASSWORD)):
        page.fill('#' + field, text)
    page.wait_for_timeout(600)
    page.locator('button[type="submit"]').click()
    page.get_by_text('We couldn’t confirm your sign-up').wait_for()
    ctx.unroute('**/api/learning/**')
    page.evaluate("window.dispatchEvent(new Event('online'))")
    con = sqlite3.connect(DB)
    account = con.execute('select user_id from user_profile where username = ?', (user,)).fetchone()[0]
    con.close()
    ok('sign up, reply lost: what was answered before goes to the account',
       wait_until(page, lambda: queued(page) == 0 and received(account) == 1 + waiting, 15000) and received(guest) == 0)
    ctx.close()


def t_sign_out_two_tabs(browser):
    """一个标签页退出登录、响应慢，另一个标签页正在复习：那边马上停手，不会答了又被清掉；没退成时点一下接着做"""
    ctx, page, guest, _ = reviewer(browser, count=2)
    _, account = sign_up(page)
    page.goto(BASE + '/review')
    reach(page, 'question')
    solve(page)
    go_on(page)
    wait_until(page, lambda: received(account) == 1)
    before = state(page)
    fill_in(page)
    settings = ctx.new_page()
    settings.goto(BASE + '/settings')
    settings.wait_for_timeout(1200)
    paused = 'Your review is open in another tab'
    ctx.route('**/api/auth/logout', lambda route: route.fulfill(status=503, body='{}'))
    settings.get_by_role('button', name='Sign out', exact=True).first.click()
    ok('sign out, two tabs: the review stops right away', wait_until(page, lambda: paused in body(page), 5000))
    settings.get_by_text('Couldn’t sign out').wait_for()
    page.get_by_role('button', name='Continue here').click()
    reach(page, 'question')
    now = state(page)
    ok('sign out, two tabs: when it fails, the review goes on from the same question', (now['id'], now['at']) == (before['id'], before['at']))
    solve(page)
    ok('sign out, two tabs: and answers are still sent', wait_until(page, lambda: received(account) == 2, 8000))
    ctx.unroute('**/api/auth/logout')
    ctx.route('**/api/auth/logout', lambda route: (settings.wait_for_timeout(1500), route.continue_()))
    settings.get_by_role('button', name='Sign out', exact=True).first.click()
    wait_until(page, lambda: paused in body(page), 5000)
    settings.wait_for_function("() => !localStorage.getItem('session_token')", timeout=15000)
    ok('sign out, two tabs: nothing is left behind and nothing was lost', wait_until(settings, lambda: rounds_of(settings) == [] and queued(settings) == 0, 3000)
       and received(account) == 2)
    ctx.close()


def mastered(browser, count=1):
    """进了巩固期、今天到期的词"""
    guest = 'guest_rr' + uuid.uuid4().hex[:20]
    api('PUT', f'/api/users/{guest}/hsk-level', guest, {'level': 4})
    words = pick_words(guest, count)
    phases = lambda: [item['phase'] for item in api('GET', f'/api/review/user/{guest}/round?words=' + ','.join(map(str, words)), guest)['data']]
    # 作答时间最多往前推 31 天。学习期复习完就停，第一次巩固在一周多以后，今天已经到期
    for days in (30, 28.9, 26.8, 24.7, 21.6, 18.5, 15.4):
        for word_id in words:
            study(guest, word_id, days_ago=days)
        if phases() == ['consolidation'] * count:
            break
    assert phases() == ['consolidation'] * count and set(words) <= set(due_words(guest)), (phases(), due_words(guest))
    return (*device(browser, guest), guest, words)


def t_question_changed(browser):
    """做到一半题库换了：一个词的题都判不了，不当成存好了，小结说一声、今天再做一次；另一个词只有填字判不了，照常排，不说还要再来"""
    ctx, page, guest, words = mastered(browser, 2)
    page.goto(BASE + '/review')
    reach(page, 'question', 'material')
    old = {w['sessionId']: w['wordId'] for w in state(page)['words']}

    def updated(route):
        sent = route.request.post_data_json
        if sent['questionType'] in PAPER and (old.get(sent['sessionId']) == words[0] or sent['questionType'] == 'fill_word' and sent['sessionId'] in old):
            sent['correctAnswer'] = 'x'  # 出题以后答案改过
        route.continue_(post_data=json.dumps(sent))
    page.route('**/api/learning/exercise/record', updated)
    finish(page)
    summary_ready(page)
    note = 'We updated 1 word, so some answers weren’t saved. It’ll come up again.'
    ok('question changed: the summary says so', note in body(page) and queued(page) == 0)
    ok('question changed: missing one question does not fail the other word', due_words(guest) == [words[0]])
    if os.environ.get('SHOTS'):
        page.screenshot(path=os.path.join(os.environ['SHOTS'], 'question-changed-summary.png'), full_page=True)
    more = page.get_by_role('button', name='Review 1 more word')
    ok('question changed: the word is still due today', more.count() == 1)
    page.wait_for_timeout(600)
    more.click()
    reach(page, 'question', 'material')
    now = state(page)
    ok('question changed: it comes again with fresh questions, and says why', [w['wordId'] for w in now['words']] == [words[0]] and note in body(page))
    if os.environ.get('SHOTS'):
        page.screenshot(path=os.path.join(os.environ['SHOTS'], 'question-changed-again.png'))
    finish(page)
    summary_ready(page)
    ok('question changed: once saved, today is done', 'Reviews done for today' in body(page) and note not in body(page) and words[0] not in due_words(guest))
    ctx.close()


def t_other_device_short(browser):
    """手机停在这个词的第一题，切走三分钟，同一个词在电脑上复习完了；回来答错：作答照记，下次复习的日子不变"""
    ctx, page, guest, words = mastered(browser)
    page.add_init_script(SHIFT)
    page.goto(BASE + '/review')
    reach(page, 'question')
    laptop_ctx, laptop = device(browser, guest, DESKTOP)
    laptop.goto(BASE + '/review')
    reach(laptop, 'question')
    finish(laptop)
    summary_ready(laptop)
    planned = lambda: next(item for item in api('GET', f'/api/analytics/user/{guest}/progress', guest)['data'] if item['wordId'] == words[0])['nextReview']
    before = planned()
    leave_for(page, 3)
    fill_in(page, right=False)
    check(page)
    ok('other device, short: the late wrong answer is kept', wait_until(page, lambda: received(guest, False) >= 1, 8000))
    ok('other device, short: the new plan stays', before is not None and planned() == before and due_words(guest) == [])
    ok('other device, short: and the rest is not asked again', wait_until(page, lambda: 'You already finished these on another device' in body(page), 8000))
    laptop_ctx.close()
    ctx.close()


def t_open_overnight(browser):
    """复习页一直开着没切走，过了清早 4 点：昨天答错的词不接着昨天的做，说一声；同一轮别的词照旧接着做"""
    ctx, page, guest, words = mastered(browser)
    study(guest, pick_words(guest, 2)[1])
    page.add_init_script(SHIFT)
    page.goto(BASE + '/review')
    missed = set()
    while len(missed) < 2:
        reach(page, 'question')
        now = state(page)
        mine = now['question']['wordId'] == words[0]
        solve(page, right=not mine)
        missed.update([now['question']['id']] if mine else [])
        go_on(page)
    round_id, sent = state(page)['id'], received(guest)
    page.evaluate("() => localStorage.setItem('__off', Number(localStorage.getItem('__off') || 0) + 24 * 3600 * 1000)")
    note = 'It’s a new day, so 1 word will start over.'
    fill_in(page)
    check(page)
    page.wait_for_timeout(500)
    if note not in body(page):  # 正好停在另一个词上：它的作答照收，往下走时才换
        go_on(page)
    ok('open overnight: says it’s a new day', wait_until(page, lambda: note in body(page), 5000))
    if os.environ.get('SHOTS'):
        page.screenshot(path=os.path.join(os.environ['SHOTS'], 'open-overnight.png'))
    now = state(page)
    ok('open overnight: the missed word is gone, the other one goes on', now['id'] == round_id and [w['wordId'] for w in now['words']] != [] and words[0] not in [w['wordId'] for w in now['words']])
    con = sqlite3.connect(DB)
    wrong = con.execute('select count(*) from exercise_record r join learning_session s on s.session_id = r.session_id where s.user_id = ? '
                        'and s.word_id = ? and s.start_time > ?', (guest, words[0], (datetime.now(timezone.utc) - timedelta(hours=12)).strftime('%Y-%m-%d %H:%M:%S'))).fetchone()[0]
    con.close()
    ok('open overnight: nothing more was added to yesterday’s session', wrong <= 4 and received(guest) - sent <= 1)
    ctx.close()


def t_skip_after_a_miss(browser):
    """听音题选错一次以后说不方便听：小结里这次错照样算"""
    ctx, page, guest, _ = reviewer(browser, count=2)
    page.goto(BASE + '/review')
    to_listening(page)
    fill_in(page, right=False)
    check(page)
    page.get_by_text('Not quite. Try another one.').wait_for()
    page.wait_for_timeout(600)
    page.get_by_role('button', name=re.compile('can’t listen')).click()
    finish(page)
    summary_ready(page)
    rows = summary_rows(page)
    ok('skip after a miss: the summary still counts it', sum(row['missed'] for row in rows) == 1)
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
