"""全部写完以后，按英文释义把补的词和一到四级所有词（已有的、新补的）比一遍，找写稿人没想到的近义词：放进同一道选意思题会有两个对的。
近义.py 列      写 近义/候选.json：每个新词一条，same 是有一样的英文说法的，share 是只有一个实词相同的（多半不是近义，人工挑）
近义.py 合      把 近义/判定.json（{"词": ["近义词", …]}）和各批写的 near 合起来，两边对称，写 近义/近义.json：导入时用它生成不能同题的词对
挑的标准：选意思题的四个选项都是英文（或四个中文词配一个英文），两个词都说得通才算，只是有点关系的不算（医生、医院）"""
import collections
import json
import re
import sys
from pathlib import Path

W = Path(__file__).resolve().parents[2]
HERE = W / '2_加工结果/三四级补词'
BOX = HERE / '近义'
BOX.mkdir(exist_ok=True)
read = lambda p: json.loads(p.read_text())
POS = r'^(?:n|v|adj|adv|pron|num|part|prep|conj|aux|interj|suf|suffix|prefix|phrase|modal verb|measure word)\.?(?: for)?\s+'
STOP = set('a an the to be of in on at for with and or not it is as so one someone something sb sth do does did make get go come very more most than that this these those used use word before after when by from up out off into about over all any some no if can will would have has had been being other another others their your his her my its you he she we they who what which where how way thing things person people place time'.split())


def words():
    """{词: (级, 释义, 是不是新补的)}"""
    out = {}
    for w in read(HERE / '旧词.json'):
        out.setdefault(w['word'], [w['level'] or 4, '', False])[1] += ' | ' + w['definition']
    for f in sorted((HERE / '批次').glob('*/素材.json')):
        for w in read(f)['words']:
            out[w['hanzi']] = [w['hsk_level'], w['definition'] + ' | ' + w['gloss'], True]
    return out


def phrases(definition):
    """一条释义里的几种说法：去掉词性、括号、冠词、to/be"""
    got = set()
    for piece in re.split(r'[;|]', re.sub(r'\([^)]*\)', ' ', definition)):
        p = re.sub(POS, '', re.sub(r'\s+', ' ', piece).strip().lower())
        p = re.sub(r'^(?:to be|to|be|a|an|the)\s+', '', p).strip(' .,…’')
        if p:
            got.add(p)
    return got


def stem(w):
    for a, b in (('ies', 'y'), ('ing', ''), ('ed', ''), ('es', ''), ('s', '')):
        if w.endswith(a) and len(w) - len(a) > 2:
            return w[:-len(a)] + b
    return w


def listing():
    all_ = words()
    ph = {w: phrases(d) for w, (_, d, _) in all_.items()}
    content = {w: {stem(t) for p in ps for t in re.findall(r"[a-z]+", p) if t not in STOP and len(t) > 2} for w, ps in ph.items()}
    count = collections.Counter(t for s in content.values() for t in s)
    known = collections.defaultdict(set)
    for f in (HERE / '批次').glob('*/素材.json'):
        for w in read(f)['words']:
            for n in w['near']:
                known[w['hanzi']].add(n)
                known[n].add(w['hanzi'])
    out = {}
    for w, (lv, d, new) in all_.items():
        if not new:
            continue
        same = [x for x in all_ if x != w and ph[x] & ph[w] and x not in known[w]]
        # 用得很多的词（big、good）撞上不说明什么
        share = [x for x in all_ if x != w and x not in same and x not in known[w] and any(count[t] <= 14 for t in content[x] & content[w])]
        if same or share:
            show = lambda xs: {x: f"{all_[x][0]}级 {all_[x][1].strip(' |')[:110]}" for x in xs}
            out[w] = dict(definition=d, near=sorted(known[w]), same=show(same), share=show(share))
    (BOX / '候选.json').write_text(json.dumps(out, ensure_ascii=False, indent=1))
    print(len(all_), 'words', sum(v[2] for v in all_.values()), 'new;', len(out), 'to judge; same', sum(len(v['same']) for v in out.values()), 'share', sum(len(v['share']) for v in out.values()))


def merge():
    pairs = set()
    for f in (HERE / '批次').glob('*/素材.json'):
        for w in read(f)['words']:
            pairs |= {tuple(sorted((w['hanzi'], n))) for n in w['near']}
    for w, ns in read(BOX / '判定.json').items():
        pairs |= {tuple(sorted((w, n))) for n in ns}
    all_ = words()
    unknown = sorted({x for p in pairs for x in p if x not in all_})
    pairs = sorted(p for p in pairs if p[0] != p[1] and not set(p) & set(unknown))
    (BOX / '近义.json').write_text(json.dumps(pairs, ensure_ascii=False, indent=0))
    print(len(pairs), 'pairs; not in levels 1-4 (dropped):', ' '.join(unknown))


{'列': listing, '合': merge}[sys.argv[1]]()
