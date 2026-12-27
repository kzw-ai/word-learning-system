"""例句「哪个好用哪个」：自编句和教材句混在一起，不标出处，由没参与写的人选。写的人自己挑容易偏向自己写的。
盲选.py 出 <批…>    盲选/<批>-题.md、<批>-底.json：每个意思一题，写稿人选上的、没选上的，再加备料里复杂度最低的几句教材句
盲选.py 判 <批…>    对 盲选/<批>-选.json：{"1": {"best": "B", "also": ["D"], "why": "……"}}    also 是一样好的；一句都不行时 best 写 "-"
判的时候：选的和写稿人一样（或者一样好、而写稿人那句复杂度不更高）算一致，其余列出来，由总审换"""
import json
import random
import re
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parents[2] / '2_加工结果/三四级补词'
BOX = HERE / '盲选'
BOX.mkdir(exist_ok=True)
sys.path.insert(0, str(Path(__file__).resolve().parent))
read = lambda p: json.loads(p.read_text())


def make(name):
    import 难度
    R = random.Random(name + '选')
    src = {x['word']: x for x in read(HERE / f'批次/{name}/备料.json')['words']}
    md, key, n = [], {}, 0
    for w in read(HERE / f'批次/{name}/素材.json')['words']:
        textbook = []
        for line in src[w['hanzi']]['textbook'][:6]:
            m = re.match(r'[\d.]+｜(.*?)（((?:新?HSK|发展|博雅|成功).+)）$', line.split('｜超级别')[0])  # 书名里也有括号：HSK标准教程4（上）
            if m:
                textbook.append((m[1], m[2]))
        for i, sense in enumerate(w['senses']):
            mine = sense['example']
            pool = {mine['sentence']: mine['book']}
            for a in w['compared']:
                pool.setdefault(a['sentence'], a['book'] or 'Claude 编写')
            for s, b in textbook:
                if len(pool) < 6:
                    pool.setdefault(s, b)
            if len({'Claude' in b for b in pool.values()}) < 2:
                continue  # 只有一边的不用比
            n += 1
            items = list(pool.items())
            R.shuffle(items)
            key[n] = dict(word=w['hanzi'], sense=i, chosen=mine['sentence'],
                          items={'ABCDEF'[k]: dict(s=s, book=b, cx=难度.measure(s, (w['hanzi'],))[0]) for k, (s, b) in enumerate(items[:6])})
            md.append(f"{n}. **{w['hanzi']}** {w['pinyin']}　{sense['pos']} {sense['definition']}")
            md += [f"   - {k}　{v['s']}　[{v['cx']}]" for k, v in key[n]['items'].items()] + ['']
    (BOX / f'{name}-题.md').write_text('\n'.join(md))
    (BOX / f'{name}-底.json').write_text(json.dumps(key, ensure_ascii=False, indent=0))
    print(name, n, 'questions')


def judge(name):
    key, mine = (read(BOX / f'{name}-{x}.json') for x in ('底', '选'))
    same = other = 0
    best = {'textbook': 0, 'own': 0, 'none': 0}
    for n, q in key.items():
        a, items = mine[n], q['items']
        good = [items[k] for k in (a['best'], *a.get('also', [])) if k in items]
        pick = items.get(a['best'])
        best['none' if not pick else 'own' if 'Claude' in pick['book'] else 'textbook'] += 1
        ours = next(v for v in items.values() if v['s'] == q['chosen'])
        if ours in good and ours['cx'] <= min(g['cx'] for g in good) + .05:
            same += 1
            continue
        other += 1
        print(name, n, q['word'], q['sense'], '| writer', ours['cx'], ours['book'], ours['s'], '| judge', pick and (pick['cx'], pick['book'], pick['s']),
              '| also', [(g['cx'], g['book'], g['s']) for g in good[1:]], '|', a.get('why', ''))
    print(name, 'same', same, 'different', other, 'best sentence comes from', best)


for name in sys.argv[2:]:
    {'出': make, '判': judge}[sys.argv[1]](name)
