"""一、二级搭配的拼音行。学习资料制作/.venv/bin/python 搭配拼音.py → 搭配拼音-一二级.json {去掉空格的搭配: 拼音行}
读音依次取自：目标词自己的拼音、例句里校对过的分词拼音、词表的拼音；哪里都没有的用 pypinyin 并列出来逐条看。读错的登记在 FIXES。"""
import collections, glob, json, re, sys
from pathlib import Path
from pypinyin import Style, lazy_pinyin
CODE = Path(__file__).resolve().parent; HERE = CODE.parents[1] / '2_加工结果/一二级'
sys.path.insert(0, str(HERE.parents[2] / 'scripts'))
from pinyin_style import tidy_line
FIXES = json.loads((HERE / '搭配拼音-改正.json').read_text()) if (HERE / '搭配拼音-改正.json').exists() else {}
words = [d for f in sorted(glob.glob(str(HERE / '批次/*/初稿.json'))) for d in json.load(open(f))['words']]
seen = collections.defaultdict(collections.Counter)
for d in words:
    for e in d['ex']:
        for t in re.findall(r'([一-鿿]+)/(\S+)', e[1]):
            seen[t[0]][t[1]] += 1
own = {d['w']: d['py'] for d in words}
known = {w: c.most_common(1)[0][0] for w, c in seen.items()}
for w, p in own.items():
    known.setdefault(w, p.replace(' ', ''))


def cut(t):
    if t in known: return [t]
    out, i = [], 0
    while i < len(t):
        n = next((n for n in range(min(5, len(t) - i), 0, -1) if t[i:i + n] in known), 1)
        out.append(t[i:i + n]); i += n
    return out


lines, look = {}, []
for d in words:
    for text, english in d['col']:
        key = text.replace(' ', '')
        toks, flag = [], []
        for t in text.split():
            for x in ([t] if t == d['w'] else cut(t)):
                if t == d['w']: py = known.get(x, d['py'])
                elif x in known: py = known[x]
                else: py = ''.join(lazy_pinyin(x, style=Style.TONE)); flag.append(x)
                if len(seen[x]) > 1: flag.append(f"{x}{dict(seen[x])}")
                toks.append((x, py))
        line = FIXES.get(key) or tidy_line(' '.join(f'{a}/{b}' for a, b in toks))
        if lines.get(key, line) != line: print('TWO READINGS', key, lines[key], line)
        lines[key] = line
        if flag and key not in FIXES: look.append((key, line, english, flag))
(HERE / '搭配拼音-一二级.json').write_text(json.dumps(lines, ensure_ascii=False, indent=0))
print(len(lines), 'phrases;', len(look), 'to look at')
for x in (look if '-v' in sys.argv else []): print(*x, sep=' | ')
