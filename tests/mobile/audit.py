"""版面检查：在一台手机上走一遍学习者会看到的页面和主要状态（新手引导、答错、打字和键盘、做完一个词的小结、
第二个词的汉字页、登录注册……），每一步截图，并自动量出常见的版面问题。量不出「好不好看」，截图要人看。

  python3 tests/mobile/audit.py ios <模拟器 UDID> <名字>
  python3 tests/mobile/audit.py android [名字]
  python3 tests/mobile/audit.py report            # 把各台的结果汇总成 .review/layout/报告.md

截图和每台的结果在 .review/layout/（MOBILE_OUT 可改）。前置准备同 walk.py，见 docs/core/测试文档.md。
"""
import json
import os
import sys
import time
from pathlib import Path

from drivers import AndroidDriver, IOSDriver
from walk import ONBOARDING_JS, OPTION, ROOT, SAID_JS, Walk

OUT = Path(os.environ.get('MOBILE_OUT', ROOT / '.review' / 'layout'))

# 两份量法共用：看哪些元素。有弹层（新手引导、确认框）时只看弹层，背后那页盖着是正常的。
# 内容在 Screen 里自己滚（data-screen-scroll），滚到底栏下面的那部分看不见，按露出来的部分量（visible）。
# 1 像素见方的是只给读屏器的文字（sr-only），不量
COMMON_JS = r"""
  const vw = innerWidth, vh = innerHeight;
  const root = [...document.querySelectorAll('[role=dialog][aria-modal=true], [role=alertdialog]')].pop() || document.body;
  const all = selector => [...root.querySelectorAll(selector)];
  // 1 像素见方、切掉其余部分的（sr-only）只给读屏器：里面再套一层的（夹着的中文）自己的方框不小，也不算
  const srOnly = e => e.getBoundingClientRect().width <= 1 && getComputedStyle(e).overflow !== 'visible';
  const tucked = e => { for (let n = e.parentElement; n && n !== root; n = n.parentElement) if (srOnly(n)) return true; return false; };
  const shown = e => { const cs = getComputedStyle(e), r = e.getBoundingClientRect();
    return cs.display !== 'none' && cs.visibility !== 'hidden' && +cs.opacity > 0.05 && r.width > 1 && r.height > 1 && !tucked(e); };
  const visible = e => { const r = e.getBoundingClientRect(), box = e.closest('[data-screen-scroll]')?.getBoundingClientRect();
    return {left: r.left, right: r.right, top: Math.max(r.top, box ? box.top : 0), bottom: Math.min(r.bottom, box ? box.bottom : vh)}; };
  const onScreen = r => r.bottom > r.top && r.right > 0 && r.left < vw;
  const ownText = e => [...e.childNodes].some(n => n.nodeType === 3 && n.textContent.trim());
  const texts = all('*').filter(e => ownText(e) && shown(e) && onScreen(visible(e)));
  // 纯装饰（插图、快捷键）。例句、田字格里的字也是 aria-hidden，但旁边另有一份 1 像素的原文给读屏器：那是给人看的正文，照样量
  const decorative = e => { const hidden = e.closest('[aria-hidden="true"]');
    return hidden !== null && ![...hidden.parentElement.children].some(o => o !== hidden && srOnly(o) && o.textContent.trim()); };
"""
# 每一步量的东西（标准见 docs/core/界面检查记录.md「评审标准」）：横向溢出、文字超出屏幕、字号、点按目标、被截断的文字、
# 被别的元素盖住的文字（取露出来那部分中心点上最上层的元素）、各滚动区域还藏着多少内容。
# 字号：正文最小一档是 15px（text-note）；标签栏、日历、快捷键、插图、首页五步的名字是标签，不小于 12px
# 点按目标：高宽都不小于 44px；句子里的文字链接（Try again、Look anyway）高不小于 36px
MEASURE_JS = r"""() => {""" + COMMON_JS + r"""
  const label = e => (e.innerText || e.getAttribute('aria-label') || e.getAttribute('placeholder') || e.tagName)
    .replace(/\s+/g, ' ').trim().slice(0, 40);
  const uniq = a => [...new Set(a)];
  const se = document.scrollingElement;
  const fontSize = e => parseFloat(getComputedStyle(e).fontSize);
  const isTag = e => e.closest('nav[aria-label="Main"], [role=img], kbd, section[aria-label="How you learn a word"] li') || decorative(e);
  // 单选框本身藏着（sr-only），能点的是外面的 label
  const targets = all('button, a, [role=button], [role=radio], [role=switch], input, select, textarea, label').filter(e => e.tagName !== 'LABEL' || e.querySelector('input'));
  const inline = e => e.matches('button, a') && getComputedStyle(e).display.startsWith('inline') && e.parentElement.matches('p');
  return {
    path: location.pathname, viewport: [vw, vh],
    overflowX: Math.max(0, se.scrollWidth - vw),
    offscreenText: uniq(texts.filter(e => { const r = e.getBoundingClientRect(); return r.right > vw + 1 || r.left < -1; }).map(label)),
    smallText: uniq(texts.filter(e => fontSize(e) < (isTag(e) ? 12 : 15))
      .map(e => `${label(e)} (${getComputedStyle(e).fontSize})`)),
    smallTargets: uniq(targets.filter(e => shown(e) && onScreen(visible(e)) && !getComputedStyle(e).clip.startsWith('rect(0'))
      .filter(e => { const r = e.getBoundingClientRect(); return r.height < (inline(e) ? 35.5 : 43.5) || r.width < 43.5; })
      .map(e => { const r = e.getBoundingClientRect(); return `${label(e)} (${Math.round(r.width)}×${Math.round(r.height)})`; })),
    clippedText: uniq(texts.filter(e => e.scrollWidth > e.clientWidth + 1 && ['hidden', 'clip'].includes(getComputedStyle(e).overflowX)).map(label)),
    coveredText: uniq(texts.filter(e => { const r = visible(e);
      const x = Math.min(Math.max((r.left + r.right) / 2, 1), vw - 1), y = Math.min(Math.max((r.top + r.bottom) / 2, 1), vh - 1);
      // 看不见的控件盖在自己的说明上（整行能点的开关、手写格里的「Write here」）不算
      const top = document.elementFromPoint(x, y);
      return top && !e.contains(top) && !top.contains(e) && !top.matches('canvas') && +getComputedStyle(top).opacity > 0.05; }).map(label)),
    hiddenByScroll: [se, ...all('*')].filter(e => e === se
        ? e.scrollHeight > e.clientHeight + 1
        : ['auto', 'scroll'].includes(getComputedStyle(e).overflowY) && e.scrollHeight > e.clientHeight + 1 && shown(e))
      .map(e => ({area: e === se ? 'page' : e.matches('[data-screen-scroll]') ? 'content' : String(e.className).slice(0, 50), px: e.scrollHeight - e.clientHeight})),
  };
}"""
# 美学指标：文字对比度（WCAG：正文 4.5、大字 3）、大块空白（相邻内容之间空出 15% 屏高以上）、左边缘差 1–6px 的没对齐、
# 一屏的字号 / 字重 / 文字颜色种数、抢眼的主按钮个数、大按钮的高度（54px）、深蓝画板的块数（最多一块）、染了色的汉字、最大的字是谁
AESTHETIC_JS = r"""() => {""" + COMMON_JS + r"""
  const label = e => (e.innerText || e.getAttribute('aria-label') || e.tagName).replace(/\s+/g, ' ').trim().slice(0, 30);
  const parse = c => { const m = (c || '').match(/rgba?\(([^)]+)\)/); if (!m) return null;
    const v = m[1].split(/[\s,\/]+/).filter(Boolean).map(Number); return [v[0], v[1], v[2], v.length > 3 ? v[3] : 1]; };
  const over = (top, base) => base.map((b, i) => top[i] * top[3] + b * (1 - top[3]));
  const background = e => {
    const layers = [];
    for (let n = e; n; n = n.parentElement) {
      const cs = getComputedStyle(n);
      const c = parse(cs.backgroundColor);
      if (c && c[3] > 0) { layers.push(c); if (c[3] >= 1) break; }
      const stops = (cs.backgroundImage.match(/rgba?\([^)]+\)/g) || []).map(parse);
      if (stops.length) { const avg = [0, 1, 2, 3].map(i => stops.reduce((s, x) => s + x[i], 0) / stops.length); layers.push(avg); if (avg[3] >= 1) break; }
    }
    return layers.reverse().reduce((base, l) => over(l, base), [255, 255, 255]);
  };
  const opacity = e => { let o = 1; for (let n = e; n; n = n.parentElement) o *= +getComputedStyle(n).opacity; return o; };
  const lum = c => { const [r, g, b] = c.map(v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
  const contrast = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
  const lowContrast = [];
  for (const e of texts) {
    if (e.closest(':disabled, [aria-disabled=true]') || decorative(e)) continue;  // WCAG 不要求禁用控件和纯装饰
    const cs = getComputedStyle(e), bg = background(e), fg = parse(cs.color);
    if (!fg || cs.backgroundClip === 'text' || cs.webkitBackgroundClip === 'text') continue;  // 渐变字量不准，跳过
    const text = over([...fg.slice(0, 3), fg[3] * opacity(e)], bg);
    const size = parseFloat(cs.fontSize), large = size >= 24 || (size >= 18.66 && +cs.fontWeight >= 700);
    const ratio = contrast(text, bg);
    if (ratio < (large ? 3 : 4.5)) lowContrast.push(`${label(e)} ${ratio.toFixed(2)}`);
  }
  const blocks = all('*').filter(e => shown(e) && onScreen(visible(e))
      && (ownText(e) || ['BUTTON', 'INPUT', 'IMG', 'CANVAS', 'svg', 'TEXTAREA'].includes(e.tagName)))
    .map(visible).map(r => [Math.max(0, r.top), Math.min(vh, r.bottom)]).sort((a, b) => a[0] - b[0]);
  const merged = [];
  for (const [t, b] of blocks) { const last = merged[merged.length - 1]; if (last && t <= last[1]) last[1] = Math.max(last[1], b); else merged.push([t, b]); }
  // 画板高度跟内容走，余白留在画板外面、主按钮上方：内容区以下（主按钮、结果面板、标签栏）上方的空档单独记，不算失衡。
  // 例句页的画板可以长到 500px、句子居中，也单独记
  const bars = all('[data-screen-scroll]').map(e => e.getBoundingClientRect().bottom);
  const barTop = bars.length ? Math.min(...bars) : Infinity;
  const gaps = [], toolbarGaps = [];
  for (let i = 1; i < merged.length; i++) {
    const g = merged[i][0] - merged[i - 1][1];
    if (g <= vh * 0.15) continue;
    (merged[i][0] >= barTop - 2 || location.pathname === '/sentence-learning' ? toolbarGaps : gaps).push(`${Math.round(g)}px（${Math.round(merged[i - 1][1])}–${Math.round(merged[i][0])}）`);
  }
  // 对齐只看正文里左对齐的文字：按钮里、居中的、跟在图标后面的、日历里的本来就不和正文左边对齐
  const centred = e => getComputedStyle(e).justifyContent === 'center';
  const prose = texts.filter(e => !e.closest('button, a, [role=button], label, summary, [role=img]') && ['start', 'left'].includes(getComputedStyle(e).textAlign)
    && !decorative(e) && !e.parentElement.querySelector(':scope > svg') && !centred(e) && !centred(e.parentElement)
    && !(getComputedStyle(e.parentElement).display.includes('flex') && getComputedStyle(e.parentElement).flexDirection === 'column'
         && getComputedStyle(e.parentElement).alignItems === 'center'));
  const byEdge = new Map();
  for (const e of prose) { const x = Math.round(e.getBoundingClientRect().left); if (x < vw * 0.3 && !byEdge.has(x)) byEdge.set(x, label(e)); }
  const edges = [...byEdge.keys()].sort((a, b) => a - b);
  const misaligned = edges.filter((x, i) => i && x - edges[i - 1] >= 1 && x - edges[i - 1] <= 6)
    .map(x => { const p = edges[edges.indexOf(x) - 1]; return `${p}「${byEdge.get(p)}」/${x}「${byEdge.get(x)}」`; });
  const styles = texts.map(e => getComputedStyle(e));
  const hanzi = e => /[\u3000-\u303f\u4e00-\u9fff\uff00-\uffef]/.test([...e.childNodes].filter(n => n.nodeType === 3).map(n => n.textContent).join(''));
  // 字号种数不算大字汉字（按田字格、词块、题干各有大小）、日历和标签栏里的小标签
  const sizes = [...new Set(texts.filter(e => !hanzi(e) && !decorative(e) && !e.closest('[role=img], nav[aria-label="Main"]')).map(e => getComputedStyle(e).fontSize))];
  const weights = [...new Set(styles.map(s => s.fontWeight))];
  const colors = [...new Set(styles.map(s => s.color))];
  // 颜色鲜不鲜：灰、黑、白都带一点蓝，三个分量差不到 60
  const vivid = c => Boolean(c) && c[3] > 0.9 && Math.max(...c.slice(0, 3)) - Math.min(...c.slice(0, 3)) > 60;
  const fill = e => parse(getComputedStyle(e).backgroundColor);
  const wide = e => e.getBoundingClientRect().width >= vw * 0.5, height = e => e.getBoundingClientRect().height;
  const buttons = all('button, a').filter(e => shown(e) && onScreen(visible(e)) && wide(e));
  // 首页「学到一半的词」是整块能点的深蓝画板，不是按钮
  const primary = buttons.filter(e => !e.disabled && height(e) >= 40 && height(e) <= 90
    && (vivid(fill(e)) || getComputedStyle(e).backgroundImage.includes('gradient'))).map(label);
  // 胶囊形的大按钮（主按钮、次要按钮）都高 54px；高出来的是字折成了两行
  const buttonHeights = buttons.filter(e => parseFloat(getComputedStyle(e).borderTopLeftRadius) > 999 && Math.abs(height(e) - 54) > 1)
    .map(e => `${label(e)} ${Math.round(height(e))}px`);
  const brandPanels = all('div, button, section').filter(e => shown(e) && wide(e) && height(e) > 90 && vivid(fill(e))).map(label);
  // 汉字不染色：一律黑、灰或深蓝画板上的白，颜色只放在底、圈、勾叉上。日历、标签栏没有汉字
  const colouredHanzi = [...new Set(texts.filter(e => hanzi(e) && vivid(parse(getComputedStyle(e).color))).map(e => `${label(e)} ${getComputedStyle(e).color}`))];
  const biggest = texts.reduce((m, e) => parseFloat(getComputedStyle(e).fontSize) > (m ? parseFloat(getComputedStyle(m).fontSize) : 0) ? e : m, null);
  return {lowContrast, bigGaps: gaps, toolbarGaps, bottomEmpty: Math.round(vh - (merged.length ? merged[merged.length - 1][1] : 0)),
          misaligned, fontSizes: sizes, fontWeights: weights, textColors: colors.length, primaryButtons: primary,
          buttonHeights, brandPanels, colouredHanzi,
          biggestText: biggest ? `${label(biggest)} (${getComputedStyle(biggest).fontSize})` : ''};
}"""
SCROLL_JS ="""(toBottom) => { [document.scrollingElement, ...document.querySelectorAll('body *')]
  .filter(e => e.scrollHeight > e.clientHeight + 1).forEach(e => { e.scrollTop = toBottom ? e.scrollHeight : 0; }); }"""
BLUR_JS = '() => document.activeElement && document.activeElement.blur()'


class Audit(Walk):
    def __init__(self, driver, name):
        super().__init__(driver, name)
        self.records = []

    def to_top(self):
        """找元素、点选项时页面跟着滚过：回到开头，量和截的是刚打开时看到的样子"""
        self.d.eval(SCROLL_JS, False)
        time.sleep(0.4)

    def capture(self, step, note=''):
        time.sleep(0.8)
        m = self.d.eval(MEASURE_JS)
        m['aesthetics'] = self.d.eval(AESTHETIC_JS)
        m.update(step=step, note=note, shots=[f'{self.name}-{step}.png'])
        self.shot(step)
        # 还有超过 40px 的内容要滚动才看得到：滚到底再截一张，再滚回去
        if any(s['px'] > 40 for s in m['hiddenByScroll']):
            self.d.eval(SCROLL_JS, True)
            time.sleep(0.8)
            self.shot(f'{step}-bottom')
            m['shots'].append(f'{self.name}-{step}-bottom.png')
            self.d.eval(SCROLL_JS, False)
            time.sleep(0.4)
        self.records.append(m)
        print(f'{self.name}: {step} {m["path"]}', flush=True)

    def segment(self, label, fn):
        """一段出错不影响后面几段：记下错误和当时的截图，接着走"""
        try:
            fn()
        except Exception as e:
            print(f'{self.name}: ERROR in {label}: {e!r}', flush=True)
            self.records.append({'step': f'error-{label}', 'error': repr(e), 'path': self.path(), 'shots': []})
            try:
                self.capture(f'error-{label}', f'出错：{e!r}')
            except Exception:
                pass

    def wrong_option(self, right):
        """页面上还能点的（没被划掉的）选项里，挑一个错的"""
        return next(text for text, off in self.options() if text != right and not off)

    def options(self):
        """页面上的选项：[写的字, 点不了]"""
        return self.d.eval('() => { ' + SAID_JS + f""" return [...document.querySelectorAll('{OPTION}')].map(b => [optionText(b), b.disabled]); }}""")

    def answer(self, text):
        self.tap('option', text, 0.8)
        self.tap('text', r'^Check$', 1.8)

    def first_word(self):
        d = self.d
        d.goto('/learning-dashboard')
        self.locate('text', r'^Start now$')
        self.to_top()
        self.capture('03-dashboard', '新访客的看板')
        self.tap('text', r'^Start now$', 2.5)
        self.word_id = d.eval("() => new URLSearchParams(location.search).get('wordId')")
        self.tap('text', r'^I know what it means, but not which words go with it\.$', 0.8)
        self.to_top()
        self.capture('04-self-check', '自评页，选中一项')
        self.tap('text', r'^I’ve never seen this word\.$', 0.8)
        self.tap('text', r'^Continue$', 3)
        self.capture('05-first-step', '自评选「没见过」后的第一步（单字词是词语页）')
        self.swipe('left')
        self.capture('06-collocations', '搭配页')
        while self.path() != '/sentence-learning':
            self.swipe('left')
        self.capture('07-sentences', '例句页')
        self.swipe('left')
        time.sleep(1)

    def exercises(self):
        d = self.d
        questions = d.eval("(id) => fetch(`/api/learning/word/${id}/exercises?limit=5`).then(r => r.json()).then(r => r.data.questions)",
                           self.word_id)
        shown_right = shown_collocation = False
        for i, q in enumerate(questions):
            if q['type'] == 'fill_word':
                self.capture('10-fill-handwriting', '填字题，手写')
                self.tap('text', r'^Type instead$', 1)
                self.tap('css', 'input[data-fill-input]', 1.5)
                self.capture('11-fill-typing-keyboard', '填字题改打字，点输入框（安卓弹键盘；iOS 模拟器默认接硬件键盘，不弹）')
                # 只为截「答错」的样子：直接在页面里填值并发出 React 认的 input 事件（打字本身由 e2e 旅程测试覆盖；
                # 各平台的打字通道在模拟器上不稳：iOS WebDriver 发字不生效，安卓输入法首次会弹手写笔教程）
                d.eval("""(v) => { const el = document.querySelector('input[data-fill-input]');
                  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, v);
                  el.dispatchEvent(new Event('input', {bubbles: true})); }""", '错')  # 要是汉字：填字母的话不判分，只提示「要打汉字」
                d.eval(BLUR_JS)
                time.sleep(0.8)
                self.tap('text', r'^Check$', 1.8)
                self.capture('12-fill-wrong', '填字题答错')
            elif i == 0:
                self.capture('08-question', f'选择题（{q["type"]}）')
                # 第一次选错先不揭晓，划掉再选；再错才揭晓。干扰项每次请求都重新随机，从页面上还能点的选项里挑错的
                self.answer(self.wrong_option(q['correctAnswer']))
                self.capture('09-choice-again', '选择题第一次选错：划掉，再选一次')
                self.answer(self.wrong_option(q['correctAnswer']))
                self.capture('09-choice-wrong', '选择题第二次还错：揭晓答案')
            else:
                if q['type'] == 'collocation' and not shown_collocation:
                    self.capture('08b-collocation', '搭配题，题干下面是这条搭配的英文意思')
                    shown_collocation = True
                self.answer(q['correctAnswer'])
                if not shown_right:
                    self.capture('09b-choice-right', '选择题答对')
                    shown_right = True
            self.tap('text', r'^Continue$', 2.5)
        # 第一次答错的题在一轮最后再考一次（Once more）：答对
        fill = next((q['correctAnswer'] for q in questions if q['type'] == 'fill_word'), None)
        for k in range(len(questions)):
            if 'Once more' not in self.body():
                break
            if k == 0:
                self.capture('12b-once-more', '一轮最后再考答错过的题')
            if d.eval("() => !!document.querySelector('input[data-fill-input]')"):
                d.eval("""(v) => { const el = document.querySelector('input[data-fill-input]');
                  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, v);
                  el.dispatchEvent(new Event('input', {bubbles: true})); }""", fill)
                d.eval(BLUR_JS)
                self.tap('text', r'^Check$', 1.8)
            else:
                # 按选项认是哪一题（题干显示时整理过，和接口给的不一样）
                shown = [text for text, _ in self.options()]
                self.answer(next(q['correctAnswer'] for q in questions if q['type'] != 'fill_word' and q['correctAnswer'] in shown))
            self.tap('text', r'^Continue$', 2.5)
        time.sleep(1.5)
        self.capture('13-after-word', '做完一个词的小结（有易混淆词时是辨析页）')

    def second_word(self):
        d = self.d
        d.goto('/learning-dashboard')
        self.locate('text', r'^Start now$')
        self.to_top()
        self.capture('14-dashboard-after-one', '学完一个词后的看板')
        self.tap('text', r'^Start now$', 2.5)
        self.tap('text', r'^I’ve never seen this word\.$', 0.8)
        self.tap('text', r'^Continue$', 3)
        self.capture('15-word2-first-step', '第二个词，自评「没见过」后的第一步（多字词是汉字页）')

    def other_pages(self):
        d = self.d
        for step, path, note in [('16-today-review', '/today-review', '今日复习'), ('17-settings', '/settings', '设置'),
                                 ('18-login', '/login', '登录'), ('19-register', '/register', '注册'), ('20-confusable', '/confusable-words', '辨析'),
                                 ('21-privacy', '/privacy', '隐私政策'), ('22-not-found', '/no-such-page', '地址不存在'),
                                 ('23-home-returning', '/', '学过的人的首页')]:
            d.goto(path)
            time.sleep(2.5)
            self.capture(step, note)
        d.goto('/login')
        time.sleep(2)
        self.tap('css', 'input', 1.5)
        self.capture('18b-login-keyboard', '登录，点输入框')
        d.eval(BLUR_JS)

    def run(self):
        d = self.d
        d.goto('/')
        time.sleep(2)
        d.eval("() => { localStorage.clear(); sessionStorage.clear(); document.cookie = 'guest_id=; Max-Age=0; path=/'; }")
        d.goto('/')
        time.sleep(3)
        self.capture('01-onboarding', '新手引导第 1 步')
        for _ in range(4):
            if not d.eval(ONBOARDING_JS):
                break
            time.sleep(1)
        self.capture('02-home', '首页')
        self.segment('first-word', self.first_word)
        self.segment('exercises', self.exercises)
        self.segment('second-word', self.second_word)
        self.segment('other-pages', self.other_pages)


def report():
    """各台的结果 → 一份 Markdown：每一步三台截图并排，下面列自动量出的问题"""
    runs = {p.stem: json.loads(p.read_text()) for p in sorted(OUT.glob('*.json'))}
    steps = []
    for recs in runs.values():
        for r in recs:
            if r['step'] not in steps:
                steps.append(r['step'])
    steps.sort()
    labels = {'overflowX': '横向溢出(px)', 'offscreenText': '文字超出屏幕', 'smallText': '字号太小（正文 < 15px、标签 < 12px）',
              'smallTargets': '点按目标 < 44px', 'clippedText': '文字被截断', 'coveredText': '文字被盖住'}
    lines = ['# 版面检查', '', f'设备：{"、".join(runs)}。截图下面是脚本自动量出的问题；「好不好看」要看截图。', '']
    for step in steps:
        recs = {name: next((r for r in recs if r['step'] == step), None) for name, recs in runs.items()}
        note = next((r.get('note') for r in recs.values() if r and r.get('note')), '')
        lines += [f'## {step} {note}', '', '<table><tr>']
        for name, r in recs.items():
            imgs = ''.join(f'<img src="{s}" width="200"> ' for s in (r or {}).get('shots', []))
            lines.append(f'<td valign="top"><b>{name}</b> <code>{(r or {}).get("path", "")}</code><br>{imgs or "（没走到）"}</td>')
        lines += ['</tr></table>', '']
        for name, r in recs.items():
            if not r:
                continue
            found = [f'{labels[k]}：{r[k] if k == "overflowX" else "；".join(r[k])}' for k in labels if r.get(k)]
            found += [f'要滚动：{s["area"] or "?"} 藏了 {s["px"]}px' for s in r.get('hiddenByScroll', [])]
            a = r.get('aesthetics') or {}
            if a.get('lowContrast'):
                found.append('对比度不足：' + '；'.join(a['lowContrast']))
            if a.get('bigGaps'):
                found.append('大块空白：' + '；'.join(a['bigGaps']))
            if a.get('buttonHeights'):
                found.append('大按钮不是 54px 高：' + '；'.join(a['buttonHeights']))
            if len(a.get('brandPanels', [])) > 1:
                found.append('深蓝画板不止一块：' + '；'.join(a['brandPanels']))
            if a.get('colouredHanzi'):
                found.append('汉字染了色：' + '；'.join(a['colouredHanzi']))
            if a.get('misaligned'):
                found.append('左边缘差几像素没对齐：' + '；'.join(a['misaligned']))
            if len(a.get('fontSizes', [])) > 5:
                found.append(f'字号 {len(a["fontSizes"])} 种：' + ' '.join(a['fontSizes']))
            if a.get('textColors', 0) > 6:
                found.append(f'文字颜色 {a["textColors"]} 种')
            if len(a.get('primaryButtons', [])) > 1:
                found.append('抢眼的主按钮不止一个：' + '；'.join(a['primaryButtons']))
            if r.get('error'):
                found.insert(0, f'出错：{r["error"]}')
            if found:
                lines.append(f'- **{name}**：' + ' ／ '.join(found))
        lines.append('')
    (OUT / '报告.md').write_text('\n'.join(lines))
    print(OUT / '报告.md')


def main():
    platform, *rest = sys.argv[1:]
    if platform == 'report':
        report()
        return
    OUT.mkdir(parents=True, exist_ok=True)
    base = os.environ.get('BASE_URL', 'http://localhost:3100')
    if platform == 'ios':
        udid, name = rest
        driver = IOSDriver(udid, os.environ.get('WD_PORT', '4723'), base, str(OUT))
    else:
        name = rest[0] if rest else 'android'
        driver = AndroidDriver(base, str(OUT))
    audit = Audit(driver, name)
    try:
        audit.run()
    finally:
        (OUT / f'{name}.json').write_text(json.dumps(audit.records, ensure_ascii=False, indent=1))
        driver.close()


if __name__ == '__main__':
    main()
