"""手机上走一遍选等级（三级词 / 四级词）：新访客在首页选 HSK 3 → 开始学第一个词（三级高频第一个「自己」）→
回首页，进度写的是 HSK 3 → 点标签栏的 Settings，「Your level」里还是 HSK 3，换成 HSK 4 → 点 Learn 回首页，
进度跟着换，刷新后等级还在（学过的人在设置页换等级，首页只有第一次来的人能选）。
用法同 walk.py，也可以 tests/mobile/run_all.sh level 三台同时跑。

  python3 tests/mobile/level.py ios <模拟器 UDID> <名字>
  python3 tests/mobile/level.py android [名字]
"""
import os
import re
import sys
import time
from pathlib import Path

from drivers import AndroidDriver, IOSDriver
from walk import ONBOARDING_JS, ROOT, WORD_JS, Walk

H1_JS = "() => (document.querySelector('h1')?.innerText || '').replace(/\\s+/g, ' ').trim()"
LEVEL_JS = """() => document.querySelector('[role=radiogroup][aria-label="Your level"] [role=radio][aria-checked=true]')
  ?.innerText.split('\\n')[0].trim() || ''"""
# 首页的进度行（整行能点，去看板）：「Progress: 1 of 498 HSK 3 words studied」
PROGRESS_JS = """() => document.querySelector('button[aria-label^="Progress: "]')?.getAttribute('aria-label') || ''"""
TAB = 'nav[aria-label="Main"] a[href="%s"]'


class LevelWalk(Walk):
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
        self.check('new visitor who answered HSK 4 sees it on the home page', d.eval(H1_JS) == 'Learn HSK 4 words', d.eval(H1_JS))
        self.shot('l1-new-hsk4')

        self.tap('text', r'^HSK 3$', 1.5)
        self.check('choosing HSK 3 changes the title', d.eval(H1_JS) == 'Learn HSK 3 words', d.eval(H1_JS))
        self.shot('l2-new-hsk3')

        self.tap('text', r'^Start my first word', 3)
        word = d.eval(WORD_JS)
        self.check('first word is the top HSK 3 word', self.path() == '/word-learning-entrance' and word == '自己',
                   f'{self.path()} word={word}')
        self.shot('l3-self-check')
        self.tap('text', r'^I’ve never seen this word\.$', 0.8)
        self.tap('text', r'^Continue$', 3)

        d.goto('/')
        time.sleep(3)
        progress = d.eval(PROGRESS_JS)
        self.check('returning learner sees HSK 3 progress', re.search(r'of \d+ HSK 3 words', progress) is not None, progress)
        self.shot('l4-returning-hsk3')
        self.tap('css', TAB % '/settings', 2)
        self.check('settings still has HSK 3', self.path() == '/settings' and d.eval(LEVEL_JS) == 'HSK 3',
                   f'{self.path()} {d.eval(LEVEL_JS)}')
        self.tap('text', r'^HSK 4$', 2)
        self.check('switching in settings selects HSK 4', d.eval(LEVEL_JS) == 'HSK 4', d.eval(LEVEL_JS))
        self.shot('l5-settings-hsk4')
        self.tap('css', TAB % '/', 2)
        progress = d.eval(PROGRESS_JS)
        self.check('home shows HSK 4 progress', self.path() == '/' and re.search(r'of \d+ HSK 4 words', progress) is not None, f'{self.path()} {progress}')
        self.shot('l6-returning-hsk4')
        d.goto('/settings')
        time.sleep(3)
        self.check('level is kept after reload', d.eval(LEVEL_JS) == 'HSK 4', d.eval(LEVEL_JS))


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
    walk = LevelWalk(driver, name)
    ok = True
    try:
        walk.run()
    except Exception as e:
        ok = False
        walk.shot('zz-level-error')
        print(f'{name}: ERROR {e!r} at {walk.path()}', flush=True)
    finally:
        driver.close()
    ok = ok and all(walk.results)
    print(f'{name}: {sum(walk.results)}/{len(walk.results)} passed' + ('' if ok else ' (FAILED)'), flush=True)
    sys.exit(0 if ok else 1)


if __name__ == '__main__':
    main()
