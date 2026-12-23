"""生成分享网址时的标题图 public/share.png（1200×630）和浏览器标签图标 public/favicon.ico 里 16 像素的一格。

图里的词卡用网站自己的楷体和颜色画，换了界面颜色或词卡样式以后重跑一次：
    python3 scripts/make_share_image.py
需要 playwright（跑网页测试时已经装过）和 Pillow。
favicon 的 32、48 两格原样保留（应用图标缩小的）；16 像素时那张图糊成一团，单独画成蓝底白字「词」。
"""
import io
from pathlib import Path

from PIL import Image
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
PUBLIC = ROOT / 'public'

SHARE = '''<!doctype html><html lang="en"><head><style>
%(fonts)s
* { margin: 0; box-sizing: border-box; }
body { width: 1200px; height: 630px; background: #f2f2f7; color: #111114; overflow: hidden;
       font-family: system-ui, -apple-system, "Helvetica Neue", "PingFang SC", sans-serif; }
.wrap { height: 100%%; padding: 0 84px; display: flex; align-items: center; justify-content: space-between; gap: 64px; }
.brand { display: flex; align-items: center; gap: 18px; font-size: 32px; font-weight: 600; }
.brand img { width: 60px; height: 60px; border-radius: 14px; }
h1 { margin-top: 38px; font-size: 62px; line-height: 1.12; white-space: nowrap; font-weight: 700; letter-spacing: -0.02em; }
p.sub { margin-top: 24px; font-size: 32px; line-height: 1.35; color: #67676d; }
.card { width: 420px; flex: none; background: #fff; border-radius: 44px; padding: 52px 40px 46px; text-align: center; }
.word { font-family: WordKai; font-size: 148px; line-height: 1.1; }
.pinyin { margin-top: 14px; font-size: 40px; font-weight: 500; color: #3a3a40; }
.meaning { margin-top: 10px; font-size: 30px; color: #67676d; }
.steps { margin-top: 38px; display: flex; gap: 8px; }
.steps i { flex: 1; height: 9px; border-radius: 9px; background: #e3e3e9; }
.steps i.done { background: #219167; } .steps i.now { background: #2563eb; }
</style></head><body><div class="wrap">
  <div>
    <div class="brand"><img src="icon-512.png" alt="">Word Learning</div>
    <h1>HSK 3 and 4 words<br>in five short steps</h1>
    <p class="sub">Characters, meaning, phrases, sentences, practice.</p>
  </div>
  <div class="card">
    <div class="word" lang="zh-CN">发现</div>
    <div class="pinyin">fāxiàn</div>
    <div class="meaning">to discover, to find</div>
    <div class="steps"><i class="done"></i><i class="now"></i><i></i><i></i><i></i></div>
  </div>
</div></body></html>'''

# 先按 16 倍画，再缩到 16 像素：笔画落在哪几个像素上由缩小时平均，比直接在 16 像素上排字清楚
SMALL = '''<!doctype html><html><head><style>
* { margin: 0; } body { width: 256px; height: 256px; background: transparent; }
div { width: 256px; height: 256px; border-radius: 52px; background: #1f5ae0; color: #fff; display: flex; align-items: center; justify-content: center;
      font: 600 214px/1 "PingFang SC", "Heiti SC", sans-serif; }
</style></head><body><div lang="zh-CN">词</div></body></html>'''


def main():
    # 字体地址写的是网站根目录，本地打开时换成相对 public 的
    fonts = (ROOT / 'styles' / 'hanzi-font.css').read_text(encoding='utf-8').replace('url(/fonts/', 'url(fonts/')
    page_file = PUBLIC / '.share-image.html'
    try:
        page_file.write_text(SHARE % {'fonts': fonts}, encoding='utf-8')
        with sync_playwright() as p:
            browser = p.chromium.launch()
            page = browser.new_page(viewport={'width': 1200, 'height': 630})
            page.goto(page_file.as_uri())
            page.evaluate('document.fonts.ready')
            if not page.evaluate("document.fonts.check('148px WordKai', '发现')"):
                raise SystemExit('楷体没加载上')
            share = Image.open(io.BytesIO(page.screenshot())).convert('RGB')
            page.set_viewport_size({'width': 256, 'height': 256})
            page.set_content(SMALL)
            small = Image.open(io.BytesIO(page.screenshot(omit_background=True))).convert('RGBA')
            browser.close()
    finally:
        page_file.unlink(missing_ok=True)
    share.save(PUBLIC / 'share.png', optimize=True)

    old = Image.open(PUBLIC / 'favicon.ico').ico
    frames = [small.resize((16, 16), Image.Resampling.LANCZOS), *(old.getimage((n, n)).convert('RGBA') for n in (32, 48))]
    frames[-1].save(PUBLIC / 'favicon.ico', format='ICO', sizes=[f.size for f in frames], append_images=frames[:-1])
    print('share.png', (PUBLIC / 'share.png').stat().st_size, 'favicon.ico', (PUBLIC / 'favicon.ico').stat().st_size)


if __name__ == '__main__':
    main()
