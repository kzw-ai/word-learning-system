"""给写内容的人备料：每批一份 批次/第NN批/备料.json。用 学习资料制作/.venv/bin/python 运行，先跑 排词序.py、搭配候选.py。
每个词：学习顺序、级别、拼音、词性、要不要会写、词典义项、搭配候选（分级阅读库在前）、教材里长度和级别都合适的句子、
教材里别的用例（看平时怎么用）、部件、系统里三四级已有的释义。"""
import csv, json, re, sys, collections
from pathlib import Path
CODE = Path(__file__).resolve().parent; HERE = CODE.parents[1] / '2_加工结果/一二级'; ROOT = HERE.parents[2]
sys.path.insert(0, str(ROOT / '学习资料制作' / '工具')); import common
PER_BATCH = 25
DONE = {w['hanzi'] for w in json.loads((HERE / '试做/素材.json').read_text())['words']}
han = lambda s: ''.join(re.findall(r'[\u4e00-\u9fff]', s))
order = list(csv.DictReader(open(HERE / '词序.csv', encoding='utf-8-sig')))
level = {r['词']: int(r['级别']) for r in order}; pos = {r['词']: int(r['序']) for r in order}
table = collections.defaultdict(list)
for r in csv.DictReader(open(HERE / '新大纲词表-第三方整理.csv', encoding='utf-8-sig')):
    if r['level'][0] in '12': table[han(r['hanzi'])].append((r['pinyin'], r['part_of_speech']))
hand = json.loads((HERE / '书写字-一二级100字.json').read_text()); hand = set(''.join(hand) if isinstance(hand, list) else ''.join(hand.values()) if isinstance(hand, dict) else hand)
parts = json.loads((HERE / '部件/部件-371字.json').read_text()); colls = json.loads((HERE / '搭配候选.json').read_text()); ced = common.cedict()
M = max(map(len, level))
def cut(s):
    out, i = [], 0
    while i < len(s):
        n = next((n for n in range(min(M, len(s) - i), 0, -1) if s[i:i + n] in level), 0)
        out.append(s[i:i + max(n, 1)] if n else '?' + s[i]); i += max(n, 1)
    return out
sentences = {}
for f in sorted((ROOT / '学习资料制作/1_源数据/教材语料/一二级').glob('*课文语料.txt')):
    book = f.name.removesuffix(' 课文语料.txt')
    for l in f.read_text(encoding='utf-8').splitlines()[1:]:
        if l.startswith('#'): continue
        for x in re.findall(r'[^。？！]+[。？！]', re.sub(r'^[^：，。？！]{1,8}：', '', l.strip())): sentences.setdefault(x.strip(), book)
fit, other = collections.defaultdict(list), collections.defaultdict(list)
for x, book in sentences.items():
    toks, n = cut(han(x)), len(han(x)); strange = sum(t[0] == '?' for t in toks) + len(re.findall(r'[A-Za-z0-9]+', x))
    for w in {t for t in toks if t in level}:
        ok = not strange and (4 <= n <= 11 and all(level[t] == 1 for t in toks) if level[w] == 1 else 6 <= n <= 15)
        (fit if ok else other)[w].append((max(pos.get(t, 999) for t in toks), n, x, book))
def item(w):
    seen, cs = set(), []
    for c in colls.get(w, []):
        if c['text'] not in seen: seen.add(c['text']); cs.append(f"{c['text']}｜{c['type']}｜{c['freq']}次｜{c['mi']}" + ('' if c['source'] == '分级阅读库' else '｜维基'))
    return dict(order=pos[w], hanzi=w, level=level[w], reading=table[w], hand={c: c in hand for c in w},
                cedict=[f"{e['pinyin']}: " + '; '.join(e['senses'][:7]) for e in ced.get(w, [])][:4],
                collocations=cs[:18], textbook_fit=[f'{x}（{b}）' for _, _, x, b in sorted(fit[w])[:10]],
                textbook_other=[f'{x}（{b}）' for _, n, x, b in sorted(other[w], key=lambda t: t[1])[:4]],
                parts={c: ' + '.join(f"{p['part']}({p['role']}{'=' + p['meaning'] if p.get('meaning') else ''}{' ' + p['pinyin'] if p.get('pinyin') else ''})" for p in parts[c]['parts']) or '独体' for c in w})
if __name__ == '__main__':
    todo = [r['词'] for r in order if r['词'] not in DONE]
    batches = [todo[i:i + PER_BATCH] for i in range(0, len(todo), PER_BATCH)]
    if len(batches[-1]) < 12: batches[-2] += batches.pop()
    for n, ws in enumerate(batches, 1):
        d = HERE / f'批次/第{n:02d}批'; d.mkdir(parents=True, exist_ok=True)
        (d / '备料.json').write_text('{"words": [\n' + ',\n'.join(json.dumps(item(w), ensure_ascii=False) for w in ws) + '\n]}\n', encoding='utf-8')
    print(len(todo), 'words', len(batches), 'batches', [len(b) for b in batches])
    print('no fit sentence', sum(not fit[w] for w in todo), '1-2', sum(1 <= len(fit[w]) <= 2 for w in todo), 'textbook sentences', len(sentences))
