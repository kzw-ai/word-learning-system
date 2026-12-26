# 源/第N批.txt（358 字）+ 试做/部件.json（13 字原样）→ 部件-371字.json、表意部件表.csv
import csv, json, pathlib
CODE = pathlib.Path(__file__).resolve().parent; HERE = CODE.parents[2] / '2_加工结果/一二级/部件'; BASE = HERE.parent
REF = json.loads((BASE / '字源参考-维基词典.json').read_text()); PILOT = json.loads((BASE / '试做/部件.json').read_text())
ROLE = dict(m='meaning', s='sound', o='old sound', x='shape')
lines = lambda p: [l.split('|') for l in p.read_text().splitlines() if l and l[0] != '#']
GROUP = {r[0]: dict(row=r[1], teach=r[2], part=r[3], meaning=r[4], family=r[5] or r[4], intro=r[6], remark=r[7]) for r in lines(HERE / '源/表意部件.txt')}   # 同一行的几个组是同一部件的不同写法
WORD = {a: (b, c) for a, b, c in lines(HERE / '源/同部件字-拼音释义.txt')}   # family 里每个字的拼音和英文
members, single = {k: [] for k in GROUP}, []                                # 哪些字归哪个部件

def part(c, tok):
    role, v = tok.split(':', 1); d = {}
    if role == 'm':
        if '=' in v:
            p, g = v.split('='); d = dict(part=p, meaning=g, role='meaning'); (p, g, c) in single or single.append((p, g, c))
        else:
            g = GROUP[v]; d = dict(part=g['part'], meaning=g['meaning'], role='meaning'); c in members[v] or members[v].append(c)
    else:
        p, _, py = v.partition(':'); d = dict(part=p, role=ROLE[role]) if not py else dict(part=p, pinyin=py, role=ROLE[role])
    return d

def family(spec):
    if not spec: return {}
    k, cs = spec.split(':'); g = GROUP[k]
    return dict(family=dict(part=g['part'], meaning=g['family'], chars=[dict(character=x, pinyin=WORD[x][0], definition=WORD[x][1]) for x in cs]))

src = {}
for f in sorted((HERE / '源').glob('第*批.txt')):
    for c, ps, fam, note, basis in lines(f):
        assert c not in src and c not in PILOT, c
        src[c] = dict(parts=[part(c, t) for t in ps.split(';')] if ps else [], note=note, **family(fam), basis=basis)
for c, b in lines(HERE / '源/样品13字-依据.txt'): src[c] = {**PILOT[c], 'basis': b}
for c, d in PILOT.items():
    for p in d['parts']:
        if p['role'] != 'meaning': continue
        ks = [k for k, g in GROUP.items() if (g['part'], g['meaning']) == (p['part'], p['meaning'])]
        k = '口语气' if c == '吗' else ks[0] if ks else None
        members[k].append(c) if k else single.append((p['part'], p['meaning'], c))
out = {c: {**src[c], 'level': v['level']} for c, v in REF.items() if c in src}
json.dump(out, open(HERE / '部件-371字.json', 'w'), ensure_ascii=False, indent=1)
order = list(REF); key = lambda c: (REF[c]['level'], order.index(c))
with open(HERE / '表意部件表.csv', 'w', encoding='utf-8-sig', newline='') as f:
    w = csv.writer(f); w.writerow(['组', '部件', '英文意思', '同部件的字一栏写的意思', '起同样作用的一二级字', '字数', '各种写法', 'teach', '第一次出现建议怎么介绍', '其他写法出现时补一句', '备注'])
    rows = {}
    for k, g in GROUP.items(): rows.setdefault(g['row'], []).append((g, sorted(members[k], key=key)))
    alls = lambda gs: sorted({c for _, cs in gs for c in cs}, key=key)
    for name, gs in sorted(rows.items(), key=lambda t: (t[1][0][0]['teach'] != 'yes', -len(alls(t[1])))):
        g, cs = gs[0][0], alls(gs)
        w.writerow([name, '／'.join(x['part'] for x, _ in gs), g['meaning'], g['family'], ''.join(cs), len(cs), '；'.join(x['part'] + '：' + ''.join(m) for x, m in gs), g['teach'], g['intro'],
                    ' '.join(x['intro'] for x, _ in gs[1:]), ' '.join(x['remark'] for x, _ in gs if x['remark'])])
    one = {}
    for p, g, c in single: one.setdefault((p, g), []).append(c)
    for (p, g), cs in sorted(one.items(), key=lambda t: key(t[1][0])):
        w.writerow([p + '＝' + g, p, g, g, ''.join(cs), len(cs), p + '：' + ''.join(cs), 'no', '用这个字的讲解：' + ' / '.join(src[c]['note'] for c in cs), '', '只在这一个字里起这个作用，不单独教'])
print(len(out), 'chars;', len(rows), 'rows,', len(one), 'one-off; teach', sum(gs[0][0]['teach'] == 'yes' for gs in rows.values()), '; missing', [c for c in REF if c not in out], '; empty groups', [k for k in GROUP if not members[k]])
