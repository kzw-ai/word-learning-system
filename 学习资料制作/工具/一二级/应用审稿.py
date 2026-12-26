"""把 审稿/第NN批-审稿.json 套进初稿。python3 应用审稿.py 第NN批 …   先试（不写），加 --write 才写。
不采纳的在 审稿/不采纳.json（{"第NN批": [["词","field"], …]}）；also 是文字、套不了的列出来，由人写进 审稿/手工改动.json
（{"第NN批": {"词": {"order": …, "ex[1]": …}}}，最后套用）。原稿存一份到 审稿/改前/。"""
import json, re, sys
from pathlib import Path
CODE = Path(__file__).resolve().parent; HERE = CODE.parents[1] / '2_加工结果/一二级'
read = lambda p, d: json.loads(p.read_text()) if p.exists() else d
SKIP, HAND = read(HERE / '审稿/不采纳.json', {}), read(HERE / '审稿/手工改动.json', {})
write = '--write' in sys.argv


def put(d, field, new):
    field = field.replace(' ', '')
    m = re.fullmatch(r'(def|py|ch|col|ex|qdef|qcol|fill|part|order|note)((?:\[\d+\])*)', field)
    if not m: return False
    path = [int(x) for x in re.findall(r'\d+', m[2])]
    if not path:
        d[m[1]] = new; return True
    t = d[m[1]]
    for i in path[:-1]: t = t[i]
    if path[-1] == len(t): t.append(new)
    else: t[path[-1]] = new
    return True


for name in [a for a in sys.argv[1:] if a != '--write']:
    f = HERE / f'批次/{name}/初稿.json'
    draft = json.loads(f.read_text()); words = {d['w']: d for d in draft['words']}
    before = json.dumps(draft, ensure_ascii=False)
    for x in read(HERE / f'审稿/{name}-审稿.json', []):
        if [x['w'], x['field']] in SKIP.get(name, []): continue
        d = words[x['w']]
        if isinstance(x['new'], dict):
            for k, v in x['new'].items(): assert put(d, k, v), (name, x['w'], k)
        elif not put(d, x['field'], x['new']): print('BY HAND', name, x['w'], x['field'], x['new'])
        also = x['also']
        if isinstance(also, dict):
            for k, v in also.items():
                if isinstance(v, str) and not k.startswith(('def', 'note', 'py')) or not put(d, k, v): print('BY HAND', name, x['w'], k, v)
        elif also: print('ALSO', name, x['w'], x['field'], also)
    for w, fields in HAND.get(name, {}).items():
        for k, v in fields.items(): assert put(words[w], k, v), (w, k)
    n = sum(a != b for a, b in zip(json.loads(before)['words'], draft['words']))
    print(name, n, 'words changed')
    if write:
        (HERE / '审稿/改前').mkdir(exist_ok=True)
        keep = HERE / f'审稿/改前/{name}-初稿.json'
        if not keep.exists(): keep.write_text(f.read_text())
        f.write_text('{"words": [\n' + ',\n'.join(' ' + json.dumps(d, ensure_ascii=False) for d in draft['words']) + '\n]}\n')
