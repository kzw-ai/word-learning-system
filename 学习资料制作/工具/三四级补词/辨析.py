"""新大纲三、四级补的易混淆词辨析。学习资料制作/.venv/bin/python 辨析.py 名单 | 组 [--check] 第1份 … | 审 第1份 [--write] | 合
名单：易混淆词.csv（先跑 易混淆统计.py）＋人工取舍 → 辨析/名单.json，并分成几份 辨析/第N份-名单.json
组：初稿 → 第N份-素材.json、卷子、答案，并核对，PROBLEM 必须为 0；审：把 第N份-审稿.json 套进初稿；合：几份素材合成 辨析/成品.json（并入.py 从这里取）
写法见 工具/一二级/辨析/辨析规范.md 和 2_加工结果/三四级补词/辨析/任务.md。和三、四级已有的 68 对同一种格式，不带拼音行。"""
import csv, json, random, re, sys
from pathlib import Path
CODE = Path(__file__).resolve().parent; W = CODE.parents[1]; HERE = W / '2_加工结果/三四级补词'; OUT = HERE / '辨析'; OUT.mkdir(exist_ok=True)
sys.path[:0] = [str(CODE)]; import 旧句, 组装, 难度
RAW = W / '1_源数据/HSK动态作文语料库/下载的语料'
read = lambda p: json.loads(Path(p).read_text(encoding='utf-8')); han = 旧句.han
SHARES = 4
CHOICE = read(OUT / '取舍.json') if (OUT / '取舍.json').exists() else {}
CHOSEN, LATER = CHOICE.get('做', []), CHOICE.get('补做', [])  # 补做：语料后到的，另成最后一份，前几份不重分


def library():
    words = {w['hanzi']: {**w, 'level': 旧句.level_of(w['hanzi'])} for l in (3, 4) for f in sorted((HERE / f'成品/hsk{l}').glob('*.json')) for w in read(f)['words']}
    low = {w['hanzi']: {**w, 'level': w['hsk_level']} for w in read(W.parent / 'data/learning_materials/hsk12/素材.json')['words']}
    order = {r['词']: int(r['序']) + (0 if l == '三' else 10000) for l in '三四' for r in csv.DictReader(open(HERE / f'词序-{l}级.csv', encoding='utf-8-sig'))}
    return words, low, order


def gloss(w):
    return '; '.join(re.sub(r'^((n|v|adj|adv|pron|num|part|prep|conj|interj|m|aux|suf|pref)\.(/| )?)+|^(modal verb|suffix|prefix|phrase)\s*', '', s) for s in w['definition'].split(' | '))


def make_list():
    words, low, order = library(); stat = {}
    for r in csv.DictReader(open(HERE / '易混淆词.csv', encoding='utf-8-sig')): stat[r['目标词'], r['写成']] = r
    clean = lambda s: re.sub(r'\[[^\]]*\]', '', re.sub(r'\{C[DQJ][^}]*\}', '', s)).replace('\n', '')
    out = []
    for c in CHOSEN + LATER:
        a, b = c.split('/'); found = [stat[k] for k in ((a, b), (b, a)) if k in stat]; assert found, c
        best = max(found, key=lambda r: float(r['占比'])); need, wrote = best['目标词'], best['写成']
        # 后学的在前：级别高的；同级的看学习顺序
        place = lambda w: (words[w]['level'], order[w]) if w in words else (low[w]['level'], 0)
        a, b = sorted((a, b), key=place, reverse=True); assert a in words, c
        A, B = words[a], words.get(b) if b not in 旧句.REWRITTEN and b in words else low[b]; seen = []
        for r in csv.DictReader(open(RAW / f'{need}.csv', encoding='utf-8-sig')):
            m = re.search(re.escape(need) + r'\{CC\d*' + wrote + r'\[?[A-Z]*\]?\}', r['检索原句'])
            if m: seen.append(clean(r['检索原句'][max(0, m.start() - 25):m.end() + 18]))
        one = lambda w: dict(definition=w['definition'], examples=[e['sentence'] for e in w['examples']], collocations=[re.sub(r'（[^）]*）', '', x['collocation']) for x in w['collocations']])
        out.append(dict(word1=a, word2=b, level1=A['level'], level2=B['level'], def1=gloss(A), def2=gloss(B), taught1=one(A), taught2=one(B), needed=need, wrote=wrote, times=int(best['次数']), errors=int(best['写错次数']),
                        share=round(int(best['次数']) / int(best['写错次数']), 4), other_way=[dict(needed=r['目标词'], wrote=r['写成'], times=int(r['次数']), errors=int(r['写错次数'])) for r in found if r is not best], learner_sentences=sorted(set(seen), key=len)[:12]))
    late = {frozenset(c.split('/')) for c in LATER}; by_level = lambda p: (p['level1'], order[p['word1']])
    first, last = sorted((p for p in out if frozenset((p['word1'], p['word2'])) not in late), key=by_level), sorted((p for p in out if frozenset((p['word1'], p['word2'])) in late), key=by_level)
    shares = [first[k::SHARES] for k in range(SHARES)] + ([last] if last else [])
    (OUT / '名单.json').write_text(json.dumps(first + last, ensure_ascii=False, indent=1))
    for k, share in enumerate(shares, 1):
        (OUT / f'第{k}份-名单.json').write_text(json.dumps(share, ensure_ascii=False, indent=1))
        for p in share: print(k, p['word1'], p['level1'], p['word2'], p['level2'], f"{p['needed']}→{p['wrote']} {p['times']}/{p['errors']}")
    print(len(out), 'pairs')


def build(p, row, bad, words, low):
    a, b = p['word1'], p['word2']; say = lambda *x: bad.append((a + '/' + b, *x)); lv = row['level1']; chinese = []
    texts = [p['why'], *p['mistakes'], *p['points'], p['tips'], *(q[2] for q in p['questions'])]
    for text in texts:
        if re.search('["\']', text): say('straight quotes', text[:50])
        chinese += re.findall(r'[一-鿿，。？！：…、]+', text)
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
        chinese += [s, fixed]; right = s if ok else fixed
        if not ok and not (fixed and note): say('wrong example needs a fix and a note', s)
        if ok and fixed: say('right example has a fix', s)
        if not english: say('no English', s)
        if ok:
            for w, x in ((a, b), (b, a)): good[w] += w in (s.replace(x, '') if w in x else s)
        if not 4 <= len(han(right)) <= 20: say('length', right)
        if '(' in s + fixed: say('brackets', s)
    if min(good.values()) < 2: say('each word needs 2 right examples', good)
    if len(p['questions']) != 4 or sorted(q[1] for q in p['questions']) != sorted([a, a, b, b]): say('4 questions, 2 for each word')
    everything = han(''.join(chinese)); out = []
    for stem, right, why, english in p['questions']:
        if not english: say('no English', stem)
        if stem.count(' ( ) ') + stem.startswith('( ) ') != 1: say('stem needs one blank', stem)
        full = han(stem.replace('( )', right)); chinese.append(re.sub(r'\s', '', stem.replace('( )', right)))
        if not 5 <= len(full) <= 22: say('stem length', stem)
        for half in re.split('[，。？！：]', re.sub(r'\s', '', stem.replace('( )', right))):
            if len(half) >= 4 and (a in half or b in half) and half in everything: say('the answer is shown above', half)
        out.append(dict(question_type='confusable', stem=stem.strip(), options=[a, b], correct_answer=right, explanation=why, translation=english))
    for t in dict.fromkeys(chinese):
        for part in re.split('[，。？！：…、 ]', t):
            if not han(part): continue
            high = [x for x in 组装.above([y for y in 难度.words(han(part), (a, b))], 3, '') if x not in (a, b) and x not in 旧句.FINE]
            if any(难度.LEVEL.get(x, 9) > lv for x in high) or len(high) > (1 if lv == 4 else 0): say('above level', high, part)
    mark = lambda ok: '✓' if ok else '✗'
    stats = f"In the HSK Dynamic Composition Corpus, learners made {row['errors']} mistakes where {row['needed']} was needed; {row['times']} of them ({row['share']:.0%}) used {row['wrote']} instead."
    sound = lambda w, l: (words if l > 2 else low)[w]['pinyin'].split(' / ')[0]
    first = f"{a} {sound(a, row['level1'])} = {p.get('gloss1') or row['def1']}; {b} {sound(b, row['level2'])} = {p.get('gloss2') or row['def2']}"
    return dict(word1=a, word2=b, reason='\n'.join([p['why'], stats, 'Common mistakes:', *('· ' + m for m in p['mistakes'])]),
                difference='\n'.join([first, *p['points'], 'Collocations:', *(f"· {x[0].replace(' ', '')} {mark(x[1])} ({x[2]}) / {x[3].replace(' ', '')} {mark(x[4])} ({x[5]})" for x in p['phrases'])]),
                examples='\n'.join(f"{mark(ok)} {s} ({e}){' ' + n if n else ''}" if ok else f"{mark(ok)} {s} → {f} ({e}) {n}" for ok, s, f, e, n in sorted(p['examples'], key=lambda x: not x[0])),
                tips=p['tips'], difficulty_level=1 if lv == 3 else 2, questions=out, corpus={k: row[k] for k in ('needed', 'wrote', 'times', 'errors', 'share')}, word2_level=row['level2'])


def assemble(names, check):
    words, low, _ = library(); total = 0
    for name in names:
        rows = {(r['word1'], r['word2']): r for r in read(OUT / f'{name}-名单.json')}; bad = []; draft = read(OUT / f'{name}-初稿.json')['pairs']; R = random.Random(name)
        if [(p['word1'], p['word2']) for p in draft] != list(rows): bad.append(('pairs missing or in another order',))
        pairs = [build(p, rows[p['word1'], p['word2']], bad, words, low) for p in draft if (p['word1'], p['word2']) in rows]
        for p in pairs:
            for q in p['questions']: R.shuffle(q['options'])
        for b in bad: print('PROBLEM', name, *b)
        lines, key, n = [], {}, 0
        for p in pairs:
            for q in p['questions']: n += 1; key[n] = q['correct_answer']; lines.append(f"{n}. {q['stem']} ｜ {' / '.join(q['options'])}")
        print(name, len(pairs), 'pairs', n, 'questions', len(bad), 'problems'); total += len(bad)
        if check: continue
        (OUT / f'{name}-素材.json').write_text(json.dumps(pairs, ensure_ascii=False, indent=1))
        (OUT / f'{name}-卷子.md').write_text('两个词里选一个；觉得两个都通的写「都行」并说明。\n\n' + '\n'.join(lines) + '\n'); (OUT / f'{name}-答案.json').write_text(json.dumps(key, ensure_ascii=False))
    return 1 if total else 0


def apply(name, write):
    f = OUT / f'{name}-初稿.json'; draft = read(f); pairs = {p['word1'] + '/' + p['word2']: p for p in draft['pairs']}; n = 0
    skip = read(OUT / '不采纳.json').get(name, []) if (OUT / '不采纳.json').exists() else []
    for x in read(OUT / f'{name}-审稿.json'):
        if [x['pair'], x['field']] in skip: continue
        m = re.fullmatch(r'(\w+)(?:\[(\d+)\])?(?:\[(\d+)\])?', x['field']); p = pairs.get(x['pair'].replace(' ', ''))
        if not m or p is None: print('BY HAND', x); continue
        if m[2] is None: p[m[1]] = x['new']
        else:
            t, i = p[m[1]], int(m[2])
            if m[3] is not None: t, i = t[i], int(m[3])
            if i == len(t): t.append(x['new'])
            else: t[i] = x['new']
        n += 1
    print(name, n, 'applied')
    if write: f.write_text(json.dumps(draft, ensure_ascii=False, indent=1))


if __name__ == '__main__':
    what, names = sys.argv[1], [a for a in sys.argv[2:] if not a.startswith('--')]
    if what == '名单': make_list()
    elif what == '组': sys.exit(assemble(names, '--check' in sys.argv))
    elif what == '审': [apply(n, '--write' in sys.argv) for n in names]
    elif what == '合':
        all_ = [p for k in range(SHARES + bool(LATER)) for p in read(OUT / f'第{k + 1}份-素材.json')]; (OUT / '成品.json').write_text(json.dumps(all_, ensure_ascii=False, indent=1)); print(len(all_), 'pairs')
