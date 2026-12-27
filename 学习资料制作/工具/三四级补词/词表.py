"""三、四级按新大纲（HSK 3.0）还缺的词：新大纲三级、四级的词减去词库里已有的。用 学习资料制作/.venv/bin/python 运行。
产出 2_加工结果/三四级补词/词表.csv（要写的词）、等级.json（新大纲每个词最低在哪一级，查生词用）、同形.csv（同一个写法另有读音或意思、
在更低的级已经有一行的，不自动补，留给人看）"""
import collections, csv, json, re, sqlite3, sys
from pathlib import Path
CODE = Path(__file__).resolve().parent; W = CODE.parents[1]; OUT = W / '2_加工结果/三四级补词'
TABLE = W / '2_加工结果/一二级/新大纲词表-第三方整理.csv'
# 写法和一、二级的词一样、读音或意思不同，三、四级要另教的（同形.csv 里词库还没有的）。其余的并进已有的词条：得 dé、干 gān、为 wéi、种 zhòng、重 chóng、空 kòng（见 并入.py）；站（立）一、二级的词条里已经有
TWINS = {'会': (3, 'huì', '名'), '地': (3, 'dì', '名'), '两': (4, 'liǎng', '量'), '着': (4, 'zháo', '动'), '啊': (4, 'ā', '叹')}
han = lambda s: ''.join(re.findall(r'[\u4e00-\u9fff]', s))


def forms(entry):
    """大纲的写法：「出（来）」「｜」分开的几种都算"""
    s = re.sub(r'\d+$', '', entry.strip()); out = {s}
    if re.search(r'[｜|/]', s): out |= set(re.split(r'[｜|/]', s))
    m = re.search(r'[（(]([^）)]*)[）)]', s)
    if m: out |= {s.replace(m[0], ''), s.replace(m[0], m[1])}
    return {han(x) for x in out if han(x)}


def main(db):
    rows = [r for r in csv.DictReader(open(TABLE, encoding='utf-8-sig')) if r['level'][0].isdigit()]
    entries = collections.defaultdict(list); level = {}
    for r in rows:
        w = re.sub(r'\d+$', '', r['hanzi'].strip()); lv = int(r['level'][0])
        entries[w].append((lv, r['pinyin'], r['part_of_speech']))
        for f in forms(w): level[f] = min(lv, level.get(f, 9))
    con = sqlite3.connect(f'file:{db}?mode=ro', uri=True)
    have = {w for (w,) in con.execute("SELECT (SELECT group_concat(c.character,'') FROM (SELECT character FROM character WHERE word_id=w.id ORDER BY id) c) FROM word w") if w}
    OUT.mkdir(parents=True, exist_ok=True)
    todo, twin = [], []
    for w, es in entries.items():
        lv = min(e[0] for e in es)
        here = [e for e in es if e[0] in (3, 4)]
        if lv in (3, 4) and not forms(w) & have:
            todo.append(dict(level=lv, word=w, pinyin=' / '.join(dict.fromkeys(e[1] for e in here if e[0] == lv)), pos=' / '.join(dict.fromkeys(e[2] for e in here if e[0] == lv)), later=' / '.join(f'{e[0]}级 {e[1]} {e[2]}' for e in es if e[0] > lv)))
        elif len(es) > 1 and here and (lv < 3 or len({e[1] for e in here}) > 1 or len(here) > 1):
            twin.append(dict(word=w, entries='；'.join(f'{a}级 {b} {c}' for a, b, c in es)))
    todo += [dict(level=lv, word=w, pinyin=p, pos=pos, later='') for w, (lv, p, pos) in TWINS.items()]
    todo.sort(key=lambda r: (r['level'], r['word']))
    for name, data in (('词表.csv', todo), ('同形.csv', twin)):
        with open(OUT / name, 'w', newline='', encoding='utf-8') as f:
            out = csv.DictWriter(f, data[0]); out.writeheader(); out.writerows(data)
    (OUT / '等级.json').write_text(json.dumps(level, ensure_ascii=False))
    print(collections.Counter(r['level'] for r in todo), 'twins', len(twin)); print([r['word'] + ' ' + r['entries'] for r in twin][:40])


main(sys.argv[1])
