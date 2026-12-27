"""三、四级换成新大纲以后，旧词里超出级别的例句换一句。用 学习资料制作/.venv/bin/python 运行，词库副本用线上库的副本。

旧句.py 出 <词库副本.db>      找出要换的例句，分批写 旧句/<批>/备料.json（已有的批不重分，只更新内容）
旧句.py 组 [--check] <批>…    核对 旧句/<批>/初稿.json，写出 素材.json；PROBLEM 必须为 0

要换的：三级词的句子里有四级以上的词；四级词的句子里有六级以上的词、有两个以上五级的词；复杂度比上限高 0.1 以上；旧句/点名.json 里点名的；和别的词一字不差的（SHARED）；太短猜不出来的（SHORT）。
初稿格式：{"items": [{"w": "尝", "i": 0, "ex": [句子, 分词拼音, 英文, 出处], "fill": [空哪个字, [别的也能填的字]], "alt": [[句子, 出处, 为什么没选]], "note": ""}]}
i 是这个词的第几句例句。规则同 写作规范.md 第二节；填字题跟着新句子重出（备料里 refill 为 false 的，原来的填字题用的是别的句子，不用管，fill 写 null）。"""
import collections, difflib, json, re, sqlite3, sys
from pathlib import Path
CODE = Path(__file__).resolve().parent; W = CODE.parents[1]; HERE = W / '2_加工结果/三四级补词'; OUT = HERE / '旧句'
sys.path[:0] = [str(CODE), str(W / '工具'), str(W.parent / 'scripts')]
import 难度, 备料, 组装
import import_hsk4_batches as batches
LEVEL, han, measure = 难度.LEVEL, 难度.han, 难度.measure
PER = 48
# 同形词：大纲里这个写法最低的那条在一、二级，三、四级教的是另一个读音或意思
TWIN_LEVEL = {'还': 3, '长': 3, '只': 3, '过去': 3, '得': 3, '会': 3, '地': 3, '等': 4, '两': 4, '着': 4, '啊': 4}
# 大纲没有单列，但学到三级肯定认得（黑色、红色、小孩儿、晚上都在二级以内），或者是人名地名、切分切错的
FINE = set('王李张黑红明') | {'小孩', '今晚', '昨晚', '丽丽', '小丽', '和丽丽', '丽', '王静', '小夏', '夏', '小云', '小林', '杯水', '北京动物园', '北京城', '果树', '茶水', '熊猫', '大熊猫', '熊', '睡午觉', '一说话', '女孩', '男孩', '对来说', '购书', '也好', '时间表', '蓝色'}
# 和别的词一字不差的例句：留给更贴切的那个词，这里列的词另换一句。太短、遮住词猜不出来的也换
SHARED = '特别 健康 空调 会议 关 体育 客人 历史 脚 音乐 一共 有名 冰箱 阿姨 差不多 把 热情 同时 成功 植物 信心 计划 周围 复杂 讨厌 擦 竟然 说明 爱情 入口 能力 优秀 厉害 懒 内 散步 永远 赢 来不及 饼干 普遍'.split()
SHORT = '年轻 先 担心 方便 才 刚 棒'.split()
# 三、四级这一行整个换掉的词
REWRITTEN = {'地', '两', '啊'}
# 照旧用的（切分切错，或者那个词不难）、点名要换的 {句子: 原因}：有教材原句，不写在脚本里
MARKED = json.loads((OUT / '点名.json').read_text()) if (OUT / '点名.json').exists() else {'照旧': [], '要换': {}}
KEEP, FORCE = set(MARKED['照旧']), MARKED['要换']
BLANK = re.compile(r'\(\s*[^)]*\)')


def level_of(w): return TWIN_LEVEL.get(w) or LEVEL.get(w)


def too_hard(w, lv, s):
    """为什么要换；不用换时为空"""
    if s in KEEP: return ''
    if s in FORCE: return FORCE[s]
    cx, ws = measure(s, (w,))
    high = [(t, LEVEL.get(t, 9)) for t in ws if t != w and t not in 难度.NAMES and t not in FINE and re.search(r'[一-鿿]', t) and LEVEL.get(t, 9) > 3]
    five, six = [t for t, l in high if l == 5], [t for t, l in high if l > 5]
    if lv == 3 and high: return '三级以上的词：' + '、'.join(t for t, _ in high)
    if lv == 4 and (six or len(five) > 1): return '四级以上的词：' + '、'.join(five + six)
    return f'太长太难（复杂度 {cx}）' if cx > 难度.LIMIT[lv] + .1 else ''


def make(db):
    con = sqlite3.connect(f'file:{db}?mode=ro', uri=True)
    known = batches.hanzi_map(con); jobs = []
    everything = {han(s) for (s,) in con.execute('SELECT sentence FROM example')} | {han(e['sentence']) for f in (HERE / '批次').glob('*/素材.json') for w in json.loads(f.read_text())['words'] for e in w['examples']}
    users = collections.defaultdict(set)
    for w, wid in known.items():
        if level_of(w) in (3, 4) and w not in REWRITTEN:
            for (s,) in con.execute('SELECT sentence FROM example WHERE word_id=?', (wid,)): users[han(s)].add(w)
    for w, wid in known.items():
        lv = level_of(w)
        if lv not in (3, 4) or w in REWRITTEN: continue
        exs = con.execute('SELECT sentence, pinyin, translation FROM example WHERE word_id=? ORDER BY id', (wid,)).fetchall()
        qs = con.execute("SELECT stem, correct_answer FROM exercise_item WHERE word_id=? AND question_type='fill_word' ORDER BY id", (wid,)).fetchall()
        full = [(BLANK.sub(a, stem).replace(' ', ''), stem) for stem, a in qs]
        for i, (s, py, en) in enumerate(exs):
            stems = [stem for text, stem in full if han(text) and (han(text) in han(s) or han(s) in han(text))]
            why = too_hard(w, lv, s) or ('和别的词的例句一字不差' if w in SHARED and len(users[han(s)]) > 1 else '太短，遮住词猜不出来' if w in SHORT and len(exs) == 1 else '')
            if why: jobs.append(dict(word=w, level=lv, i=i, old=s, old_english=en, why=why, refill=bool(stems), old_fill=stems))
        for text, stem in full:
            if not any(han(text) in han(s) or han(s) in han(text) for s, *_ in exs) and (why := too_hard(w, lv, text)):
                print('FILL ONLY', w, lv, stem, why)
        for job in jobs:
            if job['word'] == w:
                d = con.execute('SELECT pinyin, definition FROM word WHERE id=?', (wid,)).fetchone()
                job.update(pinyin=d[0], definition=d[1], other_examples=[s for j, (s, *_) in enumerate(exs) if j != job['i']],
                           characters=[list(r) for r in con.execute('SELECT character, pinyin FROM character WHERE word_id=? ORDER BY id', (wid,))])
    want = {j['word']: j['level'] for j in jobs}; where = collections.defaultdict(list)
    for book, s in 备料.textbook_sentences():
        cx, ws = measure(s)
        for w in set(ws) & set(want): where[w].append((cx, s, book, ws))
    for j in jobs:
        w, lv, cand = j['word'], j['level'], []
        for cx, s, book, ws in sorted(where[w]):
            n = len(han(s))
            if 6 <= n <= 25 and cx <= 难度.LIMIT[lv] and not too_hard(w, lv, s) and han(s) not in everything and ws.count(w) == 1 and s.count(w) == 1 and sum(LEVEL.get(x, 9) >= 4 and x != w and x not in 难度.NAMES for x in ws) <= lv - 3:
                cand.append(f'{cx}｜{s}（{book}）')
        j['textbook'] = cand[:12]
    jobs.sort(key=lambda j: (j['level'], j['word']))
    print(len(jobs), 'sentences', collections.Counter(j['level'] for j in jobs), 'without textbook candidates', sum(not j['textbook'] for j in jobs))
    n = max(1, round(len(jobs) / PER)); groups = [jobs[k::n] for k in range(n)]
    old = sorted(OUT.glob('*/备料.json'))
    if old:  # 分过批的不重分
        by = {(j['word'], j['i']): j for j in jobs}
        before = [{(x['word'], x['i']): x for x in json.loads(f.read_text())['items']} for f in old]
        groups = [[{**by[k], 'refill': x['refill'], 'old_fill': x['old_fill']} for k, x in g.items() if k in by] for g in before]
        if rest := [j for j in jobs if not any((j['word'], j['i']) in g for g in before)]: groups.append(rest)
    for k, g in enumerate(groups, 1):
        d = OUT / f'换{k:02d}'; d.mkdir(parents=True, exist_ok=True)
        (d / '备料.json').write_text('{"items": [\n' + ',\n'.join(json.dumps(x, ensure_ascii=False) for x in g) + '\n]}\n', encoding='utf-8')
        print(d.name, len(g))


def fill(w, chars, s, ch, fits, say):
    """填字题的题干和提示，规则同 组装.build"""
    cp = next((p for c, p in chars if c == ch), '')
    if ch not in w or not cp or w not in s: say('fill character', ch); return None
    twin = len(w) == 2 and w[0] == w[1]
    if s.replace(w, '', 1).count(ch) or w.count(ch) > 1 and not twin: say('the answer is visible elsewhere in the sentence', ch, s)
    spot = s.index(w) + w.index(ch)
    others = [x for c in fits for x in 组装.READINGS.get(c, [c])]
    ini = 组装.initial(cp)
    tip = '' if not fits else ini if ini and all(not 组装.initial(x).startswith(ini) for x in others) else cp
    stem = f"{s[:spot]} ( {tip} ) {s[spot + 1:]}".replace('(  )', '( )').strip()
    return dict(question_type='fill_word', stem=stem, options=组装.ALSO_CORRECT.get(w, []), correct_answer=ch, **({'hint': tip} if tip else {}))


def build(names, check):
    组装.READINGS = 难度.cached('all readings', 组装.readings); BOOKS = 难度.cached('books', 组装.books); total = 0
    drafts = {p.parent.name: json.loads(p.read_text())['items'] for p in sorted(OUT.glob('*/初稿.json'))}
    used = collections.defaultdict(set)
    for w in json.loads((HERE / '旧词.json').read_text()):
        for x in w['examples']: used[han(x)].add(w['word'])
    for f in (HERE / '批次').glob('*/素材.json'):
        for w in json.loads(f.read_text())['words']:
            for e in w['examples']: used[han(e['sentence'])].add(w['hanzi'])
    for ds in drafts.values():
        for d in ds: used[han(d['ex'][0])].add(d['w'])
    for name in names:
        src = json.loads((OUT / name / '备料.json').read_text())['items']; bad, warn, items = [], [], []
        if [(x['word'], x['i']) for x in src] != [(d['w'], d['i']) for d in drafts[name]]: bad.append(('batch', 'items missing or in another order'))
        for m in src:
            d = next((d for d in drafts[name] if (d['w'], d['i']) == (m['word'], m['i'])), None)
            if d is None: bad.append((m['word'], 'missing')); continue
            w, lv = m['word'], m['level']; say = lambda *a: bad.append((w, *a)); hint = lambda *a: warn.append((w, *a))
            s, py, en, book = [组装.curly(x) for x in d['ex']]
            toks = [t.split('/') for t in re.findall(r'[一-鿿]+/\S+', py)]; words = [t[0] for t in toks]
            if ''.join(words) != han(s): say('pinyin line does not spell the sentence', s, py)
            if re.sub(r'\s', '', re.sub(r'/\S+', '', py)) != re.sub(r'\s', '', s): say('punctuation differs', s, py)
            if s[-1] not in '。？！' or not en.strip(): say('ending or English missing', s)
            if words.count(w) != 1 or s.count(w) != 1: say('word must appear once, as its own token', s)
            size = len(han(s)); lo, hi = 组装.SIZE[lv]
            if not lo <= size <= hi: (hint if lo - 2 <= size <= hi + 4 else say)('length', size, s)
            if why := too_hard(w, lv, s): say('still above level', why, s)
            high = [t for t in 组装.above(words, 3, w) if t not in FINE]
            if lv == 4 and len(high) > 1: say('more than one other level 4 word', high, s)
            cx, _ = measure(s, (w,))
            if cx > 难度.LIMIT[lv]: say('too complex', cx, s)
            found = BOOKS.get(han(s))
            if found and not book: say('same as textbook', found, s)
            if book and not found: say('not found in textbooks', s)
            for other, by in ((o, x) for o, xs in used.items() for x in xs):
                if by != w and other == han(s): say('same sentence already used for', by, s)
                elif by != w and min(len(other), size) >= 5 and difflib.SequenceMatcher(None, other, han(s)).ratio() >= .7: hint('very close to a sentence of', by, other)
            if m['textbook'] and not book and not any(a[1] for a in d.get('alt') or []): say('compare with the best textbook sentence (alt)')
            if book and not any(not a[1] for a in d.get('alt') or []): say('compare with a sentence of your own (alt)')
            q = fill(w, m['characters'], s, d['fill'][0], d['fill'][1], say) if m['refill'] and d.get('fill') else None
            if m['refill'] and not d.get('fill'): say('fill question missing')
            if q and not d['fill'][1]: hint('nothing else fits the blank? no hint will be shown', d['fill'][0], s)
            items.append(dict(word=w, level=lv, i=m['i'], old=m['old'], old_fill=m['old_fill'], fill=q, complexity=cx, note=d.get('note', ''),
                              example=dict(sentence=s, pinyin=py, translation=en, book=book or 组装.S, hsk4_6_words=[t for t in words if t != w and LEVEL.get(t, 0) >= 4])))
        for b in bad: print('PROBLEM', name, *b)
        for b in warn: print('WARN', name, *b)
        cx = sorted(x['complexity'] for x in items)
        print(name, len(items), 'sentences', len(bad), 'problems', len(warn), 'warnings; own', sum(x['example']['book'] == 组装.S for x in items), 'textbook', sum(x['example']['book'] != 组装.S for x in items), 'median', cx[len(cx) // 2] if cx else '')
        if not check: (OUT / name / '素材.json').write_text(json.dumps(dict(items=items), ensure_ascii=False, indent=1))
        total += len(bad)
    return 1 if total else 0


if __name__ == '__main__':
    if sys.argv[1] == '出': make(sys.argv[2])
    else: sys.exit(build([a for a in sys.argv[2:] if a != '--check'], '--check' in sys.argv))
