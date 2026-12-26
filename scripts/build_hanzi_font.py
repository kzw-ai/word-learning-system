"""生成网页用的楷体（霞鹜文楷 GB 的子集，按 OFL 保留名条款改名 WordKai，和 App 同一份）。

只收学习内容里会用大字显示的字：词库里每个词的字（辨析的词也在里面）、填字题的答案、字页讲的部件
（data/character_parts.json）；别的字退回系统楷体。
按词的顺序每 90 个字切一片（一个词的字一般在同一片），浏览器只下载这一页用到的几片，每片三四十 KB。
词库加了新词以后重跑一遍，词库要用内容和线上一致的那份（本机的 words_extended.db 可能是旧的，词和线上不一样）：

  python3 scripts/build_hanzi_font.py <WordKai-Regular.ttf> [词库 words_extended.db] [--add]

--add：现有的几片不动，只把缺的字另切一片加上。平时加词用它，老用户缓存着的那几片不用重新下载；零碎片多了再全部重切。

字体在 App 仓库分支 feat/react-native 的 mobile/assets/fonts/WordKai-Regular.ttf。需要 fonttools 和 brotli。
输出 public/fonts/wordkai-<指纹>.woff2 和 styles/hanzi-font.css（都提交进仓库；文件名带指纹，可以长期缓存）。
"""
import hashlib
import io
import json
import pathlib
import re
import sqlite3
import sys

from fontTools import subset
from fontTools.ttLib import TTFont

ROOT = pathlib.Path(__file__).resolve().parent.parent
PER_SLICE = 90


def learning_text(db):
    con = sqlite3.connect(f'file:{db}?mode=ro', uri=True)
    chars = {}
    for word_id, char in con.execute('select word_id, character from character order by word_id, id'):
        chars.setdefault(word_id, []).append(char)
    parts = [''.join(c) for _, c in sorted(chars.items())]
    parts += [a for (a,) in con.execute("select correct_answer from exercise_item where question_type = 'fill_word'")]
    con.close()
    notes = json.loads((ROOT / 'data' / 'character_parts.json').read_text(encoding='utf-8'))['characters']
    parts += [p['part'] for note in notes.values() for p in note['parts']]
    return ''.join(parts)


def main():
    add = '--add' in sys.argv
    args = [a for a in sys.argv[1:] if a != '--add']
    font_path = pathlib.Path(args[0])
    db = args[1] if len(args) > 1 else ROOT / 'words_extended.db'
    css_path = ROOT / 'styles' / 'hanzi-font.css'
    have = set(TTFont(font_path).getBestCmap())
    wanted = list(dict.fromkeys(c for c in learning_text(db) if re.match(r'[\u2e80-\u2fdf\u3400-\u9fff]', c)))
    missing = [c for c in wanted if ord(c) not in have]
    wanted = [c for c in wanted if ord(c) in have]
    out = ROOT / 'public' / 'fonts'
    out.mkdir(parents=True, exist_ok=True)
    if add:
        css = css_path.read_text(encoding='utf-8').splitlines()
        cut_already = {int(code, 16) for code in re.findall(r'U\+([0-9a-f]+)', '\n'.join(css))}
        wanted = [c for c in wanted if ord(c) not in cut_already]
    else:
        for old in out.glob('wordkai-*.woff2'):
            old.unlink()
        css = ['/* 由 scripts/build_hanzi_font.py 生成，不要手改。霞鹜文楷 GB 的子集，授权见 public/fonts/OFL.txt */']
    total = 0
    for i in range(0, len(wanted), PER_SLICE):
        codes = sorted(ord(c) for c in wanted[i:i + PER_SLICE])
        options = subset.Options(flavor='woff2', layout_features=[], hinting=False, desubroutinize=True, notdef_outline=True)
        font = subset.load_font(str(font_path), options)
        cut = subset.Subsetter(options)
        cut.populate(unicodes=codes)
        cut.subset(font)
        font.flavor = 'woff2'
        buf = io.BytesIO()
        font.save(buf)
        data = buf.getvalue()
        name = f'wordkai-{hashlib.sha256(data).hexdigest()[:10]}.woff2'
        (out / name).write_bytes(data)
        total += len(data)
        ranges = ','.join(f'U+{c:x}' for c in codes)
        css.append(f'@font-face{{font-family:WordKai;font-weight:400;font-display:swap;src:url(/fonts/{name}) format("woff2");unicode-range:{ranges}}}')
    css_path.write_text('\n'.join(css) + '\n', encoding='utf-8')
    print(f'{len(wanted)} chars cut, {len(css) - 1} files in all, {total // 1024} KB written; missing in font: {"".join(missing) or "none"}')


if __name__ == '__main__':
    main()
