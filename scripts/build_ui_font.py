"""生成网页界面用的英文和拼音字体 WordSans（由 Lexend 改，按 OFL 的保留名条款改名）。

Lexend 是按「读得快、认得准」设计的字体：字宽、字距松、a 是单层写法（和拼音课本一样）。直接用有两处不够，这里补上：
- 没有 ǖ ǘ ǚ ǜ ǹ：nǚ、lǜ 会中途换成系统字体。用它自己的 ü 和声调符号拼出来
- 三声符号偏平，十五六像素时像一声：加高两成
自带字体而不用系统字体：Windows、安卓、苹果上看到的是同一个样子，声调符号都清楚。中文不用它（见 styles/globals.css）。

  python3 scripts/build_ui_font.py <Lexend[wght].ttf> [输出静态字重的目录，给 App 用]

原字体：https://github.com/google/fonts/tree/main/ofl/lexend 。需要 fonttools 和 brotli。
输出 public/fonts/wordsans-<指纹>.woff2（可变字重 400 到 700）、styles/ui-font.css 和 src/lib/uiFont.ts（预先加载用的地址），都提交进仓库。
"""
import copy
import hashlib
import io
import pathlib
import sys

from fontTools import subset
from fontTools.otlLib.builder import buildStatTable
from fontTools.ttLib import TTFont
from fontTools.ttLib.tables._g_l_y_f import Glyph, GlyphComponent
from fontTools.ttLib.tables.TupleVariation import TupleVariation
from fontTools.varLib import instancer

ROOT = pathlib.Path(__file__).resolve().parent.parent
FAMILY = 'WordSans'
CARON, CARON_BASE, CARON_SCALE = 'uni030C', 607, 1.2
LETTERS = ([*range(0x20, 0x7F), *range(0xA0, 0x100)]
           + [ord(c) for c in 'āēīōūǖĀĒĪŌŪǕǎěǐǒǔǚǍĚǏǑǓǙǘǜǗǛńňǹŃŇǸ']
           + [0x300, 0x301, 0x304, 0x308, 0x30C, 0x2010, 0x2013, 0x2014, 0x2018, 0x2019, 0x201C, 0x201D, 0x2022, 0x2026, 0x20AC, 0x2122, 0x2212])
# 新字：底字（可以是已有的拼合字）、符号、符号上移多少
STACKED = {
    'ǖ': ('ü', 'uni0304', 186), 'ǘ': ('ü', 'acutecomb', 216), 'ǚ': ('ü', CARON, 214), 'ǜ': ('ü', 'gravecomb', 216),
    'Ǖ': ('Ü', 'uni0304.case', 165), 'Ǘ': ('Ü', 'acutecomb.case', 180), 'Ǚ': ('Ü', 'uni030C.case', 180), 'Ǜ': ('Ü', 'gravecomb.case', 180),
}
LIKE = {'ǹ': ('ń', 'acutecomb', 'gravecomb'), 'Ǹ': ('Ń', 'acutecomb.case', 'gravecomb.case')}


def component(name, x, y):
    c = GlyphComponent()
    c.glyphName, c.x, c.y, c.flags = name, x, y, 0x4
    return c


def taller_caron(font):
    """三声符号：底边不动，往上拉高；各字重一起"""
    glyph, vary = font['glyf'][CARON], font['gvar'].variations.get(CARON, [])
    coords = glyph.coordinates
    for i, (x, y) in enumerate(coords):
        coords[i] = (x, round(CARON_BASE + (y - CARON_BASE) * CARON_SCALE))
    for tuple_ in vary:
        tuple_.coordinates = [None if d is None else (d[0], round(d[1] * CARON_SCALE)) for d in tuple_.coordinates]
    glyph.recalcBounds(font['glyf'])


def add_glyph(font, char, name, components, width_from, variations):
    glyph = Glyph()
    glyph.numberOfContours, glyph.components = -1, components
    font.setGlyphOrder([*font.getGlyphOrder(), name])
    font['glyf'][name] = glyph
    font['hmtx'][name] = font['hmtx'][width_from]
    font['gvar'].variations[name] = variations
    for table in font['cmap'].tables:
        if table.isUnicode():
            table.cmap[ord(char)] = name
    glyph.recalcBounds(font['glyf'])


def add_pinyin(font):
    cmap = font.getBestCmap()
    for char, (base, mark, lift) in STACKED.items():
        base_name = cmap[ord(base)]
        parts = [component(c.glyphName, c.x, c.y) for c in font['glyf'][base_name].components]
        dots = parts[-1]
        # 声调符号和两点的字形宽度一样是 0，用两点的横坐标就对齐了；字重变化时跟着两点一起挪
        variations = [TupleVariation(t.axes, [*t.coordinates[:len(parts)], t.coordinates[len(parts) - 1], *t.coordinates[len(parts):]])
                      for t in font['gvar'].variations.get(base_name, [])]
        add_glyph(font, char, f'uni{ord(char):04X}', [*parts, component(mark, dots.x, lift)], base_name, variations)
    for char, (model, old, new) in LIKE.items():
        name = cmap[ord(model)]
        parts = [component(new if c.glyphName == old else c.glyphName, c.x, c.y) for c in font['glyf'][name].components]
        add_glyph(font, char, f'uni{ord(char):04X}', parts, name, copy.deepcopy(font['gvar'].variations.get(name, [])))


def rename(font, style='Regular'):
    for record in list(font['name'].names):
        if record.nameID in (3, 7, 16, 17, 21, 22, 25):
            font['name'].removeNames(nameID=record.nameID)
    for name_id, text in ((1, FAMILY if style == 'Regular' else f'{FAMILY} {style}'), (2, 'Regular'), (3, f'{FAMILY}-{style}'), (4, f'{FAMILY} {style}'), (6, f'{FAMILY}-{style}')):
        font['name'].setName(text, name_id, 3, 1, 0x409)


def cut(font):
    # 收窄字重范围后，不随字重变的字没有变化数据，裁字时会找不到
    if 'gvar' in font:
        for name in font.getGlyphOrder():
            if name not in font['gvar'].variations:
                font['gvar'].variations[name] = []
    options = subset.Options(layout_features=['kern', 'mark', 'mkmk', 'ccmp', 'locl', 'tnum', 'calt'], hinting=False, notdef_outline=True, name_IDs=['*'])
    subsetter = subset.Subsetter(options)
    subsetter.populate(unicodes=LETTERS)
    subsetter.subset(font)
    return font


def main():
    source = pathlib.Path(sys.argv[1])
    font = TTFont(source)
    taller_caron(font)
    add_pinyin(font)
    # 宽度变化表里没有新加的字；去掉后浏览器改从 gvar 里读，结果一样。STAT 等裁好、改完名再重建
    for tag in ('HVAR', 'STAT'):
        if tag in font:
            del font[tag]
    missing = [chr(c) for c in LETTERS if c not in font.getBestCmap()]
    print('缺的字：', ''.join(missing) or '没有')
    buffer = io.BytesIO()
    font.save(buffer)

    web = cut(instancer.instantiateVariableFont(TTFont(io.BytesIO(buffer.getvalue())), {'wght': (400, 700)}))
    rename(web)
    # 不能省：没有 STAT 表时苹果的系统（iPhone 的 Safari）认不出字重轴，所有字重都显示成常规体；电脑的 Chrome 不受影响，看不出来
    buildStatTable(web, [{'tag': 'wght', 'name': 'Weight', 'values': [
        {'value': value, 'name': name, 'flags': 2 if value == 400 else 0}
        for value, name in ((400, 'Regular'), (500, 'Medium'), (600, 'SemiBold'), (700, 'Bold'))]}])
    web.flavor = 'woff2'
    data = io.BytesIO()
    web.save(data)
    out = ROOT / 'public' / 'fonts'
    for old in out.glob('wordsans-*.woff2'):
        old.unlink()
    file = out / f'wordsans-{hashlib.sha256(data.getvalue()).hexdigest()[:10]}.woff2'
    file.write_bytes(data.getvalue())
    (ROOT / 'styles' / 'ui-font.css').write_text(
        '/* 由 scripts/build_ui_font.py 生成，不要手改。Lexend 的子集，补了拼音字母，授权见 public/fonts/OFL-WordSans.txt */\n'
        f'@font-face{{font-family:{FAMILY};font-weight:400 700;font-display:swap;src:url(/fonts/{file.name}) format("woff2")}}\n', encoding='utf-8')
    (ROOT / 'src' / 'lib' / 'uiFont.ts').write_text(
        '// 由 scripts/build_ui_font.py 生成，不要手改\n'
        f"export const UI_FONT_URL = '/fonts/{file.name}';\n", encoding='utf-8')
    print(file.name, len(data.getvalue()) // 1024, 'KB')

    if len(sys.argv) > 2:
        folder = pathlib.Path(sys.argv[2])
        folder.mkdir(parents=True, exist_ok=True)
        for weight, style in ((400, 'Regular'), (500, 'Medium'), (600, 'SemiBold'), (700, 'Bold')):
            static = cut(instancer.instantiateVariableFont(TTFont(io.BytesIO(buffer.getvalue())), {'wght': weight}))
            rename(static, style)
            static.save(folder / f'{FAMILY}-{style}.ttf')
        print('静态字重写到', folder)


if __name__ == '__main__':
    main()
