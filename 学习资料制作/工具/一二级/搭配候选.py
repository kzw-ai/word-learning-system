"""一、二级词的搭配候选：中文搭配助手的分级阅读库在前、维基库在后，两个词组成、另一个词也是一二级的；
按频次和互信息综合排：初学者先要常见的，只看互信息会把少见的组合排到前面。产出 搭配候选.json"""
import csv, json, re, sys, math, collections
from pathlib import Path
CODE = Path(__file__).resolve().parent; HERE = CODE.parents[1] / '2_加工结果/一二级'; sys.path.insert(0, str(CODE.parent)); import common
han = lambda s: ''.join(re.findall(r'[\u4e00-\u9fff]', s))
level = {}
for r in csv.DictReader(open(HERE / '新大纲词表-第三方整理.csv', encoding='utf-8-sig')):
    if r['level'][0] in '12': level.setdefault(han(r['hanzi']), int(r['level'][0]))
level.pop('', None)
out = collections.defaultdict(list)
for src, rows in zip(('分级阅读库', '维基库'), common.load_collocation_rows()):
    for r in rows:
        toks = str(r[1]).split()
        if len(toks) != 2 or any(t not in level for t in toks): continue
        try: row = dict(text=' '.join(toks), type=common.CCA_TYPES.get(str(r[2]), str(r[2])), freq=int(float(r[4])), mi=round(float(r[6]), 2), source=src)
        except (TypeError, ValueError): continue
        for w in set(toks): out[w].append(row)
if __name__ == '__main__':
    for w, v in out.items(): v.sort(key=lambda c: (c['source'] != '分级阅读库', -(math.log(1 + c['freq']) * max(c['mi'], .1))))
    json.dump(out, open(HERE / '搭配候选.json', 'w'), ensure_ascii=False, indent=0)
    e2 = [len({c['text'] for c in out.get(w, []) if c['source'] == '分级阅读库'}) for w in level]; print('graded only >=2', sum(x >= 2 for x in e2), 'words with any', sum(x > 0 for x in e2))
    n = [len({c['text'] for c in out.get(w, [])}) for w in level]
    print('words', len(level), 'none', sum(x == 0 for x in n), '1', sum(x == 1 for x in n), '>=2', sum(x >= 2 for x in n), 'median', sorted(n)[len(n) // 2])
    print('none:', '、'.join(w for w in level if not out.get(w)))
    for w in '水 喝 请 穿 打 八 学生 明天 工作'.split():
        e = [c for c in out[w] if c['source'] == '分级阅读库']
        print(w, len(out[w]), 'mixed:', [(c['text'], c['freq'], c['mi']) for c in e[:8]]); print('    by MI only:', [c['text'] for c in sorted(e, key=lambda c: -c['mi'])[:6]])
