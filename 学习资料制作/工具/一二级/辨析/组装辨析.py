"""辨析初稿 → 导入用的 confusable_pairs，并核对。python3 辨析/组装辨析.py 第1份 第2份 第3份 第4份  → 辨析/第N份-素材.json、第N份-卷子.md
（四份要一起重做：选项的先后是连着排的，单独重做一份会变。有词表里没有的词时改用 学习资料制作/.venv/bin/python。）

例句、常见错误、小测题干的拼音由 辨析拼音.py 配，看出来的错登记在 辨析/拼音改正.json。素材比三、四级多三样：
- readings：{例句或常见错误里的句子: 拼音行}；questions 每题的 reading：题干填好以后的拼音行，translation：整句的英文（初稿里每题的第四项），答完才显示。
- word1_reading、word2_reading：这一对讲的用法和词条读音不一样时，这个词在这一对里的拼音、录音、释义，取自初稿的 say1、say2
  （「过/了」讲的是动词后面的「过」，读轻声 guo，不是词条的 guò）。"""
import csv, json, random, re, sys
from pathlib import Path
from 辨析拼音 import readings
CODE = Path(__file__).resolve().parent; HERE = CODE.parents[2] / '2_加工结果/一二级/辨析'; W = HERE.parent
LEVEL = {r['词']: int(r['级别']) for r in csv.DictReader(open(W / '词序.csv', encoding='utf-8-sig'))}
PLACE = {r['词']: int(r['序']) for r in csv.DictReader(open(W / '词序.csv', encoding='utf-8-sig'))}
PINYIN = {}
import glob
for f in glob.glob(str(W / '批次/*/素材.json')):
    PINYIN.update({w['hanzi']: w['pinyin'] for w in json.load(open(f))['words']})
LIST = {(p['word1'], p['word2']): p for p in json.loads((HERE / '名单.json').read_text())}
han = lambda s: ''.join(re.findall(r'[\u4e00-\u9fff]', s))
R = random.Random(11)


def fits(t):
    t = re.sub('[王李张](?=先生|老师|女士|医生)', '', t)
    return not t or any((t[:n] in LEVEL or t[:n] in ('没', '点儿')) and fits(t[n:]) for n in range(min(5, len(t)), 0, -1))


def build(p, bad):
    a, b = p['word1'], p['word2']
    say = lambda *x: bad.append((a + '/' + b, *x))
    row = LIST.get((a, b))
    if not row:
        return say('not in the list')
    chinese = []
    for text in [p['why'], *p['mistakes'], *p['points'], p['tips'], *(q[2] for q in p['questions'])]:
        if re.search('["\']', text): say('straight quotes', text[:50])
        for run in re.findall(r'[\u4e00-\u9fff，。？！：…]+', text):
            chinese.append(run)
    if re.search('complement|particle|preposition|adverb|conjunction|syntax|aspect', ' '.join([p['why'], *p['points'], p['tips']]), re.I): say('grammar terms')
    if not 1 <= len(p['mistakes']) <= 2 or not 2 <= len(p['points']) <= 4 or not 2 <= len(p['phrases']) <= 3: say('counts', len(p['mistakes']), len(p['points']), len(p['phrases']))
    for m in p['mistakes']:
        if '✗' not in m or '✓' not in m: say('mistake needs ✗ and ✓', m)
    for x in p['phrases']:
        if len(x) != 6: say('phrase row', x); continue
        chinese += [x[0], x[3]]
        if a not in x[0].replace(' ', '') or b not in x[3].replace(' ', ''): say('phrase row should use word1 then word2', x)
    good = {a: 0, b: 0}
    for ok, s, fixed, english, note in p['examples']:
        chinese += [s, fixed]
        right = s if ok else fixed
        if not ok and not (fixed and note): say('wrong example needs a fix and a note', s)
        if ok and fixed: say('right example has a fix', s)
        if not english: say('no English', s)
        if ok:
            for w in good:
                rest = s
                if w in rest: good[w] += 1
        if not 4 <= len(han(right)) <= 16: say('length', right)
        if '(' in s + fixed or '(' in note and ')' not in note: say('brackets', s)
    if min(good.values()) < 2: say('each word needs 2 right examples', good)
    if len(p['questions']) != 4 or sorted(q[1] for q in p['questions']) != sorted([a, a, b, b]): say('4 questions, 2 for each word')
    everything = han(''.join(chinese))
    out = []
    for stem, right, why, english in p['questions']:
        if not english: say('no English', stem)
        if stem.count(' ( ) ') + stem.startswith('( ) ') != 1: say('stem needs one blank', stem)
        full = han(stem.replace('( )', right))
        chinese.append(full)
        if not 4 <= len(full) <= 18: say('stem length', stem)
        for half in re.split('[，。？！：]', re.sub(r'\s', '', stem.replace('( )', right))):
            if len(half) >= 4 and (a in half or b in half) and half in everything: say('the answer is shown above', half)
        options = [a, b]; R.shuffle(options)
        out.append(dict(question_type='confusable', stem=stem.strip(), options=options, correct_answer=right, explanation=why, translation=english))
    for t in chinese:
        for piece in re.split('[，。？！：… ]', t):
            if piece and not fits(han(piece)): say('above level', piece)
    mark = lambda ok: '✓' if ok else '✗'
    stats = f"In the HSK Dynamic Composition Corpus, learners made {row['errors']} mistakes where {row['needed']} was needed; {row['times']} of them ({row['share']:.0%}) used {row['wrote']} instead."
    says = {f'word{i}_reading': p[f'say{i}'] for i in (1, 2) if f'say{i}' in p}
    sound = lambda i, w: says.get(f'word{i}_reading', {}).get('pinyin') or PINYIN[w]
    first = f"{a} {sound(1, a)} = {p.get('gloss1') or row['def1']}; {b} {sound(2, b)} = {p.get('gloss2') or row['def2']}"
    made = dict(word1=a, word2=b, reason='\n'.join([p['why'], stats, 'Common mistakes:', *('· ' + m for m in p['mistakes'])]),
                difference='\n'.join([first, *p['points'], 'Collocations:', *(f"· {x[0].replace(' ', '')} {mark(x[1])} ({x[2]}) / {x[3].replace(' ', '')} {mark(x[4])} ({x[5]})" for x in p['phrases'])]),
                examples='\n'.join(f"{mark(ok)} {s} ({e}){' ' + n if n else ''}" if ok else f"{mark(ok)} {s} → {f} ({e}) {n}" for ok, s, f, e, n in sorted(p['examples'], key=lambda x: not x[0])),
                tips=p['tips'], difficulty_level=1 if row['level1'] == 1 else 2, questions=out,
                corpus=dict(needed=row['needed'], wrote=row['wrote'], times=row['times'], errors=row['errors'], share=row['share']), word2_level=row['level2'], **says)
    made['readings'], stems, _, wrong = readings(made)
    for q, line in zip(made['questions'], stems): q['reading'] = line
    for x in wrong: say('pinyin', *x)
    return made


total = 0
for name in sys.argv[1:]:
    bad = []; draft = json.loads((HERE / f'{name}-初稿.json').read_text())['pairs']
    pairs = [x for p in draft if (x := build(p, bad))]
    (HERE / f'{name}-素材.json').write_text(json.dumps(pairs, ensure_ascii=False, indent=1))
    lines, key, n = [], {}, 0
    for p in pairs:
        for q in p['questions']:
            n += 1; key[n] = q['correct_answer']; lines.append(f"{n}. {q['stem']} ｜ {' / '.join(q['options'])}")
    (HERE / f'{name}-卷子.md').write_text('两个词里选一个；觉得两个都通的写「都行」并说明。\n\n' + '\n'.join(lines) + '\n')
    (HERE / f'{name}-答案.json').write_text(json.dumps(key, ensure_ascii=False))
    for b in bad: print('PROBLEM', name, *b)
    print(name, len(pairs), 'pairs', n, 'questions', len(bad), 'problems'); total += len(bad)
sys.exit(1 if total else 0)
