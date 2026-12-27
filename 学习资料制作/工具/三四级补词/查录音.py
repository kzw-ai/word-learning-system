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
def by_sound(n, tokens):
    """评测额度用完时（每月 5 小时）：多音字全按应读的音标死，另合成一遍，和录音比声音。一样就没读错；不一样再一个一个字比。
    三声连着读时前一个变二声，标死了反而不变，这种也合一个变了调的来比"""
    mp3, want, wrong = AUDIO / n, c.expected(tokens), []
    each = [(i, ch, c.tts.to_sapi(f'{base}{tone}')) for i, (ch, base, tone) in enumerate(want) if ch in POLY and c.tts.is_polyphonic(ch)]
    for i, ch, right in each:
        accept = [right] + ([right[:-1] + '2'] if right.endswith('3') else [])
        others = {c.tts.to_sapi(r) for r in c.tts.readings(ch) if c.tts.split_tone(r)[1] != 5} - set(accept)
        ok = min(c.distance(mp3, c.version(tokens, i, x)) for x in accept[:1])
        if ok > c.DIFFERENT and len(accept) > 1: ok = min(ok, c.distance(mp3, c.version(tokens, i, accept[1])))
        if ok <= c.DIFFERENT: continue
        near = min(((c.distance(mp3, c.version(tokens, i, x)), x) for x in others), default=(99, ''))
        # 两个都不像多半是标死音标以后整句的快慢变了，不是读错；轻声念成本来的声调（看过 guò）也对
        if near[0] <= c.DIFFERENT and not right.endswith('5'): wrong.append((ch, right, near[1], round(ok, 2), round(near[0], 2)))
        else: print('UNSURE', ''.join(a for a, _ in tokens), ch, right, round(ok, 2), n, flush=True)
    return wrong


over = False
for i, n in enumerate(poly):
    k, t = todo[n]
    if over and not (c.CACHE / (Path(n).stem + '.json')).exists(): wrong = by_sound(n, t)
    else:
        try: wrong = c.check(n, t)
        except urllib.error.HTTPError as e:
            if e.code != 400 or b'Quota' not in e.read(): raise
            print('assessment quota used up, comparing sounds from', i, flush=True); over = True; wrong = by_sound(n, t)
    for x in wrong: bad += 1; print('MISREAD', k, ''.join(a for a, _ in t), x, n, flush=True)
    if i % 50 == 49: print('done', i + 1, flush=True)
print('CHECKED', len(poly), 'BAD', bad)
