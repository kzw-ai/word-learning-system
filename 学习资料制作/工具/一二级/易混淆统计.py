"""一、二级词的易混淆词：论文 5.3.1、附录 G 的算法（同 step2_confusables.py），换成新大纲的级别。
入选：目标词写错 ≥ 10 次、写成某个词的占比 > 20%，而且那个词也在一、二级里。产出 易混淆词.csv"""
import collections, csv, re, sys
from pathlib import Path
CODE = Path(__file__).resolve().parent; HERE = CODE.parents[1] / '2_加工结果/一二级'; ROOT = HERE.parents[2]
RAW = ROOT / '学习资料制作/1_源数据/HSK动态作文语料库/下载的语料'
order = list(csv.DictReader(open(HERE / '词序.csv', encoding='utf-8-sig')))
level = {r['词']: int(r['级别']) for r in order}; pos = {r['词']: int(r['序']) for r in order}
missing, rows = [], []
for w in level:
    f = RAW / f'{w}.csv'
    if not f.exists(): missing.append(w); continue
    data = list(csv.DictReader(open(f, encoding='utf-8-sig')))
    pat = re.compile(re.escape(w) + r'\{CC\d*([一-龥]+)\[?[A-Z]*\]?\}')
    hits = [(m.group(1), r['检索原句']) for r in data if (m := pat.search(r['检索原句']))]
    c = collections.Counter(a for a, _ in hits if a != w); n = sum(c.values())
    for other, k in c.most_common(5):
        if n >= 10 and k / n > .2: rows.append((w, len(data), n, other, k, round(k / n, 2), level.get(other, ''), next(s for a, s in hits if a == other)[:80]))
rows.sort(key=lambda r: (r[6] == '', -r[5]))
with open(HERE / '易混淆词.csv', 'w', newline='', encoding='utf-8-sig') as fh:
    out = csv.writer(fh); out.writerow(['目标词', '句数', '写错次数', '写成', '次数', '占比', '写成的词级别', '例']); out.writerows(rows)
ok = [r for r in rows if r[6] != '']
print('no file yet', len(missing), '、'.join(missing[:60])); print('candidates inside L1-2:', len(ok))
for r in ok: print(f'{r[0]}→{r[3]} {r[4]}/{r[2]} {r[5]:.0%}', r[7])
