"""把审稿以后改过的词排成好读的清单，分成两份给终审的人。python3 终审清单.py → 审稿/终审清单-1.md、-2.md
收：四级 09 到 19 批改过的词、各份「换句」换过例句的词，和 EXTRA 里总审后来自己改的。其余批次改过的词已经复核过"""
import glob
import json
from pathlib import Path

H = Path(__file__).resolve().parents[2] / '2_加工结果/三四级补词'
EXTRA = {'三级08': ['养', '好多', '东方', '常用'], '四级02': ['推出', '并', '卫生'], '四级05': ['父母', '仍'], '四级08': ['办事']}
changed = json.loads((H / '审稿/改过的词.json').read_text())
pick = {f'四级{i:02d}': set(changed.get(f'四级{i:02d}', [])) for i in range(9, 20)}
for f in glob.glob(str(H / '审稿/换句*-审稿.json')):
    for x in json.loads(Path(f).read_text()):
        pick.setdefault(x['batch'], set()).add(x['w'])
for b, ws in EXTRA.items():
    pick.setdefault(b, set()).update(ws)

rows = []
for b in sorted(pick):
    for w in json.loads((H / f'批次/{b}/素材.json').read_text())['words']:
        if w['hanzi'] not in pick[b]:
            continue
        lines = [f"### {b} {w['hanzi']} {w['pinyin']}　{w['definition']}　（短释义：{w['gloss']}）"]
        lines.append('- 字：' + '；'.join(f"{c['character']} {c['pinyin']} {c['definition']}" for c in w['characters']))
        lines.append('- 搭配：' + '；'.join(f"{c['collocation']} = {c['translation']}" for c in w['collocations']))
        for e, c in zip(w['examples'], w['complexity']):
            lines += [f"- 例句（{c}）：{e['sentence']}", f"  - {e['pinyin']}", f"  - {e['translation']}"]
        lines.append('- 题：' + '　'.join(f"{q['stem']}〔{'/'.join(q['options'])}〕→{q['correct_answer']}" for q in w['exercises']))
        rows.append('\n'.join(lines))
half = (len(rows) + 1) // 2
for i, part in enumerate((rows[:half], rows[half:]), 1):
    (H / f'审稿/终审清单-{i}.md').write_text('\n\n'.join(part) + '\n')
    print(i, len(part), 'words')
