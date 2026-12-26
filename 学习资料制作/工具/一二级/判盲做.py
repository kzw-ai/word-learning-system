"""对照答案判盲做。python3 判盲做.py 第07批   读 盲做/第07批-作答.json 和 -答案.json，列出对不上的题
作答格式：{"1": "前", "30": ["家"], "120": ["我 去 吃饭。", "…"], "150": ["爱", "喜欢"]}
A、B、D 写一个答案；C 写所有能填的字；E 写所有说得通的顺序（块之间空一格）；F 先写最先想到的词，再写别的可能"""
import json
import re
import sys
from pathlib import Path

CODE = Path(__file__).resolve().parent; HERE = CODE.parents[1] / '2_加工结果/一二级'
for name in sys.argv[1:]:
    paper = (HERE / f'盲做/{name}-卷子.md').read_text().split('\n')
    key, mine = (json.loads((HERE / f'盲做/{name}-{x}.json').read_text()) for x in ('答案', '作答'))
    kind, face, kinds = '', {}, {}
    for line in paper:
        if line.startswith('## '):
            kind = line[3]
        elif m := re.match(r'(\d+)\. (.*)', line):
            face[m[1]], kinds[m[1]] = m[2], kind
    tally = {}
    for n, right in key.items():
        k, got = kinds[n], mine.get(n)
        note = ''
        if got is None:
            note = 'NOT ANSWERED'
        elif k in 'ABD':
            note = '' if got == right else f'answered {got}'
        elif k == 'C':
            note = '' if got == [right] else f'also possible / wrong: {got}'
        elif k == 'E':
            a, b = {' '.join(x) for x in right}, {re.sub(r'\s+', ' ', x.strip()) for x in got}
            note = '' if a == b else f'only in answer key: {sorted(a - b)}; only in mine: {sorted(b - a)}'
        else:
            note = '' if got and got[0] == right else ('second guess' if right in got else f'not guessed, wrote {got}')
        ok, total, second = tally.get(k, (0, 0, 0))
        tally[k] = (ok + (not note), total + 1, second + (note == 'second guess'))
        if note:
            print(name, k, n, face[n], '| key', right if k != 'E' else '', '|', note)
    print(name, '  '.join(f'{k}: {a}/{b}' + (f' (+{c} second guess)' if c else '') for k, (a, b, c) in sorted(tally.items())))
