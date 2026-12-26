"""素材 → 只有题面的卷子（不含答案）。python3 出盲做卷.py <素材.json> <题型素材.json> <部件.json> <卷子.md> <答案.json>"""
import json
import random
import re
import sys

src, extra, parts, out, key = sys.argv[1:]
W, X, P = json.load(open(src))['words'], json.load(open(extra)), json.load(open(parts))
R = random.Random(7)
q, ans = [], {}


def ask(kind, face, answer):
    n = len(q) + 1
    ans[n] = answer
    q.append((kind, n, face))


def shuffled(xs):
    ys = xs[:]
    while ys == xs and len(set(xs)) > 1:
        R.shuffle(ys)
    return ys


for w in W:
    english = {re.sub(r'\s', '', c['collocation']): c['translation'] for c in w['collocations']}
    readings = {c['character']: c['pinyin'] for c in w['characters']}
    for e in w['exercises']:
        right, options = e['correct_answer'], ' / '.join(shuffled(e['options']))
        if e['question_type'] == 'definition':
            ask('A 看英文选词', '%s ｜ %s' % (e['stem'], options), right)
        elif e['question_type'] == 'collocation':
            full = re.sub(r'\(\s*\)', right, e['stem']).replace(' ', '')
            ask('B 看英文补全搭配', '%s （%s） ｜ %s' % (e['stem'], english[full], options), right)
        else:
            full = re.sub(r'\( .*?\)', right, e['stem']).replace(' ', '')
            s = next(s for s in w['examples'] if s['sentence'] == full)
            face = re.sub(r'\( .*?\)', '（' + readings[right] + '）', e['stem']).replace(' ', '')
            ask('C 看拼音填一个字（写出所有能填的字）', '%s （%s）' % (face, s['translation']), right)
    x = X[w['hanzi']]
    if x.get('part'):
        p = x['part']
        rest = [k['part'] for i, k in enumerate(P[p['char']]['parts']) if i != p['missing']]
        ask('D 补部件：这个字缺一块，选哪个', '意思：%s；这个字读 %s，已有的部分是「%s」 ｜ %s'
            % (w['definition'], readings[p['char']], ' '.join(rest), ' / '.join(shuffled(p['options']))), p['answer'])
    if x.get('order'):
        o = x['order']
        ask('E 连词成句（写出所有说得通、意思和英文一样的顺序）', '%s （%s）' % (' / '.join(shuffled(o['tiles'])), o['translation']),
            [o['tiles'], *o['accept']])
    for e in w['examples']:
        ask('F 遮住的词是什么（先写最先想到的，再写别的可能）', e['sentence'].replace(w['hanzi'], '＿＿'), w['hanzi'])

lines = []
for kind in sorted({k for k, _, _ in q}):
    lines += ['', '## ' + kind, ''] + ['%d. %s' % (n, face) for k, n, face in q if k == kind]
open(out, 'w').write('\n'.join(lines).strip() + '\n')
json.dump(ans, open(key, 'w'), ensure_ascii=False, indent=0)
print(len(q), 'questions')
