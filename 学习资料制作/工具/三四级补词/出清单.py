"""把定稿的内容排成作者好翻的清单，写到 .review/三级补词-202个.md、四级补词-471个.md；
另出 单字释义/待统一.json：同一个字、同一个读音在新词里有几种说法的，和词库里已有的说法放在一起，给统一字义的人。
.venv/bin/python 出清单.py <词库副本.db>"""
import collections
import json
import sqlite3
import sys
from pathlib import Path

W = Path(__file__).resolve().parents[2]
H = W / '2_加工结果/三四级补词'
cell = lambda x: x.replace('|', '／').replace('\n', ' ')
batches = [(p.parent.name, json.loads(p.read_text())['words']) for p in sorted((H / '批次').glob('*/素材.json'))]

for level, name, limit in ((3, '三级', 0.67), (4, '四级', 0.84)):
    mine = [(b, ws) for b, ws in batches if b.startswith(name)]
    n = sum(len(ws) for _, ws in mine)
    out = [f'# {name}补的 {n} 个词', '', '已经写稿、盲做、审稿、盲选例句、复核、终审。还没录音、没上线。', '',
           f'- **复杂度**：按论文附录 L、M 的公式（每个词按 BCC 词频算难度，再相加），上限 {limit}。',
           '- **没选上的**：教材句和自编句一起比，写了为什么不用；没有的，是教材里找不到合适的句子。', '']
    for b, ws in mine:
        out += [f'## {b}', '', '| 词 | 意思 | 搭配 | 例句 | 没选上的句子和理由 |', '|---|---|---|---|---|']
        for w in ws:
            ex = [f"{e['sentence']}<br>{e['translation']}<br>（{'自编' if 'Claude' in e['book'] else e['book']}，{c}）" for e, c in zip(w['examples'], w['complexity'])]
            alt = [f"{a['sentence']}（{a['book'] or '自编'}，{a['complexity']}）<br>{a['why']}" for a in w['compared']]
            cols = [f"**{w['hanzi']}**<br>{w['pinyin']}", '<br>'.join(f"{s['pos']} {s['definition']}" for s in w['senses']),
                    '<br>'.join(f"{c['collocation'].replace(' ', '')} {c['translation']}" for c in w['collocations']), '<br>'.join(ex), '<br>'.join(alt)]
            out.append('| ' + ' | '.join(map(cell, cols)) + ' |')
        out.append('')
    path = W.parent / f'.review/{name}补词-{n}个.md'
    path.write_text('\n'.join(out))
    print(path.name, n)

new = collections.defaultdict(lambda: collections.defaultdict(list))
for b, ws in batches:
    for w in ws:
        for c in w['characters']:
            new[f"{c['character']} {c['pinyin']}"][c['definition']].append(f"{b} {w['hanzi']}")
con = sqlite3.connect(f'file:{sys.argv[1]}?mode=ro', uri=True)
spelled = dict(con.execute("SELECT w.id,(SELECT group_concat(c.character,'') FROM (SELECT character FROM character WHERE word_id=w.id ORDER BY id) c) FROM word w"))
old = collections.defaultdict(lambda: collections.defaultdict(list))
for wid, ch, py, d in con.execute('SELECT word_id,character,pinyin,definition FROM character'):
    old[f'{ch} {py}'][d].append(spelled[wid])
todo = {k: dict(new={d: x for d, x in v.items()}, old={d: x[:5] for d, x in list(old[k].items())[:6]}) for k, v in new.items() if len(v) > 1}
(H / '单字释义').mkdir(exist_ok=True)
(H / '单字释义/待统一.json').write_text(json.dumps(todo, ensure_ascii=False, indent=1))
print('characters with several wordings', len(todo))
