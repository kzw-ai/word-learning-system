"""盲做：没看过素材的人只看题面做题，对得上才算题没出错。
盲做.py 出 <批>     批次/<批>/素材.json → 盲做/<批>-卷子1.md（F，先做）、<批>-卷子2.md（C、A、B）、<批>-答案.json
盲做.py 复核 <名> <批…>   改过的词（审稿/改过的词.json）出全部题，没改过的只出填字题，合成一份叫 <名> 的卷子
盲做.py 填字 <名> <批…>   只出填字题，全部词
盲做.py 判 <批>     对 盲做/<批>-作答.json：{"1": "房子", "30": ["家"], "120": ["常常", "总是"]}
  A 看英文选词、B 看英文补搭配：写选的那个；觉得有两个都对，写成 ["选的", "也对的"]
  C 填字：写出所有能填的字；F 猜遮住的词：先写最先想到的，再写别的可能"""
import json, random, re, sys
from pathlib import Path
HERE = Path(__file__).resolve().parents[2] / '2_加工结果/三四级补词'; BOX = HERE / '盲做'; BOX.mkdir(exist_ok=True)
KINDS = {'A': '看英文选词', 'B': '看英文补全搭配', 'C': '填一个字（写出所有能填的字；括号里有字母的，是那个字的拼音或拼音开头）', 'F': '遮住的词是什么（先写最先想到的，再写别的可能）'}


def make(name, batches=None, only=None):
    R = random.Random(name); rows = []
    for w in [w for b in batches or [name] for w in json.loads((HERE / f'批次/{b}/素材.json').read_text())['words']]:
        start = len(rows)
        english = {re.sub(r'\s', '', c['collocation']): c['translation'] for c in w['collocations']}
        for q in w['exercises']:
            right = q['correct_answer']; opts = q['options'][:]; R.shuffle(opts); full = re.sub(r'\( .*?\)|\(\s*\)', right, q['stem']).replace(' ', '')
            if q['question_type'] == 'definition': rows.append(('A', f"{q['stem']} ｜ {' / '.join(opts)}", right))
            elif q['question_type'] == 'collocation': rows.append(('B', f"{q['stem']} （{english[full]}） ｜ {' / '.join(opts)}", right))
            else:
                if len(w['hanzi']) == 2 and w['hanzi'][0] == w['hanzi'][1]: right = w['hanzi']
                e = next(e for e in w['examples'] if e['sentence'].replace(' ', '') == full); face = q['stem']
                if len(w['hanzi']) == 2 and w['hanzi'][0] == w['hanzi'][1]: face = e['sentence'].replace(w['hanzi'], f" ( {q.get('hint', '')} ) ( ) ")
                rows.append(('C', face, right))  # 三、四级答题前不给英文（QuestionCard.tsx），卷子也不给
        for e in w['examples']: rows.append(('F', e['sentence'].replace(w['hanzi'], '＿＿'), w['hanzi']))
        if only is not None and w['hanzi'] not in only: rows[start:] = [r for r in rows[start:] if r[0] == 'C']
    R.shuffle(rows); rows.sort(key=lambda r: r[0])  # 同一类里打乱，不让前一题漏出后一题的答案
    for part, kinds in (('1', 'F'), ('2', 'CAB')):  # 分两份：选项里有答案，猜词要先做完
        md = []
        for k in kinds: md += ['', f'## {k} {KINDS[k]}', ''] + [f'{n}. {face}' for n, (x, face, _) in enumerate(rows, 1) if x == k]
        (BOX / f'{name}-卷子{part}.md').write_text('\n'.join(md).strip() + '\n')
    (BOX / f'{name}-答案.json').write_text(json.dumps({n: r[2] for n, r in enumerate(rows, 1)}, ensure_ascii=False, indent=0)); print(name, len(rows), 'questions')


def judge(name):
    key, mine = (json.loads((BOX / f'{name}-{x}.json').read_text()) for x in ('答案', '作答')); kind, tally = '', {}
    papers = [p for x in ('', '1', '2') if (p := BOX / f'{name}-卷子{x}.md').exists()]
    for line in '\n'.join(p.read_text() for p in papers).split('\n'):
        if line.startswith('## '): kind = line[3]
        if not (m := re.match(r'(\d+)\. (.*)', line)): continue
        right, got = key[m[1]], mine.get(m[1]); got = [got] if isinstance(got, str) else got; second = False
        if not got: note = 'NOT ANSWERED'
        elif kind == 'F': second = right in got[1:]; note = '' if got[0] == right else 'second guess ' + str(got) if second else f'not guessed, wrote {got}'
        else: note = '' if got == [right] else f'answered {got}'
        a, b, c = tally.get(kind, (0, 0, 0)); tally[kind] = (a + (not note), b + 1, c + second)
        if note: print(name, kind, m[1], m[2], '| key', right, '|', note)
    print(name, '  '.join(f'{k}: {a}/{b}' + (f' (+{c} second guess)' if c else '') for k, (a, b, c) in tally.items()))


if sys.argv[1] == '填字':
    make(sys.argv[2], sys.argv[3:], set())
elif sys.argv[1] == '复核':
    changed = json.loads((HERE / '审稿/改过的词.json').read_text()); make(sys.argv[2], sys.argv[3:], {w for b in sys.argv[3:] for w in changed.get(b, [])})
else:
    for name in sys.argv[2:]: {'出': make, '判': judge}[sys.argv[1]](name)
