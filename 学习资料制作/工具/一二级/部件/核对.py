# 核对 部件-371字.json 和 表意部件表.csv。用法：python3 核对.py；没有问题时最后一行是 "0 problems"
import csv, json, pathlib, re, unicodedata
CODE = pathlib.Path(__file__).resolve().parent; HERE = CODE.parents[2] / '2_加工结果/一二级/部件'; BASE = HERE.parent
DATA = json.loads((HERE / '部件-371字.json').read_text()); REF = json.loads((BASE / '字源参考-维基词典.json').read_text()); PILOT = json.loads((BASE / '试做/部件.json').read_text())
MM = {r['character']: r for r in map(json.loads, open(BASE / '汉字拆分-makemeahanzi.txt', encoding='utf-8'))}
TABLE = list(csv.DictReader(open(HERE / '表意部件表.csv', encoding='utf-8-sig')))
bad = []; P = lambda *a: bad.append(' '.join(map(str, a)))

# ---- 部件是不是这个字里真有的 ----
# 开源拆分数据逐层拆开能找到就算有；找不到的部件必须在这里逐个写明理由
SAME = {'月': '⺼'}                                       # 开源数据里的另一种编码
NOT_IN_MM = {('左', '𠂇'): '开源数据记作？', ('右', '𠂇'): '开源数据记作？', ('有', '𠂇'): '开源数据记作？', ('友', '𠂇'): '开源数据记作？',
             ('候', '侯'): '开源数据拆成亻矦，按今形是「侯」多一竖', ('候', '丨'): '同上', ('医', '匚'): '开源数据写成匸，规范字形是匚',
             ('场', '𠃓'): '开源数据误作「勿」，多一笔', ('经', '𢀖'): '开源数据只拆出「工」', ('旁', '冖'): '开源数据误作「立」，少一笔', ('往', '主'): '开源数据拆成？加王，今形就是「主」', ('介', '丿'): '开源数据记作？', ('介', '丨'): '开源数据记作？'}
# 部件笔画加起来和整字对不上的，必须在这里写明原因
STROKE_OK = {'第': '「弟」省去上面两点', '果': '田、木共用一竖', '里': '田、土共用一竖', '桌': '「卓」下面的十和「木」合并', '步': '下半是反写的止，没有单独的字，只列上半', '舞': '上半是「無」省四点，没有单独的字，只列下半'}
STROKES = {'𠂇': 2, '𢀖': 5, '𠃓': 3}                      # 开源数据里没有的字形
def inside(c, seen=None):
    seen = set() if seen is None else seen
    for x in MM.get(c, {}).get('decomposition', ''):
        if x not in seen and not '⿰' <= x <= '⿻' and x != '？': seen.add(x); inside(x, seen)
    return seen
strokes = lambda c: STROKES.get(c) or len(MM[c]['matches'])

# ---- 拼音 ----
INI = 'zh ch sh b p m f d t n l g k h j q x r z c s y w'.split()
FIN = 'a o e ê i u ü ai ei ui ao ou iu ie üe ue er an en in un ün ang eng ing ong ia iao ian iang iong ua uo uai uan uang ueng'.split()
MARK = '[\u0300\u0301\u0304\u030c]'
plain = lambda s: unicodedata.normalize('NFC', re.sub(MARK, '', unicodedata.normalize('NFD', s)))
def split(s):
    s = plain(s); i = next((x for x in INI if s.startswith(x)), ''); return i, s[len(i):]
def pinyin_ok(s, neutral=False):
    n = len(re.findall(MARK, unicodedata.normalize('NFD', s)))
    return s == unicodedata.normalize('NFC', s) and (n == 1 or neutral and n == 0) and split(s)[1] in FIN
def rhyme(s):                                           # 按实际读音归韵，不按拼写：yan/jian 的 an 读得像 en，和 lan 不押韵；yuan/xuan 自成一韵；ong 和 eng 不同
    i, f = split(s)
    if i in ('zh', 'ch', 'sh', 'r', 'z', 'c', 's') and f == 'i': return 'ï'
    if i in ('j', 'q', 'x', 'y') and f.startswith('u'): f = 'ü' + f[1:]
    if i == 'y': f = {'an': 'ian', 'e': 'ie', 'ong': 'iong'}.get(f, f)
    return {'ia': 'a', 'ua': 'a', 'uo': 'o', 'ie': 'ê', 'üe': 'ê', 'uai': 'ai', 'ui': 'ei', 'iao': 'ao', 'iu': 'ou', 'uan': 'an', 'un': 'en',
            'iang': 'ang', 'uang': 'ang', 'iong': 'ong'}.get(f, f)
def alike(a, b):                                        # sound 的标准：学习者听得出来像
    x, y = rhyme(a), rhyme(b)
    if x == y: return True                              # 实际读音押韵
    return split(a)[0] == split(b)[0] and {x, y} in ({'in', 'ing'}, {'eng', 'ing'}, {'u', 'ü'})    # 或者声母相同，韵母只差一点
readings = {c: set(MM[c]['pinyin']) for c in REF}      # 开源数据的读音，加上大纲里单字词的读音
for c, v in REF.items():
    for w in v['words']:
        h, _, p = w.partition(' ')
        if h == c: readings[c] |= set(p.split('/'))
EXTRA = {'子': {'zǐ'}, '地': {'dì'}, '艮': {'gèn'}, '𢀖': {'jīng'}, '卓': {'zhuó'}}; WRONG = {'卓': 'zhuō', '艮': 'gěn'}                                              # 开源数据没有收的读音

# ---- 逐字 ----
ROWS = []                                               # 表里一行 = 一个部件的几种写法：(写法→字, 英文意思, family 里写的意思, 全部的字)
for r in TABLE:
    forms = {x.split('：')[0]: set(x.split('：')[1]) for x in r['各种写法'].split('；')}
    ROWS.append((forms, r['英文意思'], r['同部件的字一栏写的意思'], set(r['起同样作用的一二级字'])))
    if set().union(*forms.values()) != ROWS[-1][3] or list(forms) != r['部件'].split('／'): P('table forms', r['组'])
known = {(p, m) for forms, m, _, _ in ROWS for p in forms}; all_parts = {ch for d in DATA.values() for p in d['parts'] for ch in p['part']}
if list(DATA) != list(REF): P('chars differ from the 371 list', set(REF) ^ set(DATA))
if len({r['组'] for r in TABLE}) != len(TABLE): P('duplicate table rows')
if [r['teach'] for r in TABLE].count('yes') != 30 or {r['teach'] for r in TABLE} != {'yes', 'no'}: P('teach list is not 30')
VARIANT = {'水': '氵', '手': '扌', '人': '亻', '火': '灬', '肉': '月', '衣': '衤', '糸': '纟'}
HAN = '[\u2e80-\u2fdf\u3400-\u9fff\U00020000-\U0002ffff]'
got = {}
for c, d in DATA.items():
    if d['level'] != REF[c]['level']: P(c, 'level')
    if not re.search(HAN, d.get('basis', '')) or '|' in d['basis']: P(c, 'no basis')
    if set(d) - {'parts', 'note', 'family', 'basis', 'level'}: P(c, 'extra field', set(d))
    if c in PILOT and {k: v for k, v in d.items() if k not in ('basis', 'level')} != PILOT[c]: P(c, 'differs from the sample')
    # 部件
    have = inside(c); joined = ''.join(p['part'] for p in d['parts'])
    for x in joined:
        if x not in have and SAME.get(x) not in have and (c, x) not in NOT_IN_MM: P(c, 'part not in the character', x, ''.join(have))
    if d['parts'] and c not in STROKE_OK and sum(map(strokes, joined)) != len(MM[c]['matches']): P(c, 'strokes', sum(map(strokes, joined)), len(MM[c]['matches']))
    if len(d['parts']) == 1 and c not in STROKE_OK: P(c, 'only one part')
    if c in joined: P(c, 'part is the character itself')
    n = d['note']
    for p in d['parts']:
        r, py = p['role'], p.get('pinyin')
        if set(p) - {'part', 'role', 'meaning', 'pinyin'} or r not in ('meaning', 'sound', 'old sound', 'shape'): P(c, 'bad part', p)
        if (r == 'meaning') != ('meaning' in p): P(c, 'meaning field', p)
        if r in ('meaning', 'shape') and py: P(c, 'pinyin on', p)
        if r == 'meaning':
            if (p['part'], p['meaning']) not in known: P(c, 'meaning not in table', p)
            got.setdefault((p['part'], p['meaning']), set()).add(c)
        if py:
            if WRONG.get(p['part']) == py: P(c, 'old or wrong reading', p)
            if not pinyin_ok(py): P(c, 'pinyin', p)
            if py not in set(MM.get(p['part'], {}).get('pinyin', [])) | EXTRA.get(p['part'], set()) | readings.get(p['part'], set()): P(c, 'reading of part', p, MM.get(p['part'], {}).get('pinyin'))
            same = any(alike(py, q) for q in readings[c])
            if same != (r == 'sound'): P(c, 'sound or old sound?', p, readings[c])
        elif r in ('sound', 'old sound') and p['part'] != '𠃓':    # 没给拼音的，note 里要有同部件的学过的字（𠃓 在一二级里没有第二个字）
            if not any(x in DATA and x != c and any(q['part'] == p['part'] for q in DATA[x]['parts']) for x in n): P(c, 'no pinyin and no example', p)
        if c in PILOT: continue
        if r == 'sound' and not re.search('gives? the (sound|“)|it gives', n): P(c, 'note does not say who gives the sound')
        if r == 'old sound' and 'gave the sound long ago' not in n: P(c, 'note does not say old sound')
        if r != 'shape' and p['part'] not in n and not re.search('The (top|right side|line)|the top left', n): P(c, 'part not explained in note', p['part'])
    # note
    words = re.findall(r'[A-Za-zÀ-ɏ’]+', n)
    if len(words) > 24 and c not in PILOT or not n or n[-1] not in '.!': P(c, 'note length', len(words))
    if re.search(r'["\'~～]|[，。；：！？「」]|  ', n): P(c, 'note punctuation', n)
    for x in n + (d.get('family') or {}).get('part', '') * (c not in '左右有友'):
        if ord(x) > 0xffff or x == '⺍': P(c, 'fonts may not have', x)
    for x in set(re.findall(HAN, n)):
        if x not in DATA and x not in all_parts: P(c, 'hard character in note', x)
    for x, py in re.findall('([\u3400-\u9fff]) ([a-zü]*[À-ɏ][a-zü]*)', n):
        if py not in readings.get(x, set()) | set(MM.get(x, {}).get('pinyin', [])) | EXTRA.get(x, set()): P(c, 'pinyin in note', x, py)
    # 同部件的字
    f = d.get('family')
    if f:
        k = [r for r in ROWS if f['part'] in r[0] and r[2] == f['meaning']]
        if len(k) != 1: P(c, 'family not in table', f['part'], f['meaning']); continue
        part, (forms, meaning, _, allowed) = f['part'], k[0]; cs = [x['character'] for x in f['chars']]
        mine = [p for p in d['parts'] if p['role'] == 'meaning' and p['meaning'] == meaning and p['part'] in forms]
        if not mine and c != part and VARIANT.get(c) != part: P(c, 'family part is not in this character', part)
        if c in cs or len(set(cs)) != len(cs) or not 1 <= len(cs) <= 4: P(c, 'family list', cs)
        for x in f['chars']:
            h = x['character']
            if h not in DATA: P(c, 'family above level', h); continue
            if h not in allowed: P(c, 'family char has another role', h)
            if not any(p['part'] in forms and p.get('meaning') == meaning for p in DATA[h]['parts']): P(c, 'family char lacks the part', h)
            if not pinyin_ok(x['pinyin'], neutral=True) or x['pinyin'] not in readings[h] | EXTRA.get(h, set()): P(c, 'family pinyin', x, readings[h])
            if not x['definition'] or len(x['definition'].split()) > 5: P(c, 'family definition', x)
    else:                                               # 有同伴却没写 family 的，提醒
        for p in d['parts']:
            if p['role'] == 'meaning' and any(len(v) > 1 and c in v for forms, m, _, v in ROWS if p['part'] in forms and m == p['meaning']) and c not in PILOT and c != '哪': P(c, 'has companions but no family', p['part'])
# 同一个字在各处的释义要一样；表和数据要对得上
gl = {}
for d in DATA.values():
    for x in (d.get('family') or {}).get('chars', []): gl.setdefault(x['character'], set()).add((x['pinyin'], x['definition']))
bad += [f'{h} different glosses {g}' for h, g in gl.items() if len(g) > 1]
for p, m in known:
    t = set().union(*(forms[p] for forms, b, _, _ in ROWS if p in forms and b == m))
    if t != got.get((p, m), set()): P('table and data differ', p, m, t ^ got.get((p, m), set()))
for r in TABLE:
    if int(r['字数']) != len(r['起同样作用的一二级字']) or not r['第一次出现建议怎么介绍']: P('table row', r['组'])
print(*bad, sep='\n'); print(len(DATA), 'chars,', len(TABLE), 'table rows,', len(bad), 'problems')
