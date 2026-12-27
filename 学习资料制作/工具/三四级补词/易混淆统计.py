"""新大纲三、四级词的易混淆词：论文 5.3.1、附录 G 的算法（同 step2_confusables.py、一二级/易混淆统计.py），级别按新大纲。学习资料制作/.venv/bin/python 运行。
入选：目标词写错 ≥ 10 次、写成某个词的占比 > 20%，那个词的级别不比目标词高，而且还没有这一对。
同形词（会、地、得……）不算：语料不分义项，统计到的多是一、二级那个意思的。产出 易混淆词.csv"""
import collections, csv, json, re, sys
from pathlib import Path
CODE = Path(__file__).resolve().parent; W = CODE.parents[1]; HERE = W / '2_加工结果/三四级补词'
sys.path[:0] = [str(CODE)]; import 旧句
RAW = W / '1_源数据/HSK动态作文语料库/下载的语料'
read = lambda p: json.loads(Path(p).read_text(encoding='utf-8'))
level = read(HERE / '并入报告.json')['level']; new = {r['word'] for r in csv.DictReader(open(HERE / '词表.csv', encoding='utf-8'))}
low = {w['hanzi']: w['hsk_level'] for w in read(W.parent / 'data/learning_materials/hsk12/素材.json')['words']}
have = {frozenset((p['word1'], p['word2'])) for l in (3, 4) for f in (HERE / f'成品/hsk{l}').glob('*.json') for p in read(f)['confusable_pairs']}
missing, rows = [], []
for w, lv in level.items():
    f = RAW / f'{w}.csv'
    if not f.exists():
        if not (RAW / f'{w}.无数据').exists(): missing.append(w)
        continue
    if w in 旧句.TWIN_LEVEL: continue
    data = list(csv.DictReader(open(f, encoding='utf-8-sig')))
    pat = re.compile(re.escape(w) + r'\{CC\d*([一-龥]+)\[?[A-Z]*\]?\}')
    hits = [(m.group(1), r['检索原句']) for r in data if (m := pat.search(r['检索原句']))]
    c = collections.Counter(a for a, _ in hits if a != w); n = sum(c.values())
    for other, k in c.most_common(5):
        ol = level.get(other) or low.get(other)
        if n >= 10 and k / n > .2: rows.append((w, lv, 'new' if w in new else 'old', len(data), n, other, k, round(k / n, 2), ol or '', 'have' if frozenset((w, other)) in have else 'yes' if ol and ol <= lv else 'higher' if ol else '', ' ‖ '.join(s[:90] for a, s in hits if a == other)[:900]))
rows.sort(key=lambda r: (r[9] != 'yes', r[1], -r[7]))
with open(HERE / '易混淆词.csv', 'w', newline='', encoding='utf-8-sig') as fh:
    out = csv.writer(fh); out.writerow('目标词 级别 新旧 句数 写错次数 写成 次数 占比 写成的词级别 入选 例'.split()); out.writerows(rows)
print('no corpus file yet', len(missing), collections.Counter(r[9] for r in rows))
for r in rows:
    if r[9] in ('yes', 'higher'): print(f'{r[9]} {r[0]}({r[1]},{r[2]}) -> {r[5]}({r[8]}) {r[6]}/{r[4]} {r[7]:.0%}', '|', ' ‖ '.join(r[10].split(' ‖ ')[:2])[:170])
