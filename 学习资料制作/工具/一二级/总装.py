"""全部批次合成一份成品：统一单字释义和拼音写法、配带出的词、搭配拼音、录音地址。
学习资料制作/.venv/bin/python 总装.py [--audio]     # 不带 --audio 只算要录多少，不请求；产出 成品/"""
import csv, glob, importlib, json, re, subprocess, sys
from pathlib import Path
CODE = Path(__file__).resolve().parent; HERE = CODE.parents[1] / '2_加工结果/一二级'; ROOT = HERE.parents[2]
sys.path[:0] = [str(CODE), str(ROOT / '学习资料制作/工具'), str(ROOT / 'scripts')]
import tts
from pypinyin import Style, pinyin
from step8_audio import Generator, sentence_tokens
from step8b_option_audio import forced
unified = importlib.import_module('单字释义-统一').unified
subprocess.run([sys.executable, str(CODE / '搭配拼音.py')], check=True)
PHRASE = json.loads((HERE / '搭配拼音-一二级.json').read_text())
order = {r['词']: (int(r['级别']), int(r['序'])) for r in csv.DictReader(open(HERE / '词序.csv', encoding='utf-8-sig'))}
batches = [Path(f).parent for f in sorted(glob.glob(str(HERE / '批次/*/素材.json')))]
words = [w for b in batches for w in json.loads((b / '素材.json').read_text())['words']]
words.sort(key=lambda w: order[w['hanzi']][1])
extras = {k: v for b in batches for k, v in json.loads((b / '题型素材.json').read_text()).items()}
parts = json.loads((HERE / '部件/部件-371字.json').read_text())
bad = []
if [w['hanzi'] for w in words] != sorted(order, key=lambda w: order[w][1])[:len(words)]:
    bad.append(('words or order differ from the list', len(words), sorted(set(order) - {w['hanzi'] for w in words})[:20]))
mine = {w['hanzi']: w for w in words}
fix_line = lambda s: s.replace('’', "'").replace('王/wáng', '王/Wáng').replace('李/lǐ ', '李/Lǐ ').replace('张/zhāng ', '张/Zhāng ').replace('汉字/hànzì', '汉字/Hànzì')
JOIN = {('下', '雨'), ('开', '车'), ('路', '上'), ('小', '猫'), ('小', '狗'), ('孩子', '们')}  # 各批写法不一的，统一连写；其中有目标词时照旧分开


def join_words(line, target):
    out = []
    for t in line.split():
        if out and '/' in t and '/' in out[-1]:
            (a, x), (b, y) = out[-1].split('/'), t.split('/')
            if (a, b) in JOIN and target not in (a, b):
                out[-1] = f'{a}{b}/{x}{y}'
                continue
        out.append(t)
    return ' '.join(out)


# 「带出的词」只按同字同音找，意思不一样的在这里去掉；「一」是第 1 个词，它带的都太早
NO_BUILDS = set('一会是还口忙')
OTHER_MEANING = {'去': ('去年',), '家': ('大家',), '个': ('个子',), '下': ('一下',), '有': ('有点儿',), '高': ('高兴',), '间': ('时间',)}
strip_pos = lambda s: re.sub(r'^((n|v|adj|adv|pron|num|part|prep|conj|interj)\.|modal verb|suffix|prefix|phrase)\s*', '', s.split(' | ')[0])
g = Generator()


def one(text, py):
    if len(text) == 1 and tts.is_polyphonic(text):
        doc = forced(text, py); name = tts.file_name(doc); g.jobs[name] = doc
        return '/api/audio/' + name
    return g.add([(text, py)])


def reading(word):  # 大纲一个词有两种读音的取词条写的第一个
    return mine[word]['pinyin'].split('/')[0]


for w in words:
    h = w['hanzi']
    if h in '汉字': w['pinyin'] = w['pinyin'].replace('hàn', 'Hàn')
    w['pinyin'] = w['pinyin'].replace('’', "'")
    w['audio'] = one(h, reading(h))
    for c in w['characters']:
        c['definition'] = unified(c['character'], h, c['definition'])
        c['audio'] = one(c['character'], c['pinyin'])
    for holder in [w, *w['senses']]:
        for c in holder['collocations']:
            c['audio'] = g.add(sentence_tokens(c['collocation'].replace(' ', ''), PHRASE[c['collocation'].replace(' ', '')]))
        for e in holder['examples']:
            e['pinyin'] = join_words(fix_line(e['pinyin']), h)
            e['audio'] = g.add(sentence_tokens(e['sentence'], e['pinyin']))
    phrases = {c['collocation'].replace(' ', '') for c in w['collocations']}
    w['builds'] = []
    if len(h) == 1 and h not in NO_BUILDS:
        found = [x for x in mine if h in x and x != h and x not in phrases and x not in OTHER_MEANING.get(h, ())
                 and any(c['character'] == h and c['pinyin'] == w['characters'][0]['pinyin'] for c in mine[x]['characters'])]
        found.sort(key=lambda x: order[x])
        found = [x for x in found if order[x][0] <= order[h][0]] or found[:2]  # 一级词先只带一级词，一个都没有时最多带两个二级的
        w['builds'] = [dict(hanzi=x, pinyin=mine[x]['pinyin'], definition=strip_pos(mine[x]['definition']), audio=one(x, reading(x))) for x in found[:4]]
for c, p in parts.items():
    for k in (p.get('family') or {}).get('chars', []):
        k['audio'] = one(k['character'], k['pinyin'])
options = {}
for w in words:
    for q in w['exercises']:
        for o in q['options']:
            if o not in options:
                py = reading(o) if o in mine else pinyin(o, style=Style.TONE)[0][0] if len(o) == 1 else None
                options[o] = one(o, py)
                if o not in mine and len(o) == 1: bad.append(('option not in the word list', o, py))
# 开头说明里的声调入门：同一个音四个声调，一律指定读音
tones = {}
for ch, py in (('妈', 'mā'), ('麻', 'má'), ('马', 'mǎ'), ('骂', 'mà')):
    doc = forced(ch, py) if tts.is_polyphonic(ch) else tts.ssml([(ch, py)]); name = tts.file_name(doc); g.jobs[name] = doc
    tones[py] = '/api/audio/' + name
out = HERE / '成品'; out.mkdir(exist_ok=True)
dump = lambda name, x: (out / name).write_text(json.dumps(x, ensure_ascii=False, indent=1))
pairs = [p for f in sorted(glob.glob(str(HERE / '辨析/第?份-素材.json'))) for p in json.loads(Path(f).read_text())]
bad += [('pair with a word we do not have', p['word1'], p['word2']) for p in pairs if not {p['word1'], p['word2']} <= set(mine)]
dump('素材.json', dict(batch='一二级', status='待审', words=words, confusable_pairs=pairs))
dump('题型素材.json', extras); dump('部件.json', parts); dump('选项录音.json', options); dump('搭配拼音.json', PHRASE); dump('声调录音.json', tones)
old = json.loads((ROOT / 'data/learning_materials/audio/选项.json').read_text())['options']
for o, a in options.items():
    if o in old and old[o] != a and len(o) == 1: bad.append(('option read differently from levels 3-4', o, reading(o) if o in mine else ''))
for b in bad: print('LOOK', *b)
single = [w for w in words if len(w['hanzi']) == 1]
print(len(words), 'words', len(extras), 'extras;', len(pairs), 'pairs;', sum(bool(w['builds']) for w in single), 'of', len(single), 'single characters have builds')
todo = {n: d for n, d in g.jobs.items() if not (ROOT / 'data/learning_materials/audio' / n).exists()}
from step8_audio import billable
print('audio files', len(g.jobs), 'new', len(todo), 'billable characters', sum(billable(d) for d in todo.values()), 'minutes at free pace', round(len(todo) * tts.MIN_INTERVAL / 60))
if '--audio' in sys.argv: g.run()
