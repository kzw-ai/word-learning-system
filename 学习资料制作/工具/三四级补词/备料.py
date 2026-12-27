"""给写内容的人备料：每批一份 批次/<级><批号>/备料.json。用 学习资料制作/.venv/bin/python 运行，先跑 词表.py <词库副本.db>。
用法：备料.py <词库副本.db> [三|四]    写稿已经开始的那一级不要重出
批次按学习顺序分（论文 5.3.1：教材词频 0.7、BCC 词频 0.3），约 25 个词一批。每个词：
- 教材候选句：按句子复杂度从低到高（难度.py），注明超级别的词；三、四级教材和一、二级教材都查
- 搭配候选：中文搭配助手，分级阅读库在前，按「频次 × 互信息」排，另一个词不超级别
- 词典义项、词库里这些字已有的释义（同一个字的说法要一致）"""
import collections, csv, json, math, re, sqlite3, sys
from pathlib import Path
CODE = Path(__file__).resolve().parent; W = CODE.parents[1]; OUT = W / '2_加工结果/三四级补词'
sys.path[:0] = [str(CODE), str(W / '工具')]; import 难度
import common
LEVEL, han = 难度.LEVEL, 难度.han
PER_BATCH = 25
TOP = {'textbook': 10, 'usage': 5, 'collocations': 16}


def textbook_sentences():
    """[(书, 句)]：一、二级的整理过的文件和三、四级的课文"""
    out = {}
    for f in sorted((W / '1_源数据/教材语料/一二级').glob('*课文语料.txt')):
        for l in f.read_text(encoding='utf-8').splitlines()[1:]:
            if not l.startswith('#'):
                for x in re.findall(r'[^。？！]+[。？！]', re.sub(r'^[^：，。？！]{1,8}：', '', l.strip())): out.setdefault(x.strip(), f.name.removesuffix(' 课文语料.txt'))
    for book, text in common.textbook_texts():
        for x in common.split_sentences(text):
            x = re.sub(r'^[^：，。？！]{1,8}：', '', x.strip()).strip('”“ ')
            if x and x[-1] in '。？！': out.setdefault(x, book)
    # 识别时带进来的页码、行号：开头的数字后面跟着量词、时间的才是句子里的
    return [(b, s) for s, b in out.items() if not re.match(r'\d+(?![\d点月日年号个岁块元分路层度多万千百%.:：，、—-])', s) and not re.search(r'\d{6}|[一-龥]\d[一-龥]{2}.*\d[一-龥]{3}', s)]


def in_use():
    """别的词已经用了的句子"""
    fs = [W.parent / 'data/learning_materials/hsk12/素材.json', *(f for l in (3, 4) for f in (W.parent / f'data/learning_materials/hsk{l}').glob('第*.json'))]
    return {han(e['sentence']) for f in fs for w in json.loads(f.read_text())['words'] for e in w['examples']}


def main(db, only='三四'):
    todo = list(csv.DictReader(open(OUT / '词表.csv', encoding='utf-8')))
    want = {r['word']: int(r['level']) for r in todo}
    for w in want: 难度.jieba.add_word(w)
    # 教材：一句切一次，记下每个词在哪些句子里
    freq, where, taken = collections.Counter(), collections.defaultdict(list), in_use()
    for book, s in textbook_sentences():
        cx, ws = 难度.measure(s); freq.update(ws)
        for w in set(ws) & set(want): where[w].append((cx, len(han(s)), s, book, ws))
    bcc = common.bcc_counts()
    top = lambda c, l: max((c.get(w, 0) for w, x in want.items() if x == l), default=1) or 1
    score = {w: .7 * freq[w] / top(freq, l) + .3 * bcc.get(w, 0) / top(bcc, l) for w, l in want.items()}
    # 搭配：另一个词最高到三级（四级词也一样，同三、四级原来的做法）
    colls = collections.defaultdict(list)
    for src, rows in zip(('', '｜维基'), common.load_collocation_rows()):
        for r in rows:
            toks = str(r[1]).split()
            hit = set(toks) & set(want)
            if len(toks) != 2 or not hit: continue
            for w in hit:
                other = toks[1] if toks[0] == w else toks[0]
                if LEVEL.get(other, 9) > want[w]: continue  # 四级词最多有一条搭配可以带四级词
                high = '｜带四级词' if LEVEL.get(other, 9) == 4 else ''
                try: n, mi = int(float(r[4])), round(float(r[6]), 2)
                except (TypeError, ValueError): continue
                colls[w].append((bool(src), -math.log(1 + n) * max(mi, .1), f"{' '.join(toks)}｜{common.CCA_TYPES.get(str(r[2]), r[2])}｜{n}次｜{mi}{src}{high}"))
    ced = common.cedict()
    known = collections.defaultdict(collections.OrderedDict)
    con = sqlite3.connect(f'file:{db}?mode=ro', uri=True)
    spelled = dict(con.execute("SELECT w.id,(SELECT group_concat(c.character,'') FROM (SELECT character FROM character WHERE word_id=w.id ORDER BY id) c) FROM word w"))
    for wid, ch, py, d, lv in con.execute('SELECT c.word_id,c.character,c.pinyin,c.definition,w.hsk_level FROM character c JOIN word w ON w.id=c.word_id ORDER BY COALESCE(w.hsk_level,9),c.id'):
        known[ch].setdefault(f'{py} {d}', []).append(spelled[wid])

    def item(r):
        w, l = r['word'], int(r['level'])
        limit = 3 if l == 3 else 4
        cand, usage = [], []
        for cx, n, s, book, ws in sorted(where[w]):
            busy = sum(LEVEL.get(x, 9) == 4 for x in ws if x != w)
            above = sorted({x for x in ws if x != w and x not in 难度.NAMES and not (x in '王李张' and re.search(x + '(先生|老师|女士|医生|经理)', s)) and LEVEL.get(x, 9) > limit and re.search('[一-龥]', x)})
            (cand if 6 <= n <= 25 and cx <= 难度.LIMIT[l] + .1 and not above and (l == 3 or busy <= 1) and han(s) not in taken and ws.count(w) == 1 and not any(w in t and t != w for t in 难度.jieba.lcut(s, HMM=False) if t in 难度.NAMES or t.endswith(w + '人')) else usage).append(f"{cx}｜{s}（{book}）" + (f"｜超级别：{'、'.join(above)}" if above else ''))
        seen, cs = set(), []
        for *_, text in sorted(colls[w]):
            if (k := text.split('｜')[0]) not in seen: seen.add(k); cs.append(text)
        return dict(word=w, level=l, pinyin=r['pinyin'], pos=r['pos'], later=r['later'], cedict=[f"{e['pinyin']}: " + '; '.join(e['senses'][:8]) for e in ced.get(w, [])][:4],
                    characters={c: [f"{k}（{'、'.join(v[:4])}）" for k, v in list(known[c].items())[:5]] or ['词库里还没有：' + ' | '.join(f"{e['pinyin']} " + '; '.join(e['senses'][:4]) for e in ced.get(c, [])[:3])] for c in w},
                    collocations=cs[:TOP['collocations']], textbook=cand[:TOP['textbook']], textbook_usage=usage[:TOP['usage']], textbook_total=len(where[w]))

    index = []
    for l in (3, 4):
        if '三四'[l - 3] not in only: continue
        words = sorted((r for r in todo if int(r['level']) == l), key=lambda r: -score[r['word']])
        k = round(len(words) / PER_BATCH)
        # 每批都有常用的和少用的，难易差不多；同一个字开头的不散开也不要紧，组装时会查重句
        batches = [words[i::k] for i in range(k)]
        # 分过批的不重新分，只更新内容
        old = sorted((OUT / '批次').glob(f"{'三四'[l - 3]}级*/备料.json"))
        if old:
            row = {r['word']: r for r in words}
            batches = [[row[x['word']] for x in json.loads(f.read_text())['words']] for f in old]
        for n, ws in enumerate(batches, 1):
            d = OUT / '批次' / f"{'三四'[l - 3]}级{n:02d}"; d.mkdir(parents=True, exist_ok=True)
            items = [item(r) for r in ws]
            (d / '备料.json').write_text('{"words": [\n' + ',\n'.join(json.dumps(x, ensure_ascii=False) for x in items) + '\n]}\n', encoding='utf-8')
            index.append((d.name, len(ws), sum(not x['textbook'] for x in items), sum(not x['collocations'] for x in items)))
    for x in index: print(*x)
    print('words without textbook candidates', sum(x[2] for x in index), 'without collocations', sum(x[3] for x in index))


if __name__ == '__main__': main(*sys.argv[1:])
