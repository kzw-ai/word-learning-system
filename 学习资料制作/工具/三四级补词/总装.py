"""三、四级补词合成成品：搭配的拼音、每个词每个字每条搭配每句例句的录音地址。
学习资料制作/.venv/bin/python 总装.py [-v] [--audio]
不带 --audio 只算要录多少，不请求；-v 列出搭配拼音里要看一眼的。产出 成品/素材.json、成品/搭配拼音.json。
搭配读音依次取自：目标词自己的拼音、例句里校对过的分词拼音（新词的、已有一到四级的）；哪里都没有的用 pypinyin 并列出来看。
读错的登记在 成品/搭配拼音-改正.json：{"去掉空格的搭配": "整行拼音"}"""
import collections
import json
import re
import sys
from pathlib import Path

CODE = Path(__file__).resolve().parent
W = CODE.parents[1]
HERE = W / '2_加工结果/三四级补词'
OUT = HERE / '成品'
OUT.mkdir(exist_ok=True)
sys.path[:0] = [str(W / '工具'), str(W.parent / 'scripts')]
import tts
from pinyin_style import tidy_line
from pypinyin import Style, lazy_pinyin
from step8_audio import AUDIO, Generator, billable, sentence_tokens
from step8b_option_audio import forced

M = W.parent / 'data/learning_materials'
read = lambda p: json.loads(p.read_text())
FIXES = read(OUT / '搭配拼音-改正.json') if (OUT / '搭配拼音-改正.json').exists() else {}
words = [w for f in sorted((HERE / '批次').glob('*/素材.json')) for w in read(f)['words']]
olds = [w for f in [M / 'hsk12/素材.json', *sorted(M.glob('hsk3/第*.json')), *sorted(M.glob('hsk4/第*.json'))] for w in read(f)['words']]

seen = collections.defaultdict(collections.Counter)
for w in [*olds, *words]:
    for e in w['examples']:
        for a, b in re.findall(r'([一-鿿]+)/(\S+)', e.get('pinyin') or ''):
            seen[a][b] += 1
known = {a: c.most_common(1)[0][0] for a, c in seen.items()}
for w in [*olds, *words]:
    known.setdefault(w['hanzi'], w['pinyin'].split('/')[0].replace(' ', ''))


def cut(t):
    if t in known:
        return [t]
    out, i = [], 0
    while i < len(t):
        n = next((n for n in range(min(5, len(t) - i), 0, -1) if t[i:i + n] in known), 1)
        out.append(t[i:i + n])
        i += n
    return out


lines, look = {}, []
for w in words:
    for c in w['collocations']:
        text, key = c['collocation'], c['collocation'].replace(' ', '')
        toks, flag = [], []
        for t in text.split():
            for x in ([t] if t == w['hanzi'] else cut(t)):
                if t == w['hanzi']:
                    py = w['pinyin'].replace(' ', '')
                elif x in known:
                    py = known[x]
                else:
                    py = ''.join(lazy_pinyin(x, style=Style.TONE))
                    flag.append(x)
                # 同一个写法有两个以上读音的（长、还、得），看一眼是哪个
                if len({re.sub(r"['’]", '', p) for p in seen[x]}) > 1:
                    flag.append(f'{x}{dict(seen[x])}')
                toks.append((x, py))
        line = FIXES.get(key) or tidy_line(' '.join(f'{a}/{b}' for a, b in toks))
        if lines.get(key, line) != line:
            print('TWO READINGS', key, lines[key], line)
        lines[key] = line
        if flag and key not in FIXES:
            look.append((key, line, c['translation'], flag))
if '-v' in sys.argv:
    for x in look:
        print(*x, sep=' | ')

g = Generator()


def one(text, py):
    """单个字、单独一个词：多音字按标的读"""
    py = py.replace('’', "'")
    if len(text) == 1 and tts.is_polyphonic(text):
        doc = forced(text, py)
        name = tts.file_name(doc)
        g.jobs[name] = doc
        return '/api/audio/' + name
    return g.add([(text, py)])


for w in words:
    w['audio'] = one(w['hanzi'], w['pinyin'])
    for c in w['characters']:
        c['audio'] = one(c['character'], c['pinyin'])
    sound = {}
    for c in w['collocations']:
        key = c['collocation'].replace(' ', '')
        c['audio'] = sound[key] = g.add(sentence_tokens(key, lines[key]))
    for e in w['examples']:
        e['pinyin'] = e['pinyin'].replace('’', "'").replace('王/wáng', '王/Wáng').replace('李/lǐ ', '李/Lǐ ').replace('张/zhāng ', '张/Zhāng ')
        e['audio'] = sound[e['sentence']] = g.add(sentence_tokens(e['sentence'], e['pinyin']))
    for s in w['senses']:
        s['example'] = next(e for e in w['examples'] if e['sentence'] == s['example']['sentence'])
        for c in s['collocations']:
            c['audio'] = sound[c['collocation'].replace(' ', '')]
(OUT / '素材.json').write_text(json.dumps(dict(status='待审', words=words, confusable_pairs=[]), ensure_ascii=False, indent=1))
(OUT / '搭配拼音.json').write_text(json.dumps(lines, ensure_ascii=False, indent=0))
todo = {n: d for n, d in g.jobs.items() if not (AUDIO / n).exists()}
print(len(words), 'words', len(lines), 'phrases,', len(look), 'to look at; audio files', len(g.jobs), 'new', len(todo),
      'billable characters', sum(map(billable, todo.values())), 'minutes at free pace', round(len(todo) * tts.MIN_INTERVAL / 60))
if '--audio' in sys.argv:
    g.run()
