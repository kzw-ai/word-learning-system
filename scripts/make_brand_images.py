"""生成图标和分享图：深蓝底托着白色田字格里的「词」，和页面里「正在学的词」是同一个记号。

    python3 scripts/make_brand_images.py                      # 网页用的，写进 public/
    python3 scripts/make_brand_images.py --app <mobile/assets/images>   # 再加上 App 用的（iOS、安卓图标，启动图）

网页：icon-512、icon-192（装到主屏幕、苹果设备）、app-icon（首页左上角）、favicon.ico、share.png（分享网址时的标题图，1200×630）。
颜色照 tailwind.config.js 的 ios-*，田字格照 components/learning/WordTiles.tsx，改了那边重跑一次。
需要 playwright（跑网页测试时已经装过）和 Pillow。
"""
import argparse
import io
from pathlib import Path

from PIL import Image
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
PUBLIC = ROOT / 'public'
BLUE, LABEL, PINYIN, SECONDARY, PANEL, GRID = '#2347e5', '#0e1433', '#3a4263', '#5a6180', '#eff2fa', '#d3daef'

# 边长 1024 的图标。tile：田字格占多宽；grid：虚线多粗（0 不画，小图标上是一团灰）；stroke：楷体笔画加粗多少，图标越小越要粗
ICON = '''<style>
* { margin: 0; box-sizing: border-box; }
body { width: 1024px; height: 1024px; background: %(back)s; display: grid; place-items: center; }
.tile { position: relative; width: %(tile)spx; height: %(tile)spx; border-radius: %(radius)spx; background: %(face)s; display: grid; place-items: center; }
.tile i { position: absolute; border: 0 dashed %(line)s; }
.tile i:nth-child(1) { inset: 9%% auto 9%% 50%%; border-left-width: %(grid)spx; margin-left: calc(%(grid)spx / -2); }
.tile i:nth-child(2) { inset: 50%% 9%% auto 9%%; border-top-width: %(grid)spx; margin-top: calc(%(grid)spx / -2); }
.tile b { position: relative; font: 400 %(size)spx/1 WordKai; color: %(ink)s; -webkit-text-stroke: %(stroke)spx %(ink)s; }
</style><body lang="zh-CN"><div class="tile"><i></i><i></i><b>词</b></div></body>'''


def icon(tile=640, grid=7, stroke=8, back=BLUE, face='#fff', ink=LABEL, line=GRID, char=0.8):
    return ICON % dict(tile=tile, radius=round(tile * 0.14), grid=grid, stroke=stroke, size=round(tile * char),
                       back=back, face=face, ink=ink, line=line)


SHARE = '''<style>
* { margin: 0; box-sizing: border-box; }
body { width: 1200px; height: 630px; background: #fff; color: %(label)s; overflow: hidden; font-family: WordSans, sans-serif; }
.wrap { height: 100%%; padding: 0 64px 0 80px; display: flex; align-items: center; justify-content: space-between; gap: 48px; }
.brand { font-size: 32px; font-weight: 600; color: %(blue)s; }
h1 { margin-top: 26px; font-size: 60px; line-height: 1.14; white-space: nowrap; font-weight: 700; letter-spacing: -0.025em; }
p { margin-top: 24px; font-size: 31px; line-height: 1.35; color: %(secondary)s; }
.card { width: 456px; height: 502px; flex: none; background: %(blue)s; border-radius: 48px; display: flex; flex-direction: column; align-items: center; justify-content: center; color: #fff; }
.tiles { display: flex; gap: 14px; }
.tile { position: relative; width: 180px; height: 180px; border-radius: 26px; background: #fff; display: grid; place-items: center; }
.tile i { position: absolute; border: 0 dashed %(grid)s; }
.tile i:nth-child(1) { inset: 9%% auto 9%% 50%%; border-left-width: 3px; margin-left: -1.5px; }
.tile i:nth-child(2) { inset: 50%% 9%% auto 9%%; border-top-width: 3px; margin-top: -1.5px; }
.tile b { position: relative; font: 400 144px/1 WordKai; color: %(label)s; }
.pinyin { margin-top: 26px; font-size: 46px; font-weight: 600; }
.meaning { margin-top: 8px; font-size: 30px; font-weight: 500; }
</style><body><div class="wrap">
  <div><div class="brand">Zici: Learn Chinese Words</div><h1>HSK 1 to 4 words<br>in five short steps</h1>
    <p>Characters, meaning, phrases,<br>sentences, practice.</p></div>
  <div class="card"><div class="tiles" lang="zh-CN"><span class="tile"><i></i><i></i><b>发</b></span><span class="tile"><i></i><i></i><b>现</b></span></div>
    <div class="pinyin">fāxiàn</div><div class="meaning">to discover, to find</div></div>
</div></body>''' % dict(label=LABEL, blue=BLUE, secondary=SECONDARY, grid=GRID)

LARGE = icon()
# 首页左上角 28px、标签页 32 和 48px：田字格大一点，不画虚线，笔画加粗
SMALL = icon(tile=780, grid=0, stroke=22, char=0.84)
# 16 像素：格子里的字糊成一团，直接蓝底白字
TINY = icon(tile=1024, grid=0, stroke=30, face=BLUE, ink='#fff', char=0.92)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--app', type=Path, help='App 的 mobile/assets/images')
    args = parser.parse_args()
    # 字体地址写的是网站根目录，本地打开时换成相对 public 的
    fonts = ''.join((ROOT / 'styles' / name).read_text(encoding='utf-8') for name in ('hanzi-font.css', 'ui-font.css'))
    head = f'<!doctype html><html lang="en"><meta charset="utf-8"><style>{fonts.replace("url(/fonts/", "url(fonts/")}</style>'
    page_file = PUBLIC / '.brand-image.html'
    try:
        with sync_playwright() as p:
            browser = p.chromium.launch()
            page = browser.new_page()

            def shoot(html, width=1024, height=1024, transparent=False):
                page_file.write_text(head + html, encoding='utf-8')
                page.set_viewport_size({'width': width, 'height': height})
                page.goto(page_file.as_uri())
                page.evaluate('document.fonts.ready')
                if not page.evaluate("[...document.querySelectorAll('b')].every(b => document.fonts.check('148px WordKai', b.textContent))"):
                    raise SystemExit('楷体没加载上')
                image = Image.open(io.BytesIO(page.screenshot(omit_background=transparent)))
                return image.convert('RGBA' if transparent else 'RGB')

            large, small, tiny, share = shoot(LARGE), shoot(SMALL), shoot(TINY), shoot(SHARE, 1200, 630)
            app = args.app and {
                # 安卓自适应图标：系统会裁成圆的、方的，只保证中间 66/108 看得到
                'android-icon-foreground': shoot(icon(tile=500, grid=6, stroke=7, back='transparent'), transparent=True),
                # 主题图标（安卓 13）：系统只取形状、自己上色，格子留空、字是实的
                'android-icon-monochrome': shoot(icon(tile=500, grid=0, stroke=9, back='transparent', face='transparent', ink='#fff', char=1.0), transparent=True),
                'splash-icon': shoot(icon(tile=760, grid=8, stroke=9, back='transparent'), transparent=True),
            }
            browser.close()
    finally:
        page_file.unlink(missing_ok=True)

    def save(image, path, size=None):
        (image.resize((size, size), Image.Resampling.HAMMING) if size else image).save(path, optimize=True)
        print(path.name, path.stat().st_size)

    save(share, PUBLIC / 'share.png')
    save(large, PUBLIC / 'icon-512.png', 512)
    save(large, PUBLIC / 'icon-192.png', 192)
    save(small, PUBLIC / 'app-icon.png', 96)

    def rounded(image, n):
        """标签页图标自己带圆角"""
        mask = Image.new('L', (1024, 1024), 0)
        from PIL import ImageDraw
        ImageDraw.Draw(mask).rounded_rectangle((0, 0, 1023, 1023), 210, fill=255)
        image = image.convert('RGBA')
        image.putalpha(mask)
        return image.resize((n, n), Image.Resampling.HAMMING)

    frames = [rounded(tiny, 16), rounded(small, 32), rounded(small, 48)]
    frames[-1].save(PUBLIC / 'favicon.ico', format='ICO', sizes=[f.size for f in frames], append_images=frames[:-1])
    if app:
        save(large, args.app / 'icon.png')
        save(small, args.app / 'app-icon.png', 96)
        save(rounded(small, 48), args.app / 'favicon.png')
        save(Image.new('RGB', (1024, 1024), BLUE), args.app / 'android-icon-background.png')
        save(app['android-icon-foreground'], args.app / 'android-icon-foreground.png')
        save(app['android-icon-monochrome'], args.app / 'android-icon-monochrome.png', 432)
        save(app['splash-icon'], args.app / 'splash-icon.png', 512)


if __name__ == '__main__':
    main()
