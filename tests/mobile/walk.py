"""手机兼容性测试：在一台手机上用真实触摸走一遍学新词：看板「Start now」→ 自评 → 左右滑动切换学习步骤 →
例句发音 → 练习选择题 → 手写填字 → 做完的小结。用法、前置准备见 docs/core/测试文档.md「手机兼容性测试」。

  python3 tests/mobile/walk.py ios <模拟器 UDID> <名字>     # safaridriver 端口取 WD_PORT，默认 4723
  python3 tests/mobile/walk.py android [名字]               # 需要装了 playwright 的 Python
"""
import json
import os
import sys
import time
from pathlib import Path

from drivers import AndroidDriver, IOSDriver

ROOT = Path(__file__).resolve().parents[2]
HANZI = ROOT / 'public' / 'hanzi-data'

# 元素上写的字：不算 aria-hidden 的（选项角上电脑用的快捷键数字、田字格里和读屏文字重复的那份）
SAID_JS = """const said = e => { const c = e.cloneNode(true);
    c.querySelectorAll('[aria-hidden="true"]').forEach(n => n.remove());
    return c.textContent.replace(/\\s+/g, ' ').trim(); };
  // 练习题的选项：前面有给读屏器的「A. 」，答完以后面有「(correct answer)」这类
  const optionText = b => said(b).replace(/^[A-D]\\. ?/, '').replace(/ ?\\((correct answer|your answer|not this one)\\)$/, '');"""
# 练习题的选项（选中、划掉都用 aria-pressed、disabled 标着）
OPTION = 'main button[aria-pressed]'
# 找到元素、滚到屏幕中间、记在 window 上。文字按写的字比，取最里层匹配的元素；option 是练习题的选项。
# 只给读屏器的文字（sr-only，1 像素见方）不算
FIND_JS = """(kind, query) => {
  """ + SAID_JS + """
  const usable = e => e.getBoundingClientRect().width > 1 && !e.closest('[aria-hidden="true"]');
  let el;
  if (kind === 'css') {
    el = [...document.querySelectorAll(query)].filter(usable).pop();
  } else if (kind === 'option') {
    el = [...document.querySelectorAll('""" + OPTION + """')].find(b => usable(b) && optionText(b) === query);
  } else {
    const re = new RegExp(query);
    const hits = [...document.querySelectorAll('button, a, label, [role=button], span, p, div, h1, h2, h3')]
      .filter(e => usable(e) && re.test(said(e)));
    el = hits.find(h => !hits.some(o => o !== h && h.contains(o)));
  }
  if (!el) return false;
  el.scrollIntoView({block: 'center'});
  window.__mobileTarget = el;
  return true;
}"""
TARGET_CENTRE_JS = """() => { const r = window.__mobileTarget.getBoundingClientRect();
  return [r.left + r.width / 2, r.top + r.height / 2, r.left, r.top, r.width]; }"""
# 新手引导：动画期间安卓 uiautomator 导不出界面，直接在页面里点
# 数追踪器记下的事件（每条都会 console.log）：页面切换是客户端路由，进练习页之前装上一直有效
COUNT_EVENTS_JS = """() => { window.__tracked = [];
  const log = console.log;
  console.log = (...a) => { if (a[0] === '📊 Event tracked:') window.__tracked.push([a[1], a[3] && a[3].pageName]); log(...a); };
}"""
TRACKED_JS = """(type, page) => window.__tracked.filter(e => e[0] === type && (!page || e[1] === page)).length"""
# 记下哪一页真的响了哪条录音（playing 事件，不是只请求了文件），有没有退回到浏览器朗读。
# 页面切换是客户端路由，进学习页之前装上一直有效
PROBE_JS = """() => {
  window.__heard = []; window.__spoke = false;
  const play = HTMLMediaElement.prototype.play;
  HTMLMediaElement.prototype.play = function () {
    this.addEventListener('playing', () => { window.__heard.push([location.pathname, this.currentSrc || this.src]); }, {once: true});
    return play.apply(this, arguments);
  };
  if (window.speechSynthesis) {
    const speak = speechSynthesis.speak.bind(speechSynthesis);
    speechSynthesis.speak = (u) => { window.__spoke = true; return speak(u); };
  }
}"""
# 答对了：从底部升起的结果面板标着对错（标题有 Correct、Excellent!、That’s it! 三种，后面还可能跟「2 in a row」）
RIGHT_JS = """() => !!document.querySelector('[data-feedback="correct"]')"""
# 页面滚到哪了：内容在 Screen 里自己滚，也看整页有没有跟着动
SCROLLED_JS = """() => [document.scrollingElement, ...document.querySelectorAll('[data-screen-scroll]')].map(e => e.scrollTop)"""
WORD_JS = """() => document.querySelector('[data-target-word]')?.textContent.trim() || ''"""
# 第一页问会多少中文，没答时 Next 点不了：答四级的（走查用的是四级的词）
ONBOARDING_JS = """() => { const ask = [...document.querySelectorAll('[role="dialog"] [role="radio"]')].filter(b => getComputedStyle(b).visibility === 'visible');
  if (ask.length && !ask.some(b => b.getAttribute('aria-checked') === 'true')) { ask[3].click(); return true; }
  const b = [...document.querySelectorAll('button')]
  .find(b => ['Next', 'Get started'].includes(b.textContent.trim()));
  if (b) { b.click(); return true; } return false; }"""


class Walk:
    def __init__(self, driver, name):
        self.d, self.name = driver, name
        self.results = []

    def check(self, label, ok, detail=''):
        self.results.append(ok)
        print(f"{self.name}: {'PASS' if ok else 'FAIL'} {label} {detail}".rstrip(), flush=True)

    def shot(self, step):
        self.d.shot(f'{self.name}-{step}')

    def path(self):
        return self.d.eval('() => location.pathname')

    def body(self):
        return self.d.eval('() => document.body.innerText')

    def locate(self, kind, query, timeout=10):
        end = time.time() + timeout
        while time.time() < end:
            if self.d.eval(FIND_JS, kind, query):
                time.sleep(0.4)
                return self.d.eval(TARGET_CENTRE_JS)
            time.sleep(0.5)
        raise RuntimeError(f'not on page: {query}')

    def tap(self, kind, query, wait=1.5):
        x, y, *_ = self.locate(kind, query)
        self.d.tap(x, y)
        time.sleep(wait)

    def swipe(self, direction):
        w, h = self.d.eval('() => [innerWidth, innerHeight]')
        a, b = (w * 0.8, w * 0.2) if direction == 'left' else (w * 0.2, w * 0.8)
        self.d.swipe(a, h * 0.55, b, h * 0.55)
        time.sleep(1.8)

    def heard(self, path):
        """这一页响过的录音（不算解开自动播放用的那一小段无声）"""
        return [src for page, src in self.d.eval('() => window.__heard') if page == path and '/api/audio/' in src]

    def reads_itself(self, path, timeout=4):
        """进这一页没有点喇叭，录音自己响了（iPhone 的 Safari 不让没点过的播放器出声，见 src/lib/autoPlay.ts）"""
        end = time.time() + timeout
        while time.time() < end and not self.heard(path):
            time.sleep(0.4)
        return bool(self.heard(path)), str(self.heard(path)[:1])

    def audio_played(self, css):
        """点 css 指的播放按钮，看音频文件是不是真的开始播放，没有退回到浏览器朗读。
        以前只看有没有请求音频文件：文件取到了不等于放出声来，退回朗读时 iPhone 静音也不出声"""
        self.d.eval('() => { window.__heard = []; window.__spoke = false; }')
        self.tap('css', css, 2.5)
        played, spoke = self.heard(self.path()), self.d.eval('() => window.__spoke')
        return bool(played and not spoke), f'played={played[:1]} spoke={spoke}'

    def run(self):
        d = self.d
        d.goto('/')
        time.sleep(2)
        d.eval("() => { localStorage.clear(); sessionStorage.clear(); document.cookie = 'guest_id=; Max-Age=0; path=/'; }")
        d.goto('/')
        time.sleep(3)
        for _ in range(6):
            if not d.eval(ONBOARDING_JS):
                break
            time.sleep(1)
        self.shot('01-home')

        d.goto('/learning-dashboard')
        self.locate('text', r'^Start now$')
        d.eval(PROBE_JS)
        self.shot('02-dashboard')
        self.tap('text', r'^Start now$', 2.5)
        word_id = d.eval("() => new URLSearchParams(location.search).get('wordId')")
        word = d.eval(WORD_JS)
        self.check('dashboard Start now -> self-check', self.path() == '/word-learning-entrance' and bool(word),
                   f'{self.path()} word={word}')
        self.shot('03-self-check')

        self.tap('text', r'^I’ve never seen this word\.$', 0.8)
        self.tap('text', r'^Continue$', 3)
        steps = ['/word-learning', '/collocation-learning', '/sentence-learning', '/exercise']
        if len(word) > 1:
            steps.insert(0, '/character-learning')
        self.check('never seen -> first learning step', self.path() == steps[0], self.path())
        self.shot('04-first-step')
        self.swipe('left')
        self.check('swipe left -> next step', self.path() == steps[1], self.path())
        self.swipe('right')
        self.check('swipe right -> previous step', self.path() == steps[0], self.path())
        for _ in range(len(steps)):
            if self.path() == '/sentence-learning':
                break
            self.swipe('left')
        self.check('swipe left through to sentences', self.path() == '/sentence-learning', self.path())
        self.check('word page reads the word by itself', *self.reads_itself('/word-learning', 0))
        self.check('sentence page reads the sentence by itself', *self.reads_itself('/sentence-learning'))
        self.shot('05-sentences')

        self.check('example audio plays', *self.audio_played('main button[title^="Play sentence"]'))
        d.eval(COUNT_EVENTS_JS)
        self.swipe('left')
        self.check('swipe left -> practice', self.path() == '/exercise', self.path())
        time.sleep(1)

        questions = d.eval("(id) => fetch(`/api/learning/word/${id}/exercises?limit=5`).then(r => r.json()).then(r => r.data.questions)",
                           word_id)
        fill = None
        option_audio_checked = False
        for q in questions:
            if q['type'] == 'fill_word':
                fill = q
                break
            self.tap('option', q['correctAnswer'], 0.8)
            self.tap('text', r'^Check$', 1.5)
            self.check(f"{q['type']} question answered", d.eval(RIGHT_JS))
            # 答完以后正确答案上才有发音（选项是中文词时）；查第一个有发音的选项
            option_audio = 'button[title="Play the correct answer"]'
            if not option_audio_checked and d.eval('(css) => !!document.querySelector(css)', option_audio):
                option_audio_checked = True
                self.check('option audio plays after answering', *self.audio_played(option_audio))
            self.tap('text', r'^Continue$', 1.5)
        # 以前练习页每次重渲染（计时器每秒 10 次）都多记一组离开、进入和练习开始
        counts = [d.eval(TRACKED_JS, t, p) for t, p in (('page_enter', 'exercise'), ('exercise_session_start', None))]
        self.check('practice page logged once', counts == [1, 1], f'page_enter, exercise_session_start = {counts}')
        if not fill:
            self.check('fill-in question present', False, str([q['type'] for q in questions]))
            return

        char = fill['correctAnswer']
        _, _, left, top, size = self.locate('css', 'canvas[aria-label^="Handwriting area"]')
        self.shot('06-fill-in')
        scroll = d.eval(SCROLLED_JS)
        medians = json.loads((HANZI / f'{char}.json').read_text())['medians']
        k = size / 240 * 200 / 1024  # hanzi-writer-data 是 1024 见方、y 轴朝上；四周留 1/12 的边
        d.write([[(left + size / 12 + x * k, top + size / 12 + (900 - y) * k) for x, y in m] for m in medians])
        time.sleep(0.8)
        self.check('page does not move while writing',
                   self.path() == '/exercise' and d.eval(SCROLLED_JS) == scroll)
        self.shot('07-written')
        self.tap('text', r'^Check$', 3)
        self.check(f'handwritten {char} graded correct', d.eval(RIGHT_JS))
        self.check('stroke-order animation shown',
                   d.eval('(c) => document.querySelectorAll(`[aria-label="How to write ${c}"] svg`).length', char) == 1)
        self.shot('08-feedback')
        self.tap('text', r'^Continue$', 3)
        # 这个词有易混淆词、又没辨析过时先去辨析页，否则就地换成小结
        self.check('finishing leads to the summary (or the confusable pair)',
                   self.path() == '/confusable-words' or d.eval("() => !!document.querySelector('[data-summary]')"), self.path())
        self.shot('09-summary')


def main():
    platform, *rest = sys.argv[1:]
    out = Path(os.environ.get('MOBILE_OUT', ROOT / '.review' / 'mobile'))
    out.mkdir(parents=True, exist_ok=True)
    base = os.environ.get('BASE_URL', 'http://localhost:3100')
    if platform == 'ios':
        udid, name = rest
        driver = IOSDriver(udid, os.environ.get('WD_PORT', '4723'), base, str(out))
    else:
        name = rest[0] if rest else 'android'
        driver = AndroidDriver(base, str(out))
    walk = Walk(driver, name)
    ok = True
    try:
        walk.run()
    except Exception as e:
        ok = False
        walk.shot('zz-error')
        print(f'{name}: ERROR {e!r} at {walk.path()}', flush=True)
    finally:
        driver.close()
    ok = ok and all(walk.results)
    print(f'{name}: {sum(walk.results)}/{len(walk.results)} passed' + ('' if ok else ' (FAILED)'), flush=True)
    sys.exit(0 if ok else 1)


if __name__ == '__main__':
    main()
