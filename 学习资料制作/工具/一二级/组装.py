"""把简写的 初稿.json 展开成导入用的素材，并逐条核对。格式见 写作规范.md。

python3 组装.py [--check] 第01批 [第02批 …]      # --check 只核对、不写文件；否则写出 批次/第NN批/素材.json、题型素材.json；PROBLEM 必须改（退出码 1），WARN 是提醒：能换就换，换了更差就留着
"""
import csv
import difflib
import glob
import json
import math
import re
import sys
import unicodedata
from pathlib import Path

CODE = Path(__file__).resolve().parent; HERE = CODE.parents[1] / '2_加工结果/一二级'
ROOT = HERE.parents[2]
sys.path.insert(0, str(ROOT / 'scripts'))
S = 'Claude 编写'
SHAPE_ONLY = {'这边', '意思', '没意思'}  # 缺有意思的那块时，旁边的字里就有它，只好缺「只是字形」的一块
POS = ('n.', 'v.', 'adj.', 'adv.', 'pron.', 'num.', 'measure word', 'part.', 'prep.', 'conj.', 'modal verb', 'interj.', 'suffix', 'prefix', 'phrase')
PUNCT = '，。？！、：；“”'
# 不出补部件的字：两块共用一笔分不开（里果桌），或者有一块只有一笔，缺了大的那块只剩一点（本系候太正夫天百），或者缺的是生僻的偏旁、几个字都一样（左右）
NO_PART = set('里果桌本系候太正夫天百左右')
ALLOWED = set('没') | {'点儿'}  # 词表里没有、但一二级教材天天用的
SURNAMES = set('王李张')  # 只能跟称呼：王先生、李老师
PART_OF_WORDS = {'边', '前', '后'}  # 大纲里单列，平时多在「前边、三天前」这类说法里
TWICE = {'有的'}  # 有的……有的……
FEW_WORDS_FROM = 60  # 排在很前面的词，学过的词太少，按学过 60 个算


def han(s):
    return ''.join(re.findall(r'[\u4e00-\u9fff]', s))


def load():
    order = list(csv.DictReader(open(HERE / '词序.csv', encoding='utf-8-sig')))
    level = {r['词']: int(r['级别']) for r in order}
    place = {r['词']: int(r['序']) for r in order}
    readings = {}
    for r in csv.DictReader(open(HERE / '新大纲词表-第三方整理.csv', encoding='utf-8-sig')):
        readings.setdefault(han(r['hanzi']), set()).add(r['pinyin'])
    hand = json.loads((HERE / '书写字-一二级100字.json').read_text())
    hand = set(''.join(hand) if isinstance(hand, list) else ''.join(hand.values()) if isinstance(hand, dict) else hand)
    parts = json.loads((HERE / '部件/部件-371字.json').read_text())
    books = {}
    for f in glob.glob(str(ROOT / '学习资料制作/1_源数据/教材语料/一二级/*课文语料.txt')):
        name = Path(f).name[:-len(' 课文语料.txt')]
        for line in open(f, encoding='utf-8'):
            for x in re.split(r'[。？！]', re.sub(r'^[^：，。？！]{1,8}：', '', line)):
                if len(han(x)) > 3:
                    books.setdefault(han(x), name)
    graded = {c['text'] for v in json.loads((HERE / '搭配候选.json').read_text()).values() for c in v if c['source'] == '分级阅读库'}
    return level, place, readings, hand, parts, books, graded


def plain(p):
    """比读音用：去掉声调、空格、隔音符号、大小写"""
    p = ''.join(c for c in unicodedata.normalize('NFD', p.lower()) if c not in '\u0300\u0301\u0304\u030c')
    return re.sub(r"[\s'’·\-/（）()]", '', unicodedata.normalize('NFC', p))


def same_reading(mine, book):
    """读音和大纲一样；大纲标了声调、我们写成轻声的（xuésheng）也算"""
    if '/' in book:
        return any(same_reading(mine, b) for b in book.split('/'))
    a, b = (re.sub(r"[\s'’·\-/（）()]", '', unicodedata.normalize('NFD', x.lower())) for x in (mine, book))
    i = 0
    for c in b:
        if i < len(a) and a[i] == c:
            i += 1
        elif c not in '\u0300\u0301\u0304\u030c':
            return False
    return i == len(a)


LEVEL, PLACE, READINGS, HAND, PARTS, BOOKS, GRADED = None, None, None, None, None, None, None
CHECK = False
CLOSE = 0.8  # 和别的例句像到这个程度就提醒
OTHERS = {}  # 别的批次和样品的例句：汉字 → 用在哪个词


def fits(text, limit):
    """能切成一串不高于 limit 级的词"""
    text = re.sub('[%s](?=先生|老师|女士|医生)' % ''.join(SURNAMES), '', text)
    known = lambda w: w in ALLOWED or LEVEL.get(w, 9) <= limit
    return not text or text in SURNAMES or any(known(text[:n]) and fits(text[n:], limit) for n in range(len(text), 0, -1))


def words_in(text):
    out, i = [], 0
    while i < len(text):
        n = next((n for n in range(min(5, len(text) - i), 0, -1) if text[i:i + n] in LEVEL), 1)
        out.append(text[i:i + n])
        i += n
    return out


def useful(c):
    """拆得开，而且有一块表意或表音：能出补部件题"""
    return c not in NO_PART and len(PARTS[c]['parts']) > 1 and any(p['role'] != 'shape' for p in PARTS[c]['parts'])


def reading_in(sentence_pinyin, word, chars, at):
    """这个词的第 at 个字在句子里怎么读（不客气 的 不 读 bú，外边 的 边 读轻声）；对不上时用单字的读音"""
    token = next((t.split('/')[1] for t in re.findall(r'\S+/\S+', sentence_pinyin) if t.split('/')[0] == word), '')
    s, k = unicodedata.normalize('NFD', re.sub(r"[\s'’]", '', token.lower())), 0
    for i, (_, py, _) in enumerate(chars):
        base, start = plain(py), k
        n = 0
        while k < len(s) and (n < len(base) or s[k] in '\u0300\u0301\u0304\u030c'):
            if s[k] not in '\u0300\u0301\u0304\u030c':
                n += 1 if s[k] != '\u0308' else 0
            k += 1
        piece = unicodedata.normalize('NFC', s[start:k])
        if plain(piece) != base:
            return chars[at][1]
        if i == at:
            return piece
    return chars[at][1]


def build(d, bad, warn):
    w = d['w']
    lv, at = LEVEL[w], PLACE[w]
    say = lambda *a: bad.append((w, *a))
    hint = lambda *a: warn.append((w, *a))
    # 意思
    senses = d['def'].split(' | ')
    if len(senses) > 2:
        say('more than 2 senses')
    for s in senses:
        if not s.startswith(POS):
            say('no part of speech', s)
        if s.startswith('measure word') and not s.startswith(('measure word for ', 'measure word: ')):
            say('measure word needs "for …" (what it counts) or ": …" (what it means)', s)
    if not any(same_reading(d['py'], r) for r in READINGS[w]):
        say('pinyin not in syllabus', d['py'], READINGS[w])
    if ''.join(c[0] for c in d['ch']) != w:
        say('characters do not spell the word')
    if '儿' not in w and plain(''.join(c[1] for c in d['ch'])) != plain(d['py']):
        say('character pinyin does not match word pinyin')
    # 搭配
    n = len(senses)
    if d['col'] and len(d['col']) != (2 if n == 1 else n):
        say('number of phrases', len(d['col']), 'senses', n)
    for text, english in d['col']:
        if w not in text.split() or len(text.split()) < 2:
            say('phrase needs a space around the word', text)
        if not all(fits(t, 2) for t in text.split()):
            say('phrase above level', text)
        elif not all(fits(t, lv) for t in text.split()):
            hint('level 1 phrase uses a level 2 word', text)
        if not english.strip():
            say('phrase without English', text)
    # 例句
    low = 2 if not d['col'] and n == 1 else n
    if not low <= len(d['ex']) <= max(low, 2):
        say('number of sentences', len(d['ex']), 'want', low)
    for sentence, pinyin, english, book in d['ex']:
        tokens = [t.split('/') for t in re.findall(r'[\u4e00-\u9fff]+/\S+', pinyin)]
        if ''.join(t[0] for t in tokens) != han(sentence):
            say('pinyin line does not spell the sentence', sentence, pinyin)
        if re.sub(r'\s', '', re.sub(r'/\S+', '', pinyin)) != re.sub(r'\s', '', sentence):
            say('punctuation differs', sentence, pinyin)
        if sentence[-1] not in '。？！' or not english.strip():
            say('ending or English missing', sentence)
        size = len(han(sentence))
        if not ((4 <= size <= 10) if lv == 1 else (6 <= size <= 15)):
            say('length', size, sentence)
        if not all(fits(t[0], 2) for t in tokens):
            say('sentence above level', [t[0] for t in tokens if not fits(t[0], 2)], sentence)
        elif not all(fits(t[0], lv) for t in tokens):
            hint('level 1 sentence uses level 2 words', [t[0] for t in tokens if not fits(t[0], lv)], sentence)
        alone = sum(t[0] == w for t in tokens)
        if w in PART_OF_WORDS and sentence.count(w) == 1:
            alone = 1
        if alone != 1 and not (w in TWICE and alone == 2):
            say('word is a separate token', alone, 'times', sentence)
        elif sentence.count(w) != alone:
            say('word also hides inside another word', sentence)
        same = [x for x in OTHERS.get('all', {}).get(han(sentence), []) if x != w]
        if same:
            say('same sentence already used for', same, sentence)
        for other, used in OTHERS.get('all', {}).items():
            if w not in used and min(len(other), size) >= 4 and difflib.SequenceMatcher(None, other, han(sentence)).ratio() >= CLOSE:
                hint('very close to a sentence of', used, other, '|', sentence)
        later = {x for x in words_in(han(sentence)) if x != w and PLACE.get(x, 0) > max(at, 32) + 30}
        if len(later) > 2:
            hint('more than 2 words learned much later', sorted(later), sentence)
        source = BOOKS.get(han(sentence))
        if source and not book:
            say('same as textbook', source, sentence)
        if book and book not in BOOKS.values():
            say('unknown book', book)
        if book and not source and not all(han(x) in BOOKS for x in re.split(r'[。？！]', sentence) if len(han(x)) > 3):
            say('not found in textbooks', sentence)
    # 选择题
    def options(kind, right, others):
        if len({right, *others}) != 4:
            say(kind, 'needs 3 different distractors', others)
        for o in others:
            if not fits(o, 2):
                say(kind, 'distractor above level', o)
            elif PLACE.get(o, 0) > max(at, FEW_WORDS_FROM) + 120:
                hint(kind, 'distractor learned much later', o)
        return sorted([right, *others])
    first = senses[0]
    stem = first if first.startswith('measure word') else re.sub(r'^(%s)\s*' % '|'.join(re.escape(p) for p in sorted(POS, key=len, reverse=True)), '', first)
    exercises = [dict(question_type='definition', stem=stem, options=options('definition', w, d['qdef']), correct_answer=w)]
    if len(d['qcol']) != len(d['col']):
        say('qcol count')
    for (text, _), others in zip(d['col'], d['qcol']):
        exercises.append(dict(question_type='collocation', stem=' '.join('( )' if t == w else t for t in text.split()), options=options('phrase ' + text, w, others), correct_answer=w))
    k, ch = d['fill']
    sentence, char_pinyin = d['ex'][k][0], next((c[1] for c in d['ch'] if c[0] == ch), None)
    if ch not in w or not char_pinyin:
        say('fill character', ch)
    if any(c in HAND for c in w) and ch not in HAND:
        hint('another character of this word is on the must-write list', ch)
    spot = sentence.index(w) + w.index(ch)
    twin = len(w) == 2 and w[0] == w[1]  # 哥哥：两个字一起空（页面处理）
    if ch in sentence.replace(w, '', 1) or (not twin and w.count(ch) > 1):
        say('the answer is visible elsewhere in the sentence', ch, sentence)
    char_pinyin = reading_in(d['ex'][k][1], w, d['ch'], w.index(ch))
    exercises.append(dict(question_type='fill_word', stem=f'{sentence[:spot]} ( {char_pinyin} ) {sentence[spot + 1:]}'.strip(), options=[], correct_answer=ch, hint=char_pinyin))
    # 补部件、连词成句
    extra = dict(glyph=dict(char=ch, mode='write' if ch in HAND or not useful(ch) else 'part'))
    if d.get('part'):
        c, missing, *others = d['part']
        ps = PARTS[c]['parts']
        if c in NO_PART:
            say('this character cannot be taken apart', c)
        elif c not in w or missing >= len(ps):
            say('part character', c, missing)
        else:
            # 旁边的字里就有缺的那块，等于把答案写在题面上（「孩子」缺「子」）；叠字词两个字一起空，不算
            if any(o != c and (o == ps[missing]['part'] or ps[missing]['part'] in [q['part'] for q in PARTS.get(o, {}).get('parts', [])]) for o in w):
                say('the next character shows the missing part', c, ps[missing]['part'])
            if ps[missing]['role'] not in ('meaning', 'sound', 'old sound') and w not in SHAPE_ONLY:
                say('missing part teaches nothing', c, ps[missing])
            if len({ps[missing]['part'], *others}) != 4:
                say('part options', others)
            extra['part'] = dict(char=c, missing=missing, answer=ps[missing]['part'], options=sorted([ps[missing]['part'], *others]))
    if extra['glyph']['mode'] == 'part' and extra.get('part', {}).get('char') != ch:
        say('needs a part question for', ch)
    if d.get('order'):
        k, tiles, *accept = d['order']
        tiles, accept = tiles.split(), [a.split() for a in accept]
        if ''.join(tiles) != d['ex'][k][0] or not 3 <= len(tiles) <= 6:
            say('order tiles', tiles)
        if any(sorted(a) != sorted(tiles) or a == tiles for a in accept) or len(accept) > 5:
            say('order accept', accept)
        if 1 + len(accept) == math.factorial(len(tiles) - 1):
            say('every order is right, nothing to test', tiles)
        if re.search('[。？！].', d['ex'][k][0]):
            hint('order question on two sentences: can they swap?', d['ex'][k][0])
        extra['order'] = dict(sentence=d['ex'][k][0], translation=d['ex'][k][2], tiles=tiles, accept=accept)
    # 展开
    examples = [dict(sentence=a, pinyin=b, translation=c, book=book or S, hsk4_6_words=[]) for a, b, c, book in d['ex']]
    collocations = [dict(collocation=a, translation=b, source='分级阅读库' if a in GRADED else S) for a, b in d['col']]
    split = []
    for i, s in enumerate(senses):
        tag = next((p for p in sorted(POS, key=len, reverse=True) if s.startswith(p)), '')
        part = lambda items: items if n == 1 else items[i:i + 1]
        split.append(dict(pos=tag, definition=s[len(tag):].strip(), examples=part(examples), collocations=part(collocations)))
    word = dict(hanzi=w, pinyin=d['py'], definition=d['def'], characters=[dict(character=a, pinyin=b, definition=c) for a, b, c in d['ch']],
                collocations=collocations, examples=examples, exercises=exercises, hsk_level=lv, order=at, senses=split, note=d.get('note', ''))
    return word, extra


def main(names):
    global LEVEL, PLACE, READINGS, HAND, PARTS, BOOKS, GRADED
    LEVEL, PLACE, READINGS, HAND, PARTS, BOOKS, GRADED = load()
    total = 0
    drafts = {p.parent.name: json.loads(p.read_text())['words'] for p in sorted((HERE / '批次').glob('*/初稿.json'))}
    for name in names:
        OTHERS['all'] = {}
        for d in (d for ds in drafts.values() for d in ds):
            for e in d['ex']:
                OTHERS['all'].setdefault(han(e[0]), []).append(d['w'])
        folder = HERE / '批次' / name
        words, extras, bad, warn = [], {}, [], []
        want = [w['hanzi'] for w in json.loads((folder / '备料.json').read_text())['words']]
        draft = json.loads((folder / '初稿.json').read_text())['words']
        if [d['w'] for d in draft] != want:
            bad.append(('batch', 'missing', sorted(set(want) - {d['w'] for d in draft}), 'extra', sorted({d['w'] for d in draft} - set(want)), 'or order differs'))
        for d in draft:
            try:
                word, extra = build(d, bad, warn)
            except (KeyError, ValueError, IndexError, TypeError) as e:
                bad.append((d.get('w'), 'cannot build', type(e).__name__, str(e)))
                continue
            words.append(word)
            extras[d['w']] = extra
        if not CHECK:
            (folder / '素材.json').write_text(json.dumps(dict(batch=name, status='待审', words=words, confusable_pairs=[]), ensure_ascii=False, indent=1))
            (folder / '题型素材.json').write_text(json.dumps(extras, ensure_ascii=False, indent=1))
        for b in bad:
            print('PROBLEM', name, *b)
        for b in warn:
            print('WARN', name, *b)
        print(name, len(words), 'words', len(bad), 'problems', len(warn), 'warnings; from textbooks', sum(e['book'] != S for w in words for e in w['examples']),
              'of', sum(len(w['examples']) for w in words), 'sentences; notes', sum(bool(w['note']) for w in words))
        total += len(bad)
    return 1 if total else 0


if __name__ == '__main__':
    CHECK = '--check' in sys.argv
    sys.exit(main([a for a in sys.argv[1:] if a != '--check']))
