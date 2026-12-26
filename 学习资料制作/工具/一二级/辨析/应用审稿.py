"""python3 辨析/应用审稿.py 第4份 [--write]   把 辨析/第N份-审稿.json 套进初稿；不采纳的写在 辨析/不采纳.json {"第4份": [["词/字","gloss2"]]}"""
import json, re, sys
from pathlib import Path
CODE = Path(__file__).resolve().parent; HERE = CODE.parents[2] / '2_加工结果/一二级/辨析'
skip = json.loads((HERE / '不采纳.json').read_text()) if (HERE / '不采纳.json').exists() else {}
for name in [a for a in sys.argv[1:] if a != '--write']:
    f = HERE / f'{name}-初稿.json'; draft = json.loads(f.read_text()); pairs = {p['word1'] + '/' + p['word2']: p for p in draft['pairs']}; n = 0
    for x in json.loads((HERE / f'{name}-审稿.json').read_text()):
        if [x['pair'], x['field']] in skip.get(name, []): continue
        m = re.fullmatch(r'(\w+)(?:\[(\d+)\])?(?:\[(\d+)\])?', x['field'])
        if not m or x['pair'].replace(' ', '') not in pairs: print('BY HAND', name, x); continue
        p = pairs[x['pair'].replace(' ', '')]
        if m[2] is None: p[m[1]] = x['new']
        else:
            t = p[m[1]]; i = int(m[2])
            if m[3] is not None: t = t[i]; i = int(m[3])
            if i == len(t): t.append(x['new'])
            else: t[i] = x['new']
        n += 1
    print(name, n, 'applied')
    if '--write' in sys.argv:
        keep = HERE / f'改前-{name}-初稿.json'
        if not keep.exists(): keep.write_text(f.read_text())
        f.write_text(json.dumps(draft, ensure_ascii=False, indent=1))
