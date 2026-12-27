"""新录的（补的词、换过的例句和搭配）全量核对：文件齐不齐、时长对不对；常见的多音字再用 Azure 的发音评测听一遍有没有读错。
学习资料制作/.venv/bin/python 查录音.py [--files]     # --files 只查文件和时长，不请求。配音停了再跑，两边会互相限流；断了重跑会接着查
读错的在 tts.py 的 MISREAD_ALONE、MISREAD_IN 里登记，再重跑 总装.py、并入.py 的 --audio。"""
import json, re, subprocess, sys, urllib.error
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
CODE = Path(__file__).resolve().parent; W = CODE.parents[1]; HERE = W / '2_加工结果/三四级补词'
sys.path.insert(0, str(W / '工具'))
import step8c_check_audio as c
from step8_audio import AUDIO, sentence_tokens
read = lambda p: json.loads(p.read_text(encoding='utf-8'))
# 学习内容里真有两个常用读音的字；pypinyin 列出的多音字大多是「员、北」这种生僻读音，不用查
POLY = set('还长得地重只为种差倒调背数弹量行发空假转干教好都着了过会更应兴乐觉相将中切便散卡似血熟落薄处传当分给几降角结据空累露难片强曲省盛说提听挑吐系鲜压要与载涨折正只中钻待大担和号间看可没宁铺奇悄切少舍什宿通为咱炸朝')
phrase = read(HERE / '成品/搭配拼音-全部.json')['collocations']
before = {m for l in (3, 4) for f in (HERE / f'旧素材/hsk{l}').glob('*.json') for m in re.findall(r'[0-9a-f]{16}\.mp3', f.read_text(encoding='utf-8'))}
todo = {}


def put(url, kind, tokens):
    name = url.rsplit('/', 1)[1]
    if name not in before: todo.setdefault(name, (kind, tokens))


for l in (3, 4):
    for f in sorted((HERE / f'成品/hsk{l}').glob('*.json')):
        for w in read(f)['words']:
            put(w['audio'], 'word', [(w['hanzi'], w['pinyin'].split(' / ')[0])])
            for x in w['characters']: put(x['audio'], 'char', [(x['character'], x['pinyin'].split(' / ')[0])])
            for x in w['collocations']:
                t = re.sub(r'（[^）]*）|\s', '', x['collocation']); put(x['audio'], 'phrase', sentence_tokens(t, phrase.get(t, '')))
            for x in w['examples']: put(x['audio'], 'sentence', sentence_tokens(x['sentence'], x['pinyin']))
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
    if not 0.12 * size + 0.3 < length[n] < 0.75 * size + 2.2: odd += 1; print('LENGTH', k, ''.join(a for a, _ in t), length[n], n)
print('total minutes', round(sum(length.values()) / 60, 1), 'odd length', odd, flush=True)
if '--files' in sys.argv: sys.exit()
poly = [n for n in have if any(ch in POLY for a, _ in todo[n][1] for ch in a)]
print('to listen to', len(poly), 'minutes', round(sum(length[n] for n in poly) / 60, 1), flush=True); bad = 0
for i, n in enumerate(poly):
    k, t = todo[n]
    try: wrong = c.check(n, t)
    except urllib.error.HTTPError as e:  # 有的录音评测服务不收（太短、只有「嗯」），记下来自己听
        if e.code != 400: raise
        print('NOT CHECKED', k, ''.join(a for a, _ in t), n, flush=True); continue
    for x in wrong: bad += 1; print('MISREAD', k, ''.join(a for a, _ in t), x, n, flush=True)
    if i % 100 == 99: print('done', i + 1, flush=True)
print('CHECKED', len(poly), 'BAD', bad)
