"""成品里的录音全量核对：文件齐不齐、有没有空白或过短，多音字有没有读错。配音停了再跑（免费档会互相限流）。
学习资料制作/.venv/bin/python 查录音.py [--files]     # --files 只查文件齐不齐和时长，不请求"""
import json, re, subprocess, sys
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
CODE = Path(__file__).resolve().parent; HERE = CODE.parents[1] / '2_加工结果/一二级'; ROOT = HERE.parents[2]
sys.path.insert(0, str(ROOT / '学习资料制作/工具'))
import step8c_check_audio as c
from step8_audio import AUDIO, sentence_tokens
import tts
d = json.loads((HERE / '成品/素材.json').read_text()); parts = json.loads((HERE / '成品/部件.json').read_text())
options = json.loads((HERE / '成品/选项录音.json').read_text()); phrase = json.loads((HERE / '成品/搭配拼音.json').read_text())
mine = {w['hanzi']: w for w in d['words']}
todo = {}


def put(url, kind, tokens):
    todo.setdefault(url.rsplit('/', 1)[1], (kind, tokens))


for w in d['words']:
    put(w['audio'], 'word', [(w['hanzi'], w['pinyin'].split('/')[0])])
    for x in w['characters']: put(x['audio'], 'char', [(x['character'], x['pinyin'])])
    for x in w['builds']: put(x['audio'], 'build', [(x['hanzi'], x['pinyin'].split('/')[0])])
    for h in [w, *w['senses']]:
        for x in h['collocations']:
            t = x['collocation'].replace(' ', ''); put(x['audio'], 'phrase', sentence_tokens(t, phrase[t]))
        for x in h['examples']: put(x['audio'], 'sentence', sentence_tokens(x['sentence'], x['pinyin']))
for p in parts.values():
    for x in (p.get('family') or {}).get('chars', []): put(x['audio'], 'family', [(x['character'], x['pinyin'])])
for o, a in options.items(): put(a, 'option', [(o, mine[o]['pinyin'].split('/')[0] if o in mine else None)])
missing = [(n, k, ''.join(a for a, _ in t)) for n, (k, t) in todo.items() if not (AUDIO / n).exists()]
print('recordings', len(todo), 'missing', len(missing), missing[:5], flush=True)


def seconds(n):
    r = subprocess.run(['ffprobe', '-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', str(AUDIO / n)], capture_output=True, text=True)
    return n, float(r.stdout or 0)


have = [n for n in todo if (AUDIO / n).exists()]
with ThreadPoolExecutor(8) as ex: length = dict(ex.map(seconds, have))
odd = 0
for n in have:
    k, t = todo[n]; size = len(re.findall('[一-鿿]', ''.join(a for a, _ in t))) or 1
    if not 0.12 * size + 0.3 < length[n] < 0.75 * size + 2: odd += 1; print('LENGTH', k, ''.join(a for a, _ in t), length[n], n)
print('total minutes', round(sum(length.values()) / 60, 1), 'odd length', odd, flush=True)
if '--files' in sys.argv: sys.exit()
poly = [n for n in have if any(tts.is_polyphonic(ch) for a, _ in todo[n][1] for ch in a if '一' <= ch <= '鿿')]
print('with polyphonic characters', len(poly), flush=True); bad = 0
for i, n in enumerate(poly):
    k, t = todo[n]
    for x in c.check(n, t): bad += 1; print('MISREAD', k, ''.join(a for a, _ in t), x, n, flush=True)
    if i % 100 == 99: print('done', i + 1, flush=True)
print('CHECKED', len(poly), 'BAD', bad)
