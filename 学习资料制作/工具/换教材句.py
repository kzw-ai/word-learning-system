#!/usr/bin/env python3
"""把学习者看得到的教材句子换成自己写的（2026-12-30）。用 学习资料制作/.venv/bin/python 跑，在仓库根目录。

  出清单            按 工具/教材重合.py 找出来的分批：换教材句/批次/例NN-清单.json（例句）、辨NN-清单.json（辨析题和讲解里的例子）
  查 <批>…          核对 <批>-初稿.json：PROBLEM 必须为 0，WARN 逐条看
  卷 <批>…          出盲做卷（先做遮住词的 <批>-卷1.md，再做 <批>-卷2.md）和答案；判 <批>… 对 <批>-作答.json
  试改 <批>… / 改 <批>…   把 <批>-审稿.json 套到初稿上查一遍（不动初稿）/ 真的改（原来的存 <批>-初稿-审前.json）
  录音 [--audio]    给成品里的新例句配录音地址；不带 --audio 只数要录多少
  套                把全部初稿套进素材，写到 换教材句/成品/（不动 data/learning_materials），再查一遍教材重合
写法见 换教材句/任务-例句.md、任务-辨析.md、任务-审稿.md。"""
import difflib
import glob
import json
import random
import re
import sys
from pathlib import Path

W = Path(__file__).resolve().parent.parent
M = W.parent / 'data' / 'learning_materials'
HERE = W / '2_加工结果' / '换教材句'
BATCHES = HERE / '批次'
sys.path[:0] = [str(W / '工具'), str(W / '工具/三四级补词'), str(W.parent / 'scripts')]
import 教材重合  # noqa: E402

S = 'Claude 编写'
SIZE = {1: (4, 12), 2: (6, 16), 3: (7, 18), 4: (9, 24)}
EXAMPLES, PAIRS = 57, 20   # 一批多少句、多少对
PAIRED = {'一边'}        # 成对用的词，在句子里出现两次
# 标着自己写的，其实是照教材改的（小时候学过两年舞，所以稍微有点儿基础）：最后一批 例10
ADAPTED = ('才', '可是', '基础', '走路', '与', '许多', '存', '眼镜')
TRIVIAL = 8                # 辨析里和教材相同不到八个字的（你叫什么名字）谁都会说，不换
han = 教材重合.hanzi
read = lambda path: json.loads(Path(path).read_text(encoding='utf-8'))
save = lambda path, data: Path(path).write_text(json.dumps(data, ensure_ascii=False, indent=1), encoding='utf-8')
filled = 教材重合.filled


def materials():
    """{「hsk4/第10批.json」: 素材}"""
    return {f'{p.parent.name}/{p.name}': read(p) for p in [M / 'hsk12' / '素材.json', *map(Path, sorted(glob.glob(str(M / 'hsk[34]' / '*.json'))))]}


def levels():
    import csv
    out = {}
    for level in (4, 3):
        with open(W.parent / 'data' / f'hsk{level}_frequency_tiers.csv', encoding='utf-8', newline='') as f:
            out.update({row['word']: level for row in csv.DictReader(f)})
    return out


def orders():
    return read(M / 'hsk12' / '题型素材.json')


def make():
    BATCHES.mkdir(parents=True, exist_ok=True)
    found, books, tier, order = read(HERE / '清单-开始.json'), materials(), levels(), orders()
    todo = []
    for x in found['examples']:
        if 教材重合.own(x['book']) and x['word'] not in ADAPTED:
            continue   # 自己写的、碰巧一样的短句（我有一个姐姐）
        w = next(w for w in books[x['file']]['words'] if w['hanzi'] == x['word'])
        old = w['examples'][x['at']]
        senses = [s for s in w.get('senses', []) if old['sentence'] in [e['sentence'] for e in [*s.get('examples', []), *([s['example']] if s.get('example') else [])]]]
        fills = [i for i, q in enumerate(w['exercises']) if q['question_type'] == 'fill_word' and han(filled(q)) == han(old['sentence'])]
        mine = x['file'].startswith('hsk12') and (order.get(w['hanzi'], {}).get('order') or {})
        item = {'id': f"{x['file']}|{w['hanzi']}|{x['at']}", 'word': w['hanzi'], 'level': w.get('hsk_level') if x['file'].startswith('hsk12') else tier.get(w['hanzi']), 'pinyin': w['pinyin'], 'definition': w['definition'],
                'shows': [f"{s.get('pos', '')} {s['definition']}" for s in senses] or [w['definition']],
                'collocations': [re.sub(r'（[^）]*）', '', c['collocation']) + ' = ' + c['translation'] for c in w['collocations']],
                'old': {'sentence': old['sentence'], 'pinyin': old['pinyin'], 'english': old['translation'], 'book': old.get('book')},
                'other_examples': [e['sentence'] for i, e in enumerate(w['examples']) if i != x['at']]}
        if fills:
            item['fill'] = {'blank': w['exercises'][fills[0]]['correct_answer'], 'stem': w['exercises'][fills[0]]['stem']}
        if mine and mine['sentence'] == old['sentence']:
            item['order'] = {'tiles': mine['tiles'], 'accept': mine.get('accept', []), 'needed': not w['collocations']}
        todo.append(item)
    todo.sort(key=lambda x: (x['level'] or 4, x['id']))
    save(BATCHES / '例10-清单.json', [x for x in todo if x['word'] in ADAPTED and 教材重合.own(x['old']['book'])])
    todo = [x for x in todo if not (x['word'] in ADAPTED and 教材重合.own(x['old']['book']))]
    count = -(-len(todo) // EXAMPLES)
    for k in range(count):
        save(BATCHES / f'例{k + 1:02}-清单.json', todo[k::count])
    wanted = {}
    for x in found['pairs']:
        if len(x['same']) >= TRIVIAL:
            wanted.setdefault((x['file'], x['pair']), {'questions': [], 'notes': []})['questions'].append(x['at'])
    for x in found['notes']:
        if len(x['same']) >= TRIVIAL:
            wanted.setdefault((x['file'], x['pair']), {'questions': [], 'notes': []})['notes'].append({'field': x['field'], 'text': x['sentence']})
    pairs = []
    for (file, pair), need in sorted(wanted.items()):
        p = next(p for p in books[file]['confusable_pairs'] if f"{p['word1']}/{p['word2']}" == pair)
        pairs.append({'id': f'{file}|{pair}', 'word1': p['word1'], 'word2': p['word2'], 'level1': tier.get(p['word1']) or 2, 'level2': p.get('word2_level'), 'replace_questions': need['questions'], 'replace_notes': need['notes'],
                      **{key: p[key] for key in ('reason', 'difference', 'examples', 'tips')}, 'questions': [{'at': i, **{k: v for k, v in q.items() if k != 'audio'}} for i, q in enumerate(p['questions'])]})
    count = -(-len(pairs) // PAIRS)
    for k in range(count):
        save(BATCHES / f'辨{k + 1:02}-清单.json', pairs[k::count])
    print('sentences', len(todo), 'levels', {lv: sum(x['level'] == lv for x in todo) for lv in (1, 2, 3, 4, None)}, '| pairs', len(pairs), 'questions', sum(len(p['replace_questions']) for p in pairs), 'notes', sum(len(p['replace_notes']) for p in pairs), '| files', sorted(p.name for p in BATCHES.glob('*-清单.json')))


def sentences_in_use(skip=()):
    """别处已经在用的句子：[(谁, 句子)]。skip：要换掉的旧句"""
    out = [(w['hanzi'], e['sentence']) for d in materials().values() for w in d['words'] for e in w['examples'] if e['sentence'] not in skip]
    for path in sorted(BATCHES.glob('例*-初稿.json')):
        out += [(x['id'].split('|')[1], x['sentence']) for x in read(path)]
    return out


def toned(syllable):
    """素材里有十来个字的读音写成数字声调（xie2、zi5）：换成带调号的，轻声不标"""
    m = re.fullmatch(r'([a-zü]+)([1-5])', syllable)
    if not m:
        return syllable
    base, tone = m[1], int(m[2])
    if tone == 5:
        return base
    at = next((base.index(v) for v in 'ae' if v in base), None)
    if at is None:
        at = base.index('o') if 'ou' in base else max(i for i, c in enumerate(base) if c in 'iouü')
    return base[:at] + dict(a='āáǎà', e='ēéěè', i='īíǐì', o='ōóǒò', u='ūúǔù', ü='ǖǘǚǜ')[base[at]][tone - 1] + base[at + 1:]


def tip_for(word, chars, blank, others):
    """填字题括号里给什么：没有别的能填的字不给；声母就分得开的给声母；分不开给整个拼音（同 三四级补词/组装.py）"""
    import 组装
    own = toned(next(c['pinyin'] for c in chars if c['character'] == blank))
    if not others:
        return ''
    组装.READINGS = getattr(组装, 'READINGS', None) or 组装.难度.cached('all readings', 组装.readings)
    sounds = [r for c in others for r in 组装.READINGS.get(c, [c])]
    first = 组装.initial(own)
    return first if first and all(not 组装.initial(r).startswith(first) for r in sounds) else own


def spelled(pinyin):
    return [t.split('/') for t in re.findall(r'[一-鿿]+/\S+', pinyin)]


def revised(name):
    draft, unknown = read(BATCHES / f'{name}-初稿.json'), []
    by_id = {x['id']: x for x in draft}
    for change in read(BATCHES / f'{name}-审稿.json'):
        target = by_id.get(change['id'])
        if target is None or not change['new'] or set(change['new']) - set(target) - {'blank', 'others', 'order', 'note'}:
            unknown.append((change['id'], sorted(change['new'])))
        else:
            target.update(change['new'])
    if unknown:
        sys.exit(f'PROBLEM {name} review does not match the draft: {unknown}')
    return draft


def revise(name):
    path, backup = BATCHES / f'{name}-初稿.json', BATCHES / f'{name}-初稿-审前.json'
    draft = revised(name)
    if not backup.exists():
        backup.write_bytes(path.read_bytes())
    save(path, draft)
    return check(name)


def check(name, draft=None):
    import 组装
    import 难度
    from pinyin_style import tidy_line
    listed, draft = read(BATCHES / f'{name}-清单.json'), draft or read(BATCHES / f'{name}-初稿.json')
    bad, warn, costs = [], [], []
    if [x['id'] for x in listed] != [x['id'] for x in draft]:
        bad.append(('ids differ from the list', sorted({x['id'] for x in listed} ^ {x['id'] for x in draft})[:8]))
    by_id = {x['id']: x for x in listed}

    def clean(where, s, english, limit, spare=1, keep=()):
        """中文句子和英文的共同要求"""
        if run := 教材重合.same(s):
            bad.append((where, 'same as a textbook', run, s))
        if re.search(r'[\'"]', english) or re.search(r'[,.?!;:"\']', s):
            bad.append((where, 'straight quotes or half-width punctuation', s, english))
        too = [t for t in 组装.above(难度.words(s, keep), limit, keep[0] if keep else '') if t not in keep]
        if any(难度.LEVEL.get(t, 9) > limit + 1 for t in too) or len(too) > spare:
            bad.append((where, 'words above level', too, s))
        elif too:
            warn.append((where, 'one word above level', too, s))

    if name.startswith('例'):
        used = sentences_in_use({x['old']['sentence'] for p in BATCHES.glob('例*-清单.json') for x in read(p)})
        for x in draft:
            src = by_id.get(x['id'])
            if src is None:
                continue
            word, s, level = src['word'], x['sentence'], src['level'] or 4
            tokens = spelled(x['pinyin'])
            if ''.join(t[0] for t in tokens) != han(s) or re.sub(r'\s', '', re.sub(r'/\S+', '', x['pinyin'])) != re.sub(r'\s', '', s):
                bad.append((word, 'pinyin line does not spell the sentence', s, x['pinyin']))
            times = 2 if word in PAIRED else 1
            if [t[0] for t in tokens].count(word) != times or s.count(word) != times:
                bad.append((word, 'the word must appear once, as its own token', s, x['pinyin']))
            if tidy_line(x['pinyin']) != x['pinyin']:
                warn.append((word, 'pinyin style', x['pinyin'], '->', tidy_line(x['pinyin'])))
            low, high = SIZE[level]
            if not low <= len(han(s)) <= high:
                bad.append((word, 'length', len(han(s)), 'want', (low, high), s))
            if s[-1] not in '。？！':
                bad.append((word, 'no final punctuation', s))
            clean(word, s, x['english'], max(2, min(level, 3)), keep=(word,))
            cost, old = 难度.measure(s, (word,))[0], 难度.measure(src['old']['sentence'], (word,))[0]
            costs.append((cost, old))
            if level > 2 and cost > 难度.LIMIT[level]:
                bad.append((word, 'too complex', cost, 'limit', 难度.LIMIT[level], s))
            for who, other in used:
                if (who, other) != (word, s) and difflib.SequenceMatcher(None, han(other), han(s), autojunk=False).ratio() >= .72:
                    warn.append((word, 'close to a sentence of', who, other, '|', s))
            if src.get('fill'):
                blank = x.get('blank')
                if not blank or blank not in word or s.replace(word, '', 1).count(blank):
                    bad.append((word, 'blank must be a character of the word and not appear elsewhere', blank, s))
                if level > 2 and not isinstance(x.get('others'), list):
                    bad.append((word, 'others: which other characters fit the blank', s))
            if src.get('order'):
                order = x.get('order')
                if order is None:
                    if src['order']['needed']:
                        bad.append((word, 'needs an ordering question', s))
                elif any(re.sub(r'\s', '', o) != re.sub(r'\s', '', s) and sorted(o.split()) != sorted(order[0].split()) for o in order) or re.sub(r'\s', '', order[0]) != s or not 3 <= len(order[0].split()) <= 6:
                    bad.append((word, 'tiles do not spell the sentence', order))
    else:
        for x in draft:
            src = by_id.get(x['id'])
            if src is None:
                continue
            pair, words = x['id'].split('|')[1], (src['word1'], src['word2'])
            level = max(2, min(max(src['level1'] or 2, src['level2'] or 1), 3))
            if sorted(q['at'] for q in x['questions']) != sorted(src['replace_questions']):
                bad.append((pair, 'questions to replace', src['replace_questions'], 'got', [q['at'] for q in x['questions']]))
            for q in x['questions']:
                if q['stem'].count('( )') != 1 or q['answer'] not in words or not q.get('explanation'):
                    bad.append((pair, 'question needs one ( ), an answer from the pair and an explanation', q))
                    continue
                whole, was = q['stem'].replace('( )', q['answer']).replace(' ', ''), next(o for o in src['questions'] if o['at'] == q['at'])
                clean(pair, whole, q['explanation'] + q.get('translation', ''), level, spare=2, keep=words)
                if q['answer'] != was['correct_answer']:
                    bad.append((pair, 'keep the answer of the old question, so each word stays the answer as often', was['correct_answer'], q['stem']))
                if not 5 <= len(han(whole)) <= 22:
                    bad.append((pair, 'length', len(han(whole)), whole))
                shown = [han(t) for key in ('reason', 'difference', 'examples', 'tips') for t in re.findall(r'[一-鿿，、：“”]+', src[key])] + [han(n['to']) for n in x['notes']]
                if parts := [c for c in re.split(r'[，。？！：]', whole) if len(han(c)) >= 5 and any(han(c) in t for t in shown)]:
                    bad.append((pair, 'the explanation above already shows this', parts, whole))
                for o in src['questions']:
                    if o['at'] not in src['replace_questions'] and difflib.SequenceMatcher(None, han(filled(o)), han(whole), autojunk=False).ratio() >= .6:
                        warn.append((pair, 'close to another question', filled(o), '|', whole))
                if was.get('reading'):
                    if ''.join(t[0] for t in spelled(q.get('reading', ''))) != han(whole) or not q.get('translation'):
                        bad.append((pair, 'reading and translation needed; reading must spell the sentence', whole, q.get('reading')))
            if sorted(n['old'] for n in x['notes']) != sorted(n['text'] for n in src['replace_notes']):
                bad.append((pair, 'notes to replace', [n['text'] for n in src['replace_notes']], 'got', [n['old'] for n in x['notes']]))
            for note in x['notes']:
                field = src[note['field']]
                if note['from'] not in field or note['old'] not in note['from']:
                    bad.append((pair, 'notes: "from" must be copied from the field and contain the old sentence', note['from'][:60]))
                for text in re.findall(r'[一-鿿，、：“”。？！]+', note['to']):
                    if len(han(text)) >= 5:
                        clean(pair, text, '', level, spare=2, keep=words)
                if re.search(r"(?<=[A-Za-z])'|\"", note['to']) and not re.search(r"(?<=[A-Za-z])'|\"", field):
                    warn.append((pair, 'straight quotes while the rest is curly', note['to'][:60]))
    for row in bad:
        print('PROBLEM', name, *row)
    for row in warn:
        print('WARN', name, *row)
    middle = lambda values: sorted(values)[len(values) // 2] if values else '-'
    print(name, len(draft), 'items', len(bad), 'problems', len(warn), 'warnings', '| complexity median', middle([a for a, _ in costs]), 'was', middle([b for _, b in costs]))
    return len(bad)


def paper(name):
    draft, listed = read(BATCHES / f'{name}-初稿.json'), {x['id']: x for x in read(BATCHES / f'{name}-清单.json')}
    rand, rows = random.Random(name), []
    for x in draft:
        src = listed[x['id']]
        if name.startswith('例'):
            rows.append(('F', x['sentence'].replace(src['word'], '＿' * len(src['word'])), src['word']))
            if src.get('fill'):
                blank, at = x['blank'], x['sentence'].index(src['word']) + src['word'].index(x['blank'])
                chars = next(w for w in materials()[x['id'].split('|')[0]]['words'] if w['hanzi'] == src['word'])['characters']
                tip = toned(next(c['pinyin'] for c in chars if c['character'] == blank)) if (src['level'] or 4) < 3 else tip_for(src['word'], chars, blank, x['others'])
                rows.append(('C', f"{x['sentence'][:at]} ( {tip} ) {x['sentence'][at + 1:]}" + (f"   [{x['english']}]" if (src['level'] or 4) < 3 else ''), blank))
        else:
            rows += [('P', f"{q['stem']}   {' / '.join(rand.sample([src['word1'], src['word2']], 2))}", q['answer']) for q in x['questions']]
    rand.shuffle(rows)
    rows.sort(key=lambda row: row[0])
    titles = {'F': '遮住的词是什么（先写最先想到的，再写别的可能）', 'C': '填一个字（写出所有能填的字；括号里有字母的，是那个字的拼音或拼音开头）', 'P': '两个词选哪个（两个都说得通就都写）'}
    numbered = [(i, *row) for i, row in enumerate(rows, 1)]
    for part, kinds in (('1', 'FP'), ('2', 'C')):
        lines = [line for kind in kinds for line in [f'\n## {titles[kind]}\n', *(f'{i}. {face}' for i, k, face, _ in numbered if k == kind)] if any(k == kind for _, k, _, _ in numbered)]
        if lines:
            (BATCHES / f'{name}-卷{part}.md').write_text('\n'.join(lines).strip() + '\n', encoding='utf-8')
    save(BATCHES / f'{name}-答案.json', {str(i): [k, answer, face] for i, k, face, answer in numbered})
    print(name, len(rows), 'questions')


def judge(name):
    key, mine, tally = read(BATCHES / f'{name}-答案.json'), read(BATCHES / f'{name}-作答.json'), {}
    for number, (kind, answer, face) in key.items():
        got = mine.get(number) or []
        got = [got] if isinstance(got, str) else got
        first, ok = bool(got) and got[0] == answer, got == [answer] or kind == 'F' and bool(got) and got[0] == answer
        a, b, c = tally.get(kind, (0, 0, 0))
        tally[kind] = (a + ok, b + 1, c + (not ok and answer in got))
        if not ok:
            print(name, kind, number, face, '| key', answer, '| wrote', got, '' if first else '(not first)')
    print(name, '  '.join(f'{k}: {a}/{b}, {c} more had it among others' for k, (a, b, c) in tally.items()))


def apply():
    books, tier = materials(), levels()
    order, done = orders(), {'sentences': 0, 'fills': 0, 'orders': 0, 'questions': 0, 'notes': 0}
    for path in sorted(BATCHES.glob('例*-初稿.json')):
        listed = {x['id']: x for x in read(path.with_name(path.name.replace('初稿', '清单')))}
        for x in read(path):
            file, word, at = x['id'].split('|')
            src, w = listed[x['id']], next(w for w in books[file]['words'] if w['hanzi'] == word)
            old = src['old']['sentence']
            new = {'sentence': x['sentence'], 'pinyin': x['pinyin'], 'translation': x['english'], 'book': S, 'hsk4_6_words': [t for t, _ in spelled(x['pinyin']) if t != word and tier.get(t) == 4]}
            assert w['examples'][int(at)]['sentence'] == old, x['id']
            w['examples'][int(at)] = new
            for sense in w.get('senses', []):
                if sense.get('example', {}).get('sentence') == old:
                    sense['example'] = dict(new)
                if 'examples' in sense:
                    sense['examples'] = [dict(new) if e['sentence'] == old else e for e in sense['examples']]
            for q in w['exercises']:
                if q['question_type'] == 'fill_word' and han(filled(q)) == han(old):
                    blank, spot = x['blank'], x['sentence'].index(word) + word.index(x['blank'])
                    tip = toned(next(c['pinyin'] for c in w['characters'] if c['character'] == blank)) if (src['level'] or 4) < 3 else tip_for(word, w['characters'], blank, x['others'])
                    q['stem'] = f"{x['sentence'][:spot]} ( {tip} ) {x['sentence'][spot + 1:]}".replace('(  )', '( )').strip()
                    if q['correct_answer'] != blank:
                        q['correct_answer'], q['options'] = blank, []
                    q.pop('hint', None)
                    if tip:
                        q['hint'] = tip
                    done['fills'] += 1
            if src.get('order'):
                tiles = x.get('order')
                order[word]['order'] = tiles and {'sentence': x['sentence'], 'translation': x['english'], 'tiles': tiles[0].split(), 'accept': [o.split() for o in tiles[1:]]}
                done['orders'] += 1
            done['sentences'] += 1
    for path in sorted(BATCHES.glob('辨*-初稿.json')):
        for x in read(path):
            file, pair = x['id'].split('|')
            p = next(p for p in books[file]['confusable_pairs'] if f"{p['word1']}/{p['word2']}" == pair)
            straight = not re.search('[“”’]', p['reason'] + p['difference'])   # 早先的词对讲解用直引号，同一对里不混着
            for q in x['questions']:
                was = p['questions'][q['at']]
                if straight:
                    q['explanation'] = q['explanation'].translate({ord('“'): '"', ord('”'): '"', ord('’'): "'"})
                p['questions'][q['at']] = {**{k: v for k, v in was.items() if k not in ('audio', 'reading', 'translation')}, 'stem': q['stem'], 'correct_answer': q['answer'], 'explanation': q['explanation'],
                                           **({k: q[k] for k in ('reading', 'translation') if was.get(k) or q.get(k)})}
                done['questions'] += 1
            for note in x['notes']:
                assert p[note['field']].count(note['from']) >= 1, (pair, note['from'])
                p[note['field']] = p[note['field']].replace(note['from'], note['to'])
                done['notes'] += 1
    for x in read(HERE / '总审改动.json'):   # 各批以外的：讲解里剩下的教材片段、旧题的毛病；最后套
        file, pair = x['id'].split('|')
        p = next(p for p in books[file]['confusable_pairs'] if f"{p['word1']}/{p['word2']}" == pair)
        if 'field' in x:
            assert p[x['field']].count(x['from']) == 1, x
            p[x['field']] = p[x['field']].replace(x['from'], x['to'])
        else:
            q = p['questions'][x['at']]
            assert x['answer'] == q['correct_answer'] and not q.get('reading') and not 教材重合.same(x['stem'].replace('( )', x['answer'])), x
            q.update(stem=x['stem'], explanation=x['explanation'])
    find = lambda file, word: next(w for w in books[file]['words'] if w['hanzi'] == word)
    a, b = find('hsk4/第33批.json', '够')['senses']   # 两个意思下面的例句原来挂反了
    a['example'], b['example'] = b['example'], a['example']
    for w in (w for data in books.values() for w in data['words'] if w['hanzi'] == '约会'):   # 搭配和例句都是谈恋爱的约会，释义只写了安排见面
        was, w['definition'] = w['definition'], 'v. to go on a date; to make an appointment'
        for q in w['exercises']:
            if q['question_type'] == 'definition':
                assert q['stem'] in was, q
                q['stem'] = 'to go on a date; to make an appointment'
    find('hsk4/第43批.json', '到底')['senses'][0]['definition'] = '(in questions) on earth; exactly'
    for path in sorted(BATCHES.glob('辨*-清单.json')):   # 换掉的教材句，有没有半句还留在讲解里
        for src in read(path):
            file, pair = src['id'].split('|')
            p = next(p for p in books[file]['confusable_pairs'] if f"{p['word1']}/{p['word2']}" == pair)
            gone = [n['text'] for n in src['replace_notes']] + [filled(q) for q in src['questions'] if q['at'] in src['replace_questions']]
            for part in sorted({han(c) for t in gone for c in re.split('[，。？！；：]', t) if len(han(c)) >= 5}):
                for key in ('reason', 'difference', 'examples', 'tips'):
                    for line in p[key].split('\n'):
                        if part in han(line):
                            print('LEFT', src['id'], key, part, '|', line)
    for file, data in books.items():
        (HERE / '成品' / file).parent.mkdir(parents=True, exist_ok=True)
        save(HERE / '成品' / file, data)
    save(HERE / '成品' / 'hsk12' / '题型素材.json', order)
    print(done)


def record(run):
    import tts
    from step8_audio import AUDIO, Generator, billable, sentence_tokens
    made, gen, count = HERE / '成品', Generator(), 0
    for path in sorted(made.glob('hsk*/*.json')):
        if path.name == '题型素材.json':
            continue
        data = read(path)
        for w in data['words']:
            rows = [*w['examples'], *(e for s in w.get('senses', []) for e in [*s.get('examples', []), *([s['example']] if s.get('example') else [])])]
            for e in rows:
                if e['book'] == S and not (e.get('audio') and (AUDIO / e['audio'].rsplit('/', 1)[1]).exists()):   # 有地址、文件还没录的也算
                    e['audio'] = gen.add(sentence_tokens(e['sentence'], e['pinyin']))
                    count += 1
        save(path, data)
    todo = {n: d for n, d in gen.jobs.items() if not (AUDIO / n).exists()}
    print('entries', count, 'files', len(gen.jobs), 'to record', len(todo), 'billable characters', sum(map(billable, todo.values())), 'minutes at free pace', round(len(todo) * tts.MIN_INTERVAL / 60))
    if run:
        gen.run()


if __name__ == '__main__':
    what, names = sys.argv[1], sys.argv[2:]
    if what == '出清单':
        make()
    elif what == '套':
        apply()
    elif what == '录音':
        record('--audio' in names)
    else:
        run = {'查': check, '卷': paper, '判': judge, '试改': lambda name: check(name, revised(name)), '改': revise}[what]
        sys.exit(1 if sum(run(name) or 0 for name in names) else 0)
