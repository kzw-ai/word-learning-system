"""把 审稿/<批>-审稿.json 套进初稿。应用审稿.py <批…>   先试（不写），加 --write 才写；审稿已经套过、只套复核意见的加 --recheck。
不采纳的登记在 审稿/不采纳.json：{"三级01": [["词", "field", "为什么不改"], …]}；
总审自己定的改动写在 审稿/总审改动.json：{"三级01": {"词": {"ex[0]": …, "fill": …}}}，最后套用。原稿存一份到 审稿/改前/。
套完跑 组装.py。改过的词记进 审稿/改过的词.json，复核用"""
import json
import re
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parents[2] / '2_加工结果/三四级补词'
read = lambda p, d: json.loads(p.read_text()) if p.exists() else d
SKIP, MINE = read(HERE / '审稿/不采纳.json', {}), read(HERE / '审稿/总审改动.json', {})
FIELDS = 'def|py|ch|col|ex|alt|qdef|qcol|fill|gloss|near|note'
write = '--write' in sys.argv


def put(d, field, new):
    """d['ex'][0] = new；下标正好是末尾时加一条。字段名不认识时返回 False"""
    m = re.fullmatch(rf'({FIELDS})((?:\[\d+\])*)', field.replace(' ', ''))
    if not m:
        return False
    path = [int(x) for x in re.findall(r'\d+', m[2])]
    if not path:
        d[m[1]] = new
        return True
    t = d[m[1]]
    for i in path[:-1]:
        t = t[i]
    if path[-1] == len(t):
        t.append(new)
    elif path[-1] < len(t):
        t[path[-1]] = new
    else:
        return False
    return True


changed = read(HERE / '审稿/改过的词.json', {})
for name in [a for a in sys.argv[1:] if not a.startswith('--')]:
    f = HERE / f'批次/{name}/初稿.json'
    draft = json.loads(f.read_text())
    words = {d['w']: d for d in draft['words']}
    before = json.loads(f.read_text())['words']
    skip = {(x[0], x[1]) for x in SKIP.get(name, [])}
    # 复核的一份里有好几批，每条带 batch
    recheck = [x for f in sorted((HERE / '审稿').glob('*复核*-审稿.json')) for x in read(f, []) if x.get('batch') == name]
    for x in [*([] if '--recheck' in sys.argv else read(HERE / f'审稿/{name}-审稿.json', [])), *recheck]:
        if (x['w'], x['field']) in skip:
            continue
        for k, v in {x['field']: x['new'], **(x.get('also') or {})}.items():
            if not put(words[x['w']], k, v):
                print('BY HAND', name, x['w'], k, v)
    for w, fields in ({} if '--recheck' in sys.argv else MINE.get(name, {})).items():
        for k, v in fields.items():
            assert put(words[w], k, v), (w, k)
    touched = [b['w'] for a, b in zip(before, draft['words']) if a != b]
    print(name, len(touched), 'words changed:', ' '.join(touched))
    if write:
        (HERE / '审稿/改前').mkdir(exist_ok=True)
        keep = HERE / f'审稿/改前/{name}-初稿.json'
        if not keep.exists():
            keep.write_text(f.read_text())
        f.write_text('{"words": [\n' + ',\n'.join(' ' + json.dumps(d, ensure_ascii=False) for d in draft['words']) + '\n]}\n')
        changed[name] = sorted(set(changed.get(name, [])) | set(touched))
if write:
    (HERE / '审稿/改过的词.json').write_text(json.dumps(changed, ensure_ascii=False, indent=1))
