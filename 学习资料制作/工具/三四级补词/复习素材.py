"""混合复习两种新题（听音选词、看词选意思）的素材 data/review_questions.json 换成新大纲的词。
学习资料制作/.venv/bin/python 复习素材.py <仓库的 data 目录>    先跑 并入.py。旧的那份第一次运行时存进 旧素材/，以后都从它出发，重复跑结果一样
- 新词的短释义取自写稿时的 gloss；词撤掉以后，还在一、二级的那些改当补位的干扰项（fillerGloss），不在大纲里的去掉。
- 意思分不开、不能同题的：旧名单加上 近义/近义.json（新词和一到四级全部词比过的）。
- 听着分不开、不能同题的：旧名单加上平翘舌、前后鼻音之差的，和只差二声、三声的。
改完跑 python3 scripts/check_review_round.py <词库副本.db> 核对。"""
import itertools, json, re, shutil, sys, unicodedata
from pathlib import Path
CODE = Path(__file__).resolve().parent; W = CODE.parents[1]; HERE = W / '2_加工结果/三四级补词'; DATA = Path(sys.argv[1])
sys.path[:0] = [str(CODE), str(W.parent)]
import review_round as RR
VERSION = '2026-12-27.1'
OLD = HERE / '旧素材/review_questions.json'
if not OLD.exists(): shutil.copy(W.parent / 'data/review_questions.json', OLD)
read = lambda p: json.loads(Path(p).read_text(encoding='utf-8'))
d = read(OLD)
words = {w['hanzi']: w for l in (3, 4) for f in sorted((HERE / f'成品/hsk{l}').glob('*.json')) for w in read(f)['words']}
low = {w['hanzi'] for w in read(W.parent / 'data/learning_materials/hsk12/素材.json')['words']}
# 意思换了的（两：二 → 五十克），旧名单里和它们有关的不能再用
CHANGED = {'地', '两', '啊', '会', '着'}
GLOSS = {'过去': 'the past', '发展': 'to develop; to grow'}
NEW_NEAR = {'过去': ['以前', '从前', '历史', '当时', '刚才'], '会': ['会议', '活动', '晚会'], '地': ['地面', '土地', '地方', '路'], '两': ['斤', '公斤', '千克', '克'], '着': ['到', '成功', '完成'],
            '发展': ['进步', '提高', '变化', '改变', '长', '成长', '增加', '增长', '长大']}
HINT = {'地': 'dì', '着': 'zháo', '背': 'bēi', '数': 'shù', '弹': 'tán', '量': 'liáng', '待': 'dāi', '倒': 'dào'}


def heard(pinyin):
    """学习者听到的样子：平翘舌、前后鼻音、二三声不分。两个读音的只算第一个（录音里先念的那个）和第二个都算"""
    out = set()
    for s in RR.spellings_of(pinyin):
        tones = ''.join('2' if t in '\u0301\u030c' else t for t in re.findall('[\u0304\u0301\u030c\u0300]', unicodedata.normalize('NFD', s.lower())))
        p = re.sub('[^a-zü]', '', RR.without_tones(s.lower()))
        out.add((re.sub('ng', 'n', re.sub('([zcs])h', r'\1', p)), tones))
    return out


missing = [w for w in words if w not in d['gloss'] and not words[w].get('gloss') and w not in d['noMeaning']]
assert not missing, missing
gloss = {w: GLOSS.get(w) or (words[w].get('gloss') if w not in d['gloss'] or w in CHANGED else d['gloss'][w]) for w in sorted(words) if w not in d['noMeaning']}
gone = {w: g for w, g in d['gloss'].items() if w not in words}
filler = {w: g for w, g in {**d['fillerGloss'], **{w: g for w, g in gone.items() if w in low and w not in {*d['noExtra'], *d['noMeaning']}}}.items() if w not in words}
known = {*words, *filler}
near = [p for p in d['meaningConflicts'] if not CHANGED & set(p)] + read(HERE / '近义/近义.json') + [[w, x] for w, xs in NEW_NEAR.items() for x in xs]
near = sorted({tuple(sorted(p)) for p in near if set(p) <= known and p[0] != p[1]})
by = {}
for w in words:
    for k in heard(words[w]['pinyin']): by.setdefault(k, []).append(w)
alike = {tuple(sorted(p)) for v in by.values() for p in itertools.combinations(v, 2)} | {tuple(sorted(p)) for p in d['listenConflicts'] if set(p) <= set(words) and not CHANGED & set(p)}
out = {**d, 'version': VERSION, 'gloss': gloss, 'fillerGloss': dict(sorted(filler.items())),
       'noMeaning': [w for w in d['noMeaning'] if w in words], 'noExtra': [w for w in ('啊', '子') if w in words],
       'pinyinHint': {**{w: p for w, p in d['pinyinHint'].items() if w in words}, **{w: p for w, p in HINT.items() if w in words}},
       'meaningConflicts': [list(p) for p in near], 'listenConflicts': [list(p) for p in sorted(alike)]}
if 'fillerPinyin' in d: out['fillerPinyin'] = {w: p for w, p in d['fillerPinyin'].items() if w in filler}
raw = (W.parent / 'data/review_questions.json').read_text(encoding='utf-8')
(DATA / 'review_questions.json').write_text(json.dumps(out, ensure_ascii=False, indent=1 if raw.startswith('{\n ') and not raw.startswith('{\n  ') else 2 if raw.startswith('{\n') else None) + '\n', encoding='utf-8')
two = [w for w in words if ' / ' in words[w]['pinyin'] and w not in out['pinyinHint']]
print({k: len(v) for k, v in out.items()}, 'fillers added', len(filler) - len([w for w in d['fillerGloss'] if w in filler]), 'not in the syllabus any more', [w for w in gone if w not in low], 'two readings without a hint', two)
