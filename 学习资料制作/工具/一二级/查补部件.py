"""补部件的干扰部件拼上去会不会成一个同音字（题面有读音，意思又未必分得出）。
按 makemeahanzi 的拆分：把缺的那块换成干扰部件，看有没有这个字、读音是否相同（不计声调的另列）。"""
import csv, glob, json, re, unicodedata
from pathlib import Path
CODE = Path(__file__).resolve().parent; HERE = CODE.parents[1] / '2_加工结果/一二级'
rows = [json.loads(l) for l in open(HERE / '汉字拆分-makemeahanzi.txt')]
dec = {r['character']: r['decomposition'] for r in rows}; py = {r['character']: r.get('pinyin', []) for r in rows}
SAME = {'亻': '人', '氵': '水', '忄': '心', '扌': '手', '讠': '言', '钅': '金', '饣': '食', '纟': '糸', '艹': '艸', '⺮': '竹', '灬': '火', '刂': '刀', '辶': '辵', '阝': '阜', '𤣩': '王', '衤': '衣', '礻': '示'}
def parts_of(s): return [c for c in s if not '⿰' <= c <= '⿻' and c != '？']
index = {}
for c, d in dec.items(): index.setdefault((d[:1], tuple(sorted(parts_of(d)))), []).append(c)
parts = json.loads((HERE / '部件/部件-371字.json').read_text())
base = lambda p: ''.join(x for x in unicodedata.normalize('NFD', p) if x not in '\u0300\u0301\u0304\u030c')
n = bad = skipped = 0
for f in sorted(glob.glob(str(HERE / '批次/*/初稿.json'))):
    for d in json.load(open(f))['words']:
        if not d.get('part'): continue
        c, k, *others = d['part']; ps = [p['part'] for p in parts[c]['parts']]; n += 1
        mine = next(x[1] for x in d['ch'] if x[0] == c)
        if len(ps) != 2: skipped += 1
        rest = [p for i, p in enumerate(ps) if i != k]
        for o in others:
            for (shape, ks), cs in index.items():
                if set(ks) == {o, *rest} and len(ks) == len(rest) + 1:
                    for x in cs:
                        if x == c: print('SAME CHARACTER', f.split('/')[-2], d['w'], c, o)
                        for p in py[x]:
                            if base(p) == base(mine):
                                bad += p == mine
                                print('SAME SOUND' if p == mine else 'near sound', f.split('/')[-2], d['w'], f'{c} {mine}: {o}+{"".join(rest)} = {x} {p}', '|', d['def'][:50])
print(n, 'questions', bad, 'same sound', skipped, 'with 3+ parts')
