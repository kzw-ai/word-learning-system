"""把简写的 初稿.json 展开成三、四级批次的素材格式，并逐条核对。格式见 写作规范.md。用 学习资料制作/.venv/bin/python 运行。

组装.py [--check] 三级01 [三级02 …]     --check 只核对、不写文件；否则写出 批次/<批>/素材.json。PROBLEM 必须改（退出码 1），WARN 能改更好就改
"""
import collections, csv, difflib, json, re, sys, unicodedata
from pathlib import Path
CODE = Path(__file__).resolve().parent; W = CODE.parents[1]; HERE = W / '2_加工结果/三四级补词'
sys.path.insert(0, str(CODE)); import 难度
LEVEL, han, measure = 难度.LEVEL, 难度.han, 难度.measure
S = 'Claude 编写'
POS = ('n.', 'v.', 'adj.', 'adv.', 'pron.', 'num.', 'measure word', 'part.', 'prep.', 'conj.', 'modal verb', 'interj.', 'suffix', 'prefix', 'phrase')
SIZE = {3: (7, 18), 4: (9, 24)}
TODO = {r['word']: r for r in csv.DictReader(open(HERE / '词表.csv', encoding='utf-8'))}
ALSO_CORRECT = {'待': ['呆'], '订': ['定'], '结账': ['帐'], '年轻': ['青']}  # 另一种写法也对，判分时都算对（同 step7_build.py 的 师傅／师父）
ONE_PHRASE = {'起到'}  # 几乎只跟「作用」说，没有第二条自然的
ALLOWED = {'没', '点儿', '哪儿', '这儿', '那儿'}
SURNAMES = set('王李张')
plain = lambda p: re.sub(r"[\s'’·\-/（）()]", '', unicodedata.normalize('NFC', ''.join(c for c in unicodedata.normalize('NFD', p.lower()) if c not in '\u0300\u0301\u0304\u030c')))
INITIALS = ('zh', 'ch', 'sh', *'bpmfdtnlgkhjqxrzcsyw')
initial = lambda py: next((i for i in INITIALS if plain(py).startswith(i)), '')


def same_reading(mine, book):
    """读音和大纲一样；大纲标了声调、我们写成轻声的也算"""
    if '/' in book: return any(same_reading(mine, b) for b in book.split('/'))
    a, b = (re.sub(r"[\s'’·\-/（）()]", '', unicodedata.normalize('NFD', x.lower())) for x in (mine, book)); i = 0
    for c in b:
        if i < len(a) and a[i] == c: i += 1
        elif c not in '\u0300\u0301\u0304\u030c': return False
    return i == len(a)


def above(tokens, limit, word):
    """句子里高过 limit 级、又拆不成学过的词的"""
    out = []
    for t in tokens:
        ps = (t,) if t in LEVEL and t not in 难度.APART else 难度.split(t) or (t,)
        out += [p for p in ps if p != word and p not in ALLOWED and p not in SURNAMES and t not in 难度.NAMES and LEVEL.get(p, 9) > limit]
    return out


def books():
    import 备料
    return {han(s): b for b, s in 备料.textbook_sentences() if len(han(s)) > 3}


def same_words(name, w, chars):
    """同一个字、同一个意思在各词里说法一致（单字释义/统一.json）；这个词要用另一个意思的在 例外.json，先看它"""
    read = lambda f: json.loads(p.read_text()) if (p := HERE / '单字释义' / f).exists() else {}
    own, all_ = read('例外.json').get(f'{name} {w}', {}), read('统一.json')
    return [[c, py, own.get(f'{c} {py}') or all_.get(f'{c} {py}', {}).get(d, d)] for c, py, d in chars]


def readings():
    """单个字的全部读音（多音字都算上）：填字题判断提示给声母够不够"""
    import common
    return {w: [e['pinyin'] for e in es] for w, es in common.cedict().items() if len(w) == 1 and es}


def curly(x):
    """英文里的撇号、引号统一成弯的"""
    if isinstance(x, list): return [curly(v) for v in x]
    if not isinstance(x, str) or re.search(r"/\S", x): return x  # 拼音那一行里的 ' 是隔音符号
    return re.sub(r'"([^"]*)"', '“\\1”', re.sub(r"(?<=[A-Za-z])'(?=[A-Za-z])|(?<=s)'(?= )", '’', x))


def build(d, src, bad, warn, used, BOOKS):
    d = {**d, **{k: curly(d[k]) for k in ('def', 'ch', 'col', 'ex', 'gloss')}}
    d['col'] = [[a, re.sub(r'^to (?=[a-z])', '', b).replace('; to ', '; ')] for a, b in d['col']]  # 搭配的英文不带 to，和已有的词一样
    w = d['w']; r = TODO[w]; lv = int(r['level']); say = lambda *a: bad.append((w, *a)); hint = lambda *a: warn.append((w, *a))
    senses = d['def'].split(' | '); n = len(senses)
    if n > 2: say('more than 2 senses')
    for s in senses:
        if not s.startswith(POS): say('no part of speech', s)
        if s.startswith('measure word') and not s.startswith(('measure word for ', 'measure word: ')): say('measure word needs "for …" or ": …"', s)
    if not any(same_reading(d['py'], x) for x in r['pinyin'].split(' / ')): say('pinyin not in syllabus', d['py'], r['pinyin'])
    if ''.join(c[0] for c in d['ch']) != w: say('characters do not spell the word')
    if '儿' not in w and plain(''.join(c[1] for c in d['ch'])) != plain(d['py']): say('character pinyin does not match word pinyin')
    # 搭配：四级词也只用一到三级的词去搭，和别的四级词一样
    if d['col'] and len(d['col']) != 2 and not (w in ONE_PHRASE and len(d['col']) == 1): say('number of phrases', len(d['col']))
    for text, en in d['col']:
        toks = text.split()
        if w not in toks or len(toks) < 2: say('phrase needs a space around the word', text)
        if x := above([t for t in toks if t != w], 3, w):  # 四级词最常用的那条搭配可以带一个四级词（起到 作用、弹 钢琴）
            (hint if lv == 4 and len(x) == 1 and LEVEL.get(x[0], 9) == 4 else say)('phrase above level', x, text)
        if not en.strip(): say('phrase without English', text)
    if lv == 4 and sum(bool(above([t for t in a.split() if t != w], 3, w)) for a, _ in d['col']) > 1: say('only one phrase may use a level 4 word')
    want = max(n, 1 if d['col'] else 2)
    if len(d['ex']) != want: say('number of sentences', len(d['ex']), 'want', want)
    # 例句
    def sentence(s, py, en, book, chosen):
        toks = [t.split('/') for t in re.findall(r'[\u4e00-\u9fff]+/\S+', py)]; words = [t[0] for t in toks]
        if ''.join(words) != han(s): say('pinyin line does not spell the sentence', s, py)
        if re.sub(r'\s', '', re.sub(r'/\S+', '', py)) != re.sub(r'\s', '', s): say('punctuation differs', s, py)
        if s[-1] not in '。？！' or not en.strip(): say('ending or English missing', s)
        size = len(han(s)); lo, hi = SIZE[lv]
        if not lo <= size <= hi: (hint if lo - 2 <= size <= hi + 4 else say)('length', size, s)
        x = above(words, 3, w)
        if lv == 3 and x: say('sentence above level', x, s)
        if lv == 4 and x:
            too = [t for t in x if LEVEL.get(t, 9) > 4]
            say('sentence above level', too, s) if too else hint('level 4 words besides the target', x, s) if len(x) == 1 else say('more than one other level 4 word', x, s)
        if words.count(w) != 1 or s.count(w) != 1: say('word must appear once, as its own token', s)
        cx, _ = measure(s, (w,))
        if cx > 难度.LIMIT[lv]: say('too complex', cx, 'limit', 难度.LIMIT[lv], s)
        found = BOOKS.get(han(s))
        if found and not book: say('same as textbook', found, s)
        if book and not found and not all(han(p) in BOOKS for p in re.split('[。？！]', s) if len(han(p)) > 3): say('not found in textbooks', s)
        for other, by in ((o, x) for o, xs in used.items() for x in xs):
            if by != w and other == han(s): say('same sentence already used for', by, s)
            elif by != w and min(len(other), size) >= 5 and difflib.SequenceMatcher(None, other, han(s)).ratio() >= .7: hint('very close to a sentence of', by, other)
        return dict(sentence=s, pinyin=py, translation=en, book=book or S, hsk4_6_words=[t for t in words if t != w and LEVEL.get(t, 0) >= 4]), cx
    done = [sentence(*e, True) for e in d['ex']]
    # 另一边的候选：选了自编的，写出最好的那句教材句为什么不用；选了教材的，写出自己编的那句
    material = next(x for x in src if x['word'] == w)
    alts = d.get('alt') or []
    from_book = any(e[3] for e in d['ex'])
    if material['textbook'] and not from_book and not any(a[1] for a in alts): say('compare with the best textbook sentence (alt)')
    if from_book and not any(not a[1] for a in alts): say('compare with a sentence of your own (alt)')
    compare = []
    for s, book, why in alts:
        if not why.strip(): say('alt without a reason', s)
        compare.append(dict(sentence=s, book=book, complexity=measure(s, (w,))[0], why=why))
    # 选择题
    def options(kind, right, others):
        if len({right, *others}) != 4: say(kind, 'needs 3 different distractors', others)
        for o in others:
            if o in (d.get('near') or []): say(kind, 'distractor is listed as close in meaning', o)
            if above([o], lv - 1, w): (hint if LEVEL.get(o, 9) <= 3 else say)(kind, 'distractor not learned yet', o)
        return sorted([right, *others])
    tag = lambda s: next(p for p in sorted(POS, key=len, reverse=True) if s.startswith(p))
    stem = senses[0] if senses[0].startswith('measure word') else senses[0][len(tag(senses[0])):].strip()
    if w in stem: say('the answer is in the question', stem)
    ex = [dict(question_type='definition', stem=stem, options=options('definition', w, d['qdef']), correct_answer=w)]
    if len(d['qcol']) != len(d['col']): say('qcol count')
    for (text, _), others in zip(d['col'], d['qcol']):
        ex.append(dict(question_type='collocation', stem=' '.join('( )' if t == w else t for t in text.split()), options=options('phrase ' + text, w, others), correct_answer=w))
    k, ch, fits = d['fill']; s = d['ex'][k][0]; cp = next((c[1] for c in d['ch'] if c[0] == ch), '')
    if ch not in w or not cp: say('fill character', ch)
    twin = len(w) == 2 and w[0] == w[1]  # 常常：两个字一起空（同一、二级的哥哥，由页面处理）
    if s.replace(w, '', 1).count(ch) or w.count(ch) > 1 and not twin: say('the answer is visible elsewhere in the sentence', ch, s)
    spot = s.index(w) + w.index(ch)
    others = [x for c in fits for x in READINGS.get(c, [c])]
    tip = '' if not fits else initial(cp) if initial(cp) and all(not initial(x).startswith(initial(cp)) for x in others) else cp
    q = dict(question_type='fill_word', stem=f"{s[:spot]} ( {tip} ) {s[spot + 1:]}".replace('(  )', '( )').strip(), options=ALSO_CORRECT.get(w, []), correct_answer=ch)
    if tip: q['hint'] = tip
    ex.append(q)
    if not 1 <= len(d['gloss']) <= 34: say('gloss length', d['gloss'])
    # 一到四级里只差这一个字的词（多数、多少）：写稿人没列、提示又拦不住的，提醒一声
    at = w.index(ch)
    near_words = [x for x in LEVEL if len(x) == len(w) > 1 and LEVEL[x] <= 4 and x != w and x[:at] + x[at + 1:] == w[:at] + w[at + 1:] and x[at] not in fits]
    slip = [x for x in near_words if not tip or (tip == initial(cp) and any(initial(y).startswith(tip) for y in READINGS.get(x[at], [])))]
    if slip: hint('other words fit the hint, do they fit the sentence?', slip, 'hint', tip or 'none', '|', s)
    if not fits: hint('nothing else fits the blank? no hint will be shown', ch, s)
    # 展开
    examples = [e for e, _ in done]; cols = [dict(collocation=a, translation=b, source=S if not any(c.split('｜')[0] == a for c in material['collocations']) else '中文搭配助手') for a, b in d['col']]
    split = [dict(pos=tag(x), definition=x[len(tag(x)):].strip(), example=examples[min(i, len(examples) - 1)], collocations=cols if n == 1 else cols[i:i + 1]) for i, x in enumerate(senses)]
    return dict(hanzi=w, pinyin=d['py'], definition=d['def'], characters=[dict(character=a, pinyin=b, definition=c) for a, b, c in d['ch']], collocations=cols, examples=examples,
                senses=split, exercises=ex, hsk_level=lv, confusables=[], gloss=d['gloss'], near=d.get('near') or [], complexity=[c for _, c in done], compared=compare, note=d.get('note', ''))


def main(names, check):
    global READINGS
    BOOKS, READINGS = 难度.cached('books', books), 难度.cached('all readings', readings); total = 0
    drafts = {p.parent.name: json.loads(p.read_text())['words'] for p in sorted((HERE / '批次').glob('*/初稿.json'))}
    used = collections.defaultdict(set)  # 一句话可能好几个词在用，都记着
    for w in json.loads((HERE / '旧词.json').read_text()):
        for x in w['examples']: used[han(x)].add(w['word'])
    for ds in drafts.values():
        for d in ds:
            for e in d['ex']: used[han(e[0])].add(d['w'])
    for name in names:
        folder = HERE / '批次' / name; src = json.loads((folder / '备料.json').read_text())['words']; bad, warn, words = [], [], []
        if (a := [x['word'] for x in src]) != (b := [d['w'] for d in drafts[name]]): bad.append(('batch', 'missing', sorted(set(a) - set(b)), 'extra', sorted(set(b) - set(a)), 'or order differs'))
        for d in drafts[name]:
            d['ch'] = same_words(name, d['w'], d['ch'])
            try: words.append(build(d, src, bad, warn, used, BOOKS))
            except (KeyError, ValueError, IndexError, TypeError, StopIteration) as e: bad.append((d.get('w'), 'cannot build', type(e).__name__, str(e)))
        for b in bad: print('PROBLEM', name, *b)
        for b in warn: print('WARN', name, *b)
        cx = sorted(c for w in words for c in w['complexity']); own = sum(e['book'] == S for w in words for e in w['examples']); al = sorted(a['complexity'] for w in words for a in w['compared'] if a['book'])
        print(name, len(words), 'words', len(bad), 'problems', len(warn), 'warnings; sentences', len(cx), 'own', own, 'textbook', len(cx) - own, '; complexity median', cx[len(cx) // 2] if cx else '', 'max', cx[-1] if cx else '', '; textbook sentences not chosen: median', al[len(al) // 2] if al else '-')
        if not check: (folder / '素材.json').write_text(json.dumps(dict(batch=name, status='待审', words=words, confusable_pairs=[]), ensure_ascii=False, indent=1))
        total += len(bad)
    return 1 if total else 0


if __name__ == '__main__': sys.exit(main([a for a in sys.argv[1:] if a != '--check'], '--check' in sys.argv))
