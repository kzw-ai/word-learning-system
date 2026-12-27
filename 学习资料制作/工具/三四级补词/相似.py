"""例句查重：和一到四级全部例句（已有的、新补的）比，字面像的列出来。写新句子时先查。
相似.py 句 "句子" [词]      列出最像的 6 句；词：这句是给哪个词的，不和自己比
相似.py 全 [0.62]           把新补的词逐句查一遍，只列到这个程度以上的；再列出有半句（6 个字以上）一字不差的"""
import difflib
import json
import re
import sys
from pathlib import Path

W = Path(__file__).resolve().parents[2]
HERE = W / '2_加工结果/三四级补词'
han = lambda s: ''.join(re.findall(r'[\u4e00-\u9fff]', s))
rows = [(w['word'], f"已有{w['level'] or '论文'}级", s, False) for w in json.loads((HERE / '旧词.json').read_text()) for s in w['examples']]
for f in sorted((HERE / '批次').glob('*/素材.json')):
    rows += [(w['hanzi'], f.parent.name, e['sentence'], True) for w in json.loads(f.read_text())['words'] for e in w['examples']]


def score(a, b):
    """字面相似和「短的那句有多少字在长的里按顺序出现」取大的：长句里包着短句的也查得出"""
    m = difflib.SequenceMatcher(None, a, b, autojunk=False)
    common = sum(x.size for x in m.get_matching_blocks())
    return max(m.ratio(), .85 * common / min(len(a), len(b)) if min(len(a), len(b)) >= 6 else 0)


def nearest(s, word=''):
    return sorted(((round(score(han(s), han(t)), 2), w, where, t) for w, where, t, _ in rows if w != word), reverse=True)


if __name__ == '__main__':
    if sys.argv[1] == '句':
        for x in nearest(sys.argv[2], *sys.argv[3:4])[:6]:
            print(*x)
    else:
        limit, seen = float(sys.argv[2]) if len(sys.argv) > 2 else .62, set()
        for w, where, s, new in rows:
            if new:
                for r, w2, where2, t in nearest(s, w)[:3]:
                    if r >= limit and frozenset((s, t)) not in seen:
                        seen.add(frozenset((s, t)))
                        print(r, '|', where, w, s, '<-', where2, w2, t)
        print(len(seen), 'pairs')
        halves = {}
        for w, where, s, new in rows:
            for part in re.split('[，。？！；：、“”]', s):
                if len(han(part)) >= 6:
                    halves.setdefault(han(part), []).append((where, w, s, new))
        for part, xs in halves.items():
            if len({x[1] for x in xs}) > 1 and any(x[3] for x in xs):
                print('same half |', part, '|', ' <-> '.join(f'{a} {b} {c}' for a, b, c, _ in xs))
